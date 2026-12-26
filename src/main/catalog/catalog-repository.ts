import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { CatalogKindDescription } from "../../shared/catalog/catalog-kind";
import { isNonBoardTagRef, NON_BOARD_TAG_NAMESPACES } from "../../shared/catalog/catalog-kinds";
import type { NonBoardTagNamespace } from "../../shared/catalog/catalog-kinds";
import { MAX_CATALOG_BYTES } from "../../shared/catalog/catalog-format";
import type { CatalogDocument } from "../../shared/catalog/catalog-format";
import { parseKindCatalogReleaseTag } from "../../shared/catalog/catalog-release";
import { isGitObjectId } from "../../shared/git-object-id";
import { errMessage } from "../../shared/utils";
import { CATALOG_OBJECT_MISSING, classifyCatalogError } from "../../shared/catalog/catalog-error";
import { codedError } from "../../shared/coded-error";
import { emptyTreeIdFor, parseBatchCheck, parseTreeEntry } from "../git/git-output";
import { GIT_NETWORK_DEADLINE_MS, gitTransferLimits, runGit, runGitInDirectory, type GitRunOptions, type GitTarget } from "../git/git-runner";
import { parseCatalogTreeChecks, parseTreeDiffOutput, readCatalogManifestTexts } from "./catalog-manifest-batch";
import { catalogSourceFolder } from "./catalog-source-folder";

const MAX_TAG_OUTPUT_BYTES = 32 * 1024 * 1024;
const TAG_FIELD_COUNT = 8;
const CLONE_PREFIX = "catalog.git.new-";

export interface CatalogTag {
    tag: string;
    id: string;
    version: string;
    commit: string;
    date?: string;
    subject?: string;
    body?: string;
}

export interface CatalogManifestLocation {
    tag: string;
    id: string;
    version: string;
    commit: string;
    treeHash?: string;
    manifestBlobId?: string;
    error?: string;
}

export interface CatalogRepositorySnapshot {
    branchCommit: string;
    catalogPresent: boolean;
    catalog: CatalogDocument;
    tags: CatalogTag[];
    tagCommits: Record<string, string>;
    manifestLocations: CatalogManifestLocation[];
    manifestTexts: Map<string, string>;
    manifestErrors: Map<string, string>;
}

export class CorruptCatalogRepositoryError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "CorruptCatalogRepositoryError";
    }
}

export class InvalidCatalogError extends Error {
    readonly catalogErrorCode = "invalid-catalog" as const;
}

/** The remote repository has no commits, so no branch exists yet. */
export class EmptyCatalogRepositoryError extends Error {
    readonly catalogErrorCode = "repository-empty" as const;
}

export interface CatalogRepositorySource {
    readonly url: string;
    readonly branch: string;
}

export interface CatalogRepositoryPolicy {
    readonly assertSourceKey: (key: string) => void;
    readonly isValidBranch: (branch: string) => boolean;
    readonly branchRef: (branch: string) => string;
    readonly catalogKind: CatalogKindDescription;
    readonly catalogEntryLabel: string;
    readonly maxManifestBytes: number;
    readonly parseCatalog: (text: string) => CatalogDocument;
    readonly privateCatalogRef?: (namespace: NonBoardTagNamespace) => string;
}

/** Resolve the existing per-source bare repository path using a safe opaque source key. */
export function catalogRepositoryDirectory(key: string): string {
    if (!/^[a-f0-9]{16}$/.test(key)) throw new TypeError("Invalid catalog source key.");
    return path.join(catalogSourceFolder(key), "catalog.git");
}

function repoGit(target: GitTarget, args: string[], options: Omit<GitRunOptions, "noLazyFetch"> = {}): Promise<string> {
    return runGit(target, args, { noLazyFetch: true, ...options });
}

/** Fetch named blobs into the repository of `target`. */
export async function fetchRepositoryBlobs(target: GitTarget, objectIds: string[],
    limits: Pick<GitRunOptions, "signal" | "silenceMs" | "watchDirectory" | "deadlineMs">): Promise<void> {
    try {
        await repoGit(target, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--progress", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "origin", "--stdin"],
            { ...limits, input: `${objectIds.join("\n")}\n` });
    } catch (error) {
        if (!/not our ref/i.test(errMessage(error))) throw error;
        throw codedError(CATALOG_OBJECT_MISSING, `The repository no longer has a file of this version: ${errMessage(error)}`);
    }
}

function parseTagOutput(output: string): { tag: string; objectType: string; object: string; peeledType: string; peeled: string; date: string; subject: string; body: string }[] {
    const parts = output.split("\0");
    const trailing = parts.pop() ?? "";
    if (!/^\r?\n?$/.test(trailing) || parts.length % TAG_FIELD_COUNT !== 0) throw new Error("Git returned a malformed tag listing.");
    const records: { tag: string; objectType: string; object: string; peeledType: string; peeled: string; date: string; subject: string; body: string }[] = [];
    for (let index = 0; index < parts.length; index += TAG_FIELD_COUNT) {
        const [rawRef, objectType, object, peeledType, peeled, date, subject, body] = parts.slice(index, index + TAG_FIELD_COUNT);
        const ref = rawRef.replace(/^\r?\n/, "");
        if (!ref.startsWith("refs/tags/")) throw new Error("Git returned an invalid tag reference.");
        records.push({ tag: ref.slice("refs/tags/".length), objectType, object, peeledType, peeled, date, subject, body });
    }
    return records;
}

/** Generic Git snapshot and manifest repository. Kind-specific validation and branch rules are injected by its adapter. */
export class CatalogRepository {
    constructor(private readonly policy: CatalogRepositoryPolicy) {}

    private repoPath(key: string): string {
        this.policy.assertSourceKey(key);
        return catalogRepositoryDirectory(key);
    }

    private repoTarget(key: string): GitTarget {
        return { repo: this.repoPath(key) };
    }

    private async ensureClone(key: string, source: CatalogRepositorySource): Promise<string> {
        const repoPath = this.repoPath(key);
        const parent = path.dirname(repoPath);
        await fs.mkdir(parent, { recursive: true });
        if (await this.exists(repoPath)) await this.assertHealthy(repoPath);
        else await this.cloneInto(repoPath, source);
        return repoPath;
    }

    /** Clone beside the final name and rename, so a clone that was cut off is never taken for the repository. */
    private async cloneInto(repoPath: string, source: CatalogRepositorySource): Promise<void> {
        const parent = path.dirname(repoPath);
        for (const name of await fs.readdir(parent)) {
            if (name.startsWith(CLONE_PREFIX)) await this.removeClone(path.join(parent, name));
        }
        const name = `${CLONE_PREFIX}${randomUUID()}`;
        const temporary = path.join(parent, name);
        try {
            await runGitInDirectory(parent, [
                "clone", "--progress", "--bare", "--filter=blob:none", "--single-branch", "--branch", source.branch,
                "--no-tags", "--", source.url, name,
            ], { noLazyFetch: true, ...gitTransferLimits(temporary, true) });
            await this.renameClone(temporary, repoPath);
        } catch (error) {
            await this.removeClone(temporary);
            if (classifyCatalogError(errMessage(error)) === "branch-not-found" && await this.remoteHasNoRefs(parent, source.url)) {
                throw new EmptyCatalogRepositoryError("The repository has no commits yet.", { cause: error });
            }
            throw error;
        }
    }

    private async removeClone(folder: string): Promise<void> {
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
            .catch((error: unknown) => console.warn(`[catalog repository] unfinished clone not removed: ${errMessage(error)}`));
    }

    /** A scanner can hold a file of the new clone for a moment. */
    private async renameClone(from: string, to: string): Promise<void> {
        for (let attempt = 0; ; attempt += 1) {
            try { await fs.rename(from, to); return; }
            catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY")) throw error;
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        }
    }

    /** Prepare the registered source clone and return the freshly fetched branch tip without requiring a catalog. */
    async preparePublishTip(key: string, source: CatalogRepositorySource): Promise<string> {
        const repoPath = await this.ensureClone(key, source);
        await repoGit({ repo: repoPath }, [
            "fetch", "--progress", "--atomic", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin",
            `+refs/heads/${source.branch}:refs/heads/${source.branch}`,
        ], gitTransferLimits(repoPath, true));
        return this.resolveBranchTip(repoPath, source.branch);
    }

    async prepareBranchTip(key: string, source: CatalogRepositorySource, branch: string): Promise<string> {
        if (!this.policy.isValidBranch(branch)) throw new TypeError("Invalid target branch.");
        const repoPath = this.repoPath(key);
        await this.preparePublishTip(key, source);
        const ref = this.policy.branchRef(branch);
        await repoGit({ repo: repoPath }, [
            "fetch", "--progress", "--atomic", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin",
            `+refs/heads/${branch}:${ref}`,
        ], gitTransferLimits(repoPath, true));
        const tip = (await repoGit({ repo: repoPath }, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
        if (!isGitObjectId(tip)) throw new Error(`Branch "${branch}" did not resolve to a commit.`);
        return tip;
    }

    async fetchObjectBlobs(key: string, objectIds: string[], signal?: AbortSignal): Promise<void> {
        await this.fetchMissingBlobs({ repo: this.repoPath(key) }, objectIds, signal);
    }

    async refresh(key: string, source: CatalogRepositorySource): Promise<CatalogRepositorySnapshot> {
        const repoPath = await this.ensureClone(key, source);
        await repoGit({ repo: repoPath }, [
            "fetch", "--progress", "--atomic", "--prune", "--prune-tags", "--no-tags", "--filter=blob:none", "origin",
            `+refs/heads/${source.branch}:refs/heads/${source.branch}`, "+refs/tags/*:refs/tags/*",
            ...NON_BOARD_TAG_NAMESPACES.map((namespace) => `^refs/tags/${namespace}/*`),
        ], gitTransferLimits(repoPath, true));
        return this.readSnapshot(key, source, "board", `refs/heads/${source.branch}`);
    }

    async refreshKind(key: string, source: CatalogRepositorySource, namespace: NonBoardTagNamespace): Promise<CatalogRepositorySnapshot> {
        const repoPath = await this.ensureClone(key, source);
        const branchRef = this.policy.privateCatalogRef?.(namespace);
        if (!branchRef) throw new TypeError("On-demand catalog ref policy is not configured.");
        await repoGit({ repo: repoPath }, [
            "fetch", "--progress", "--atomic", "--prune", "--no-prune-tags", "--no-tags", "--refmap=", "--filter=blob:none", "origin",
            `+refs/heads/${source.branch}:${branchRef}`,
            `+refs/tags/${namespace}/*:refs/tags/${namespace}/*`,
        ], gitTransferLimits(repoPath, true));
        return this.readSnapshot(key, source, "on-demand", branchRef, namespace);
    }

    async removeRepository(key: string): Promise<void> {
        await fs.rm(this.repoPath(key), { recursive: true, force: true });
    }

    private async resolveBranchTip(repoPath: string, branch: string): Promise<string> {
        return this.resolveRefTip(repoPath, `refs/heads/${branch}`, branch);
    }

    private async resolveRefTip(repoPath: string, ref: string, label: string): Promise<string> {
        const tip = (await repoGit({ repo: repoPath }, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
        if (!isGitObjectId(tip)) throw new Error(`Branch "${label}" did not resolve to a commit.`);
        return tip;
    }

    /** True when the remote answers but advertises no refs at all: a repository without any commit. */
    private async remoteHasNoRefs(directory: string, url: string): Promise<boolean> {
        try {
            return (await runGitInDirectory(directory, ["ls-remote", "--", url], { noLazyFetch: true, deadlineMs: GIT_NETWORK_DEADLINE_MS })).trim() === "";
        } catch {
            return false;
        }
    }

    private async exists(filePath: string): Promise<boolean> {
        try { await fs.access(filePath); return true; } catch { return false; }
    }

    private async assertHealthy(repoPath: string): Promise<void> {
        const target: GitTarget = { repo: repoPath };
        let bare: string;
        try { bare = (await repoGit(target, ["rev-parse", "--is-bare-repository"])).trim(); }
        catch (error) {
            if (/not a git repository|bad config|unable to read config/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository is structurally invalid: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
        if (bare !== "true") throw new CorruptCatalogRepositoryError("Catalog Git repository is not bare.");
        try {
            const head = (await repoGit(target, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
            if (!isGitObjectId(head)) throw new CorruptCatalogRepositoryError("Catalog Git repository has no valid HEAD commit.");
        } catch (error) {
            if (error instanceof CorruptCatalogRepositoryError) throw error;
            if (/needed a single revision|bad object|invalid object|not a valid object|could not read|does not exist|is corrupt/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository has an invalid HEAD object: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
        try { await repoGit(target, ["fsck", "--connectivity-only", "--no-reflogs"]); }
        catch (error) {
            if (/missing|corrupt|bad object|invalid object|broken link/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository contains invalid objects: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
    }

    private async readSnapshot(
        key: string,
        source: CatalogRepositorySource,
        mode: "board" | "on-demand",
        branchRef: string,
        namespace?: NonBoardTagNamespace,
    ): Promise<CatalogRepositorySnapshot> {
        const repo = this.repoTarget(key);
        const branchCommit = await this.resolveRefTip(this.repoPath(key), branchRef, source.branch);
        const kind = this.policy.catalogKind;
        const entry = await this.lookupCatalogEntry(repo, branchCommit, kind.catalogFile);
        if (entry && entry.type !== "blob") throw new InvalidCatalogError(`${kind.catalogFile} is not a blob.`);
        // A branch with no catalog file is a valid, empty catalog: publishing creates the file.
        const catalog = entry?.type === "blob"
            ? await this.readCatalogDocument(repo, entry.object, kind)
            : { schemaVersion: 1 as const, entries: [] };

        const tagOutput = await repoGit(repo, ["for-each-ref", "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(creatordate:iso-strict)%00%(contents:subject)%00%(contents:body)%00", "refs/tags"], { maxOutputBytes: MAX_TAG_OUTPUT_BYTES });
        const rawTags = parseTagOutput(tagOutput);
        const tagCommits = Object.create(null) as Record<string, string>;
        const tags: CatalogTag[] = [];
        const catalogIds = catalog.entries.map((item) => item.id);
        for (const item of rawTags) {
            const inRequestedNamespace = namespace === undefined || item.tag.startsWith(`${namespace}/`);
            const target = item.objectType === "tag" ? item.peeled : item.object;
            const targetType = item.objectType === "tag" ? item.peeledType : item.objectType;
            if (targetType === "commit" && isGitObjectId(target)
                && (mode === "board" ? !isNonBoardTagRef(item.tag) : inRequestedNamespace)) tagCommits[item.tag] = target;
            if (targetType !== "commit" || !isGitObjectId(target)) continue;
            if (!inRequestedNamespace) continue;
            const parsed = parseKindCatalogReleaseTag(item.tag, catalogIds, kind.formatTag);
            if (!parsed) continue;
            tags.push({ tag: item.tag, id: parsed.id, version: parsed.version, commit: target,
                ...(item.date ? { date: item.date } : {}),
                ...(item.objectType === "tag" && item.subject ? { subject: item.subject } : {}),
                ...(item.objectType === "tag" && item.body ? { body: item.body } : {}),
            });
        }
        tags.sort((left, right) => left.tag.localeCompare(right.tag));
        const manifestLocations = await this.resolveManifestLocations(key, tags, catalog);
        const requested = [...new Set(manifestLocations.flatMap((location) => location.manifestBlobId ? [location.manifestBlobId] : []))];
        await this.fetchMissingBlobs(repo, requested);
        const { texts: manifestTexts, errors: manifestErrors } = await readCatalogManifestTexts(
            repo, this.repoPath(key), requested,
            { manifestFile: kind.manifestFile, maxManifestBytes: this.policy.maxManifestBytes },
        );
        return { branchCommit, catalogPresent: entry?.type === "blob", catalog, tags, tagCommits, manifestLocations, manifestTexts, manifestErrors };
    }

    private async lookupCatalogEntry(target: GitTarget, commit: string, fileName: string): Promise<ReturnType<typeof parseTreeEntry>> {
        const entry = parseTreeEntry(await repoGit(target, ["ls-tree", "-z", commit, "--", fileName]));
        return entry?.name === fileName ? entry : undefined;
    }

    private async readCatalogDocument(target: GitTarget, objectId: string, kind: CatalogKindDescription): Promise<CatalogDocument> {
        await this.fetchMissingBlobs(target, [objectId]);
        const check = (await repoGit(target, ["cat-file", "--batch-check"], { input: `${objectId}\n` })).trim();
        const object = parseBatchCheck(check).get(objectId);
        if (object?.type !== "blob" || object.size === undefined || object.size > MAX_CATALOG_BYTES) {
            throw new InvalidCatalogError(`${kind.catalogFile} is missing, is not a blob, or exceeds the 1 MiB size limit.`);
        }
        try { return this.policy.parseCatalog(await repoGit(target, ["cat-file", "blob", objectId])); }
        catch (error) { throw new InvalidCatalogError(`${kind.catalogFile} is invalid: ${errMessage(error)}`); }
    }

    private async fetchMissingBlobs(target: GitTarget, objectIds: string[], signal?: AbortSignal): Promise<void> {
        if (objectIds.length === 0) return;
        const checks = parseBatchCheck(await repoGit(target, ["cat-file", "--batch-check"], { input: `${objectIds.join("\n")}\n` }));
        const missing = objectIds.filter((oid) => checks.get(oid)?.type === "missing");
        if (missing.length === 0) return;
        await fetchRepositoryBlobs(target, missing, { ...gitTransferLimits(target.repo, true), signal });
    }

    private async resolveManifestLocations(key: string, tags: CatalogTag[], catalog: CatalogDocument): Promise<CatalogManifestLocation[]> {
        const entriesById = new Map(catalog.entries.map((entry) => [entry.id, entry]));
        const locations = tags.map((tag): CatalogManifestLocation => ({ tag: tag.tag, id: tag.id, version: tag.version, commit: tag.commit }));
        const requests = tags.map((tag) => `${tag.commit}:${entriesById.get(tag.id)?.path ?? ""}`);
        if (requests.length === 0) return locations;
        const label = this.policy.catalogEntryLabel;
        const treeResults = parseCatalogTreeChecks(
            await repoGit(this.repoTarget(key), ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { input: `${requests.join("\n")}\n` }),
            requests, label,
        );
        const uniqueTrees = new Set<string>();
        for (let index = 0; index < locations.length; index += 1) {
            const location = locations[index];
            const result = treeResults[index];
            const entryPath = entriesById.get(location.id)?.path ?? "";
            if ("error" in result) {
                location.error = result.error === `${label} path is missing.`
                    ? `${label[0].toUpperCase()}${label.slice(1)} path "${entryPath}" is missing.`
                    : `${label[0].toUpperCase()}${label.slice(1)} path "${entryPath}" does not resolve to a tree.`;
                continue;
            }
            location.treeHash = result.treeHash;
            uniqueTrees.add(result.treeHash);
        }
        if (uniqueTrees.size === 0) return locations;

        const emptyTree = emptyTreeIdFor(tags[0].commit);
        const treeIds = [...uniqueTrees];
        const diffInput = treeIds.map((treeId) => `${emptyTree} ${treeId}`).join("\n") + "\n";
        const entriesByTree = parseTreeDiffOutput(await repoGit(this.repoTarget(key), ["diff-tree", "--stdin", "-z"], { input: diffInput }), emptyTree, treeIds);
        for (const location of locations) {
            if (!location.treeHash) continue;
            const entryPath = entriesById.get(location.id)?.path ?? "";
            const manifestEntry = entriesByTree.get(location.treeHash)?.find((entry) => entry.name === this.policy.catalogKind.manifestFile);
            if (!manifestEntry) location.error = `${this.policy.catalogKind.manifestFile} is missing at "${entryPath}".`;
            else if (manifestEntry.mode !== "100644" && manifestEntry.mode !== "100755") {
                location.error = `${this.policy.catalogKind.manifestFile} at "${entryPath}" has unsupported mode ${manifestEntry.mode}.`;
            } else location.manifestBlobId = manifestEntry.objectId;
        }
        return locations;
    }
}
