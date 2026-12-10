import fs from "node:fs/promises";
import path from "node:path";
import type { SimpleGit } from "simple-git";
import { parseCatalog, type Catalog } from "../../shared/board/catalog-format";
import { parseCatalogReleaseTag } from "../../shared/board/catalog-release";
import type { CatalogSource } from "../../shared/board/catalog-source";
import { isValidCatalogBranch } from "../../shared/board/catalog-source";
import { BOARD_BRANCH_NAMESPACE } from "./board-branch-ref";
import { errMessage } from "../../shared/utils";
import { catalogGit } from "../git-binary";
import { getDataFolder } from "../utils";
import { CATALOG_FETCH_DEADLINE_MS } from "./catalog-git-runner";

const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_TAG_OUTPUT_BYTES = 32 * 1024 * 1024;
const OBJECT_ID = /^[a-f0-9]{40,64}$/i;
const NETWORK_DEADLINE_MS = CATALOG_FETCH_DEADLINE_MS;
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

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

export interface CatalogRepositoryData {
    branchCommit: string;
    catalog: Catalog;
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

export function catalogRepositoryDirectory(key: string): string {
    if (!/^[a-f0-9]{16}$/.test(key)) throw new TypeError("Invalid catalog source key.");
    return path.join(getDataFolder(), "board-sources", key, "catalog.git");
}

async function run(git: SimpleGit, args: string[]): Promise<string> {
    return git.raw(args);
}

async function runBounded(key: string, args: string[], maxBytes: number): Promise<string> {
    const controller = new AbortController();
    let outputBytes = 0;
    let exceeded = false;
    const git = await catalogGit(catalogRepositoryDirectory(key), { abort: controller.signal, noLazyFetch: true });
    git.outputHandler((_command, stdout, stderr) => {
        const count = (chunk: Buffer | string): void => {
            outputBytes += Buffer.byteLength(chunk);
            if (outputBytes > maxBytes && !exceeded) {
                exceeded = true;
                controller.abort();
            }
        };
        stdout.on("data", count);
        stderr.on("data", count);
    });
    try {
        return await run(git, args);
    } catch (error) {
        if (exceeded) throw new Error(`Git output exceeded the ${maxBytes} byte limit.`, { cause: error });
        throw error;
    }
}

async function withNetworkGit(directory: string, args: string[], deadlineMs = NETWORK_DEADLINE_MS): Promise<string> {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), deadlineMs);
    try {
        const git = await catalogGit(directory, {
            abort: controller.signal,
            noLazyFetch: true,
        });
        return await run(git, args);
    } finally {
        clearTimeout(deadline);
    }
}

function parseTreeEntry(output: string): { mode: string; type: string; object: string; name: string } | undefined {
    if (!output) return undefined;
    const line = output.replace(/\0$/, "");
    const tab = line.indexOf("\t");
    if (tab < 0) throw new Error("Git returned a malformed tree entry.");
    const [mode, type, object] = line.slice(0, tab).split(" ");
    return { mode, type, object, name: line.slice(tab + 1) };
}

function parseObjectChecks(output: string): Map<string, { type: string; size?: number }> {
    const objects = new Map<string, { type: string; size?: number }>();
    for (const line of output.trim().split(/\r?\n/)) {
        if (!line) continue;
        const [oid, type, size] = line.split(" ");
        objects.set(oid, { type, ...(size && /^\d+$/.test(size) ? { size: Number(size) } : {}) });
    }
    return objects;
}

function parseBoardTreeChecks(output: string, requests: string[]): ({ treeHash: string } | { error: string })[] {
    const lines = output.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    if (lines.length !== requests.length) throw new Error("Git returned an incomplete board tree lookup.");
    return lines.map((line, index) => {
        const normalized = line.replace(/\r$/, "");
        if (normalized === `${requests[index]} missing` || normalized.endsWith(" missing")) {
            return { error: "Board path is missing." };
        }
        const [objectId, type, ...extra] = normalized.split(" ");
        if (extra.length || !OBJECT_ID.test(objectId) || !type) throw new Error("Git returned a malformed board tree lookup.");
        if (type !== "tree") return { error: "Board path does not resolve to a tree." };
        return { treeHash: objectId };
    });
}

interface TreeEntry {
    mode: string;
    objectId: string;
    name: string;
}

function parseTreeDiffOutput(output: string, emptyTree: string, expectedTrees: string[]): Map<string, TreeEntry[]> {
    const entriesByTree = new Map<string, TreeEntry[]>();
    let offset = 0;
    for (const expectedTree of expectedTrees) {
        const headerEnd = output.indexOf("\n", offset);
        if (headerEnd < 0) throw new Error("Git returned a truncated tree diff header.");
        const header = output.slice(offset, headerEnd).replace(/\r$/, "");
        if (header !== `${emptyTree} ${expectedTree}`) throw new Error("Git returned a tree diff for an unexpected tree.");
        offset = headerEnd + 1;
        const entries: TreeEntry[] = [];
        while (offset < output.length && !output.startsWith(`${emptyTree} `, offset)) {
            const metadataEnd = output.indexOf("\0", offset);
            const pathEnd = metadataEnd < 0 ? -1 : output.indexOf("\0", metadataEnd + 1);
            if (metadataEnd < 0 || pathEnd < 0) throw new Error("Git returned a malformed NUL-framed tree diff.");
            const metadata = output.slice(offset, metadataEnd);
            const match = /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40,64}) ([a-f0-9]{40,64}) ([A-Z][0-9]*)$/i.exec(metadata);
            if (!match) throw new Error("Git returned a malformed tree diff entry.");
            entries.push({ mode: match[2], objectId: match[4], name: output.slice(metadataEnd + 1, pathEnd) });
            offset = pathEnd + 1;
        }
        entriesByTree.set(expectedTree, entries);
    }
    if (offset !== output.length) throw new Error("Git returned trailing data after the tree diff.");
    return entriesByTree;
}

// ignoreBOM: true keeps a leading BOM in the text, exactly as Buffer#toString did, so JSON.parse still rejects it.
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeManifest(content: Uint8Array): string | undefined {
    try { return STRICT_UTF8.decode(content); } catch { return undefined; }
}

function parseManifestBatch(bytes: Buffer, objectIds: string[]): Map<string, Buffer> {
    const contents = new Map<string, Buffer>();
    let offset = 0;
    for (const objectId of objectIds) {
        const headerEnd = bytes.indexOf(0x0a, offset);
        if (headerEnd < 0) throw new Error("Git returned a truncated cat-file batch header.");
        const header = bytes.toString("ascii", offset, headerEnd);
        const fields = header.split(" ");
        if (fields.length !== 3 || fields[0].toLowerCase() !== objectId.toLowerCase() || fields[1] !== "blob" || !/^\d+$/.test(fields[2])) {
            throw new Error("Git returned a mismatched cat-file batch header.");
        }
        const size = Number(fields[2]);
        const contentStart = headerEnd + 1;
        const contentEnd = contentStart + size;
        if (contentEnd >= bytes.length || bytes[contentEnd] !== 0x0a) throw new Error("Git returned a cat-file batch with inconsistent object sizes.");
        contents.set(objectId, bytes.subarray(contentStart, contentEnd));
        offset = contentEnd + 1;
    }
    if (offset !== bytes.length) throw new Error("Git returned trailing data after the cat-file batch.");
    return contents;
}

const TAG_FIELD_COUNT = 8;

/**
 * Parses `for-each-ref` output where every one of the 8 fields ends with NUL and git adds a newline after each
 * record. Git refnames and messages cannot contain NUL, so splitting on NUL is unambiguous even when a field is
 * empty (a lightweight tag has no peeled type or object).
 */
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

export class CatalogRepository {
    /** Prepare the registered source clone and return the freshly fetched branch tip without requiring catalog.json. */
    async preparePublishTip(key: string, source: CatalogSource): Promise<string> {
        const parent = path.dirname(catalogRepositoryDirectory(key));
        await fs.mkdir(parent, { recursive: true });
        const repoPath = catalogRepositoryDirectory(key);
        if (!(await this.exists(repoPath))) {
            await withNetworkGit(parent, [
                "clone", "-q", "--bare", "--filter=blob:none", "--single-branch", "--branch", source.branch,
                "--no-tags", "--", source.url, "catalog.git",
            ]);
        } else {
            await this.assertHealthy(repoPath);
        }
        await withNetworkGit(repoPath, [
            "fetch", "--atomic", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin",
            `+refs/heads/${source.branch}:refs/heads/${source.branch}`,
        ]);
        const git = await catalogGit(repoPath, { noLazyFetch: true });
        const tip = (await run(git, ["rev-parse", "--verify", `refs/heads/${source.branch}^{commit}`])).trim();
        if (!OBJECT_ID.test(tip)) throw new Error(`Branch "${source.branch}" did not resolve to a commit.`);
        return tip;
    }

    /** Fetch an installed board's selected branch without changing the registered source branch. */
    async prepareBoardBranch(key: string, source: CatalogSource, branch: string): Promise<string> {
        if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
        const repoPath = catalogRepositoryDirectory(key);
        await this.preparePublishTip(key, source);
        await withNetworkGit(repoPath, [
            "fetch", "--atomic", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin",
            `+refs/heads/${branch}:${BOARD_BRANCH_NAMESPACE}${branch}`,
        ]);
        const git = await catalogGit(repoPath, { noLazyFetch: true });
        const tip = (await run(git, ["rev-parse", "--verify", `${BOARD_BRANCH_NAMESPACE}${branch}^{commit}`])).trim();
        if (!OBJECT_ID.test(tip)) throw new Error(`Branch "${branch}" did not resolve to a commit.`);
        return tip;
    }

    async fetchObjectBlobs(key: string, objectIds: string[], worktreePath?: string): Promise<void> {
        const prefix = worktreePath === undefined
            ? []
            : [`--git-dir=${catalogRepositoryDirectory(key)}`, `--work-tree=${worktreePath}`];
        await this.fetchMissingBlobs(key, objectIds, prefix);
    }

    async refresh(key: string, source: CatalogSource, options: { deadlineMs?: number } = {}): Promise<CatalogRepositoryData> {
        const deadlineMs = options.deadlineMs ?? NETWORK_DEADLINE_MS;
        const parent = path.dirname(catalogRepositoryDirectory(key));
        await fs.mkdir(parent, { recursive: true });
        const repoPath = catalogRepositoryDirectory(key);
        if (!(await this.exists(repoPath))) {
            await withNetworkGit(parent, [
                "clone", "-q", "--bare", "--filter=blob:none", "--single-branch", "--branch", source.branch,
                "--no-tags", "--", source.url, "catalog.git",
            ], deadlineMs);
        } else {
            await this.assertHealthy(repoPath);
        }

        await withNetworkGit(repoPath, [
            "fetch", "--atomic", "--prune", "--prune-tags", "--filter=blob:none", "origin",
            `+refs/heads/${source.branch}:refs/heads/${source.branch}`, "+refs/tags/*:refs/tags/*",
        ], deadlineMs);
        return this.readSnapshot(key, source, deadlineMs);
    }

    async removeRepository(key: string): Promise<void> {
        await fs.rm(catalogRepositoryDirectory(key), { recursive: true, force: true });
    }

    private async exists(filePath: string): Promise<boolean> {
        try { await fs.access(filePath); return true; } catch { return false; }
    }

    private async assertHealthy(repoPath: string): Promise<void> {
        const git = await catalogGit(repoPath, { noLazyFetch: true });
        let bare: string;
        try {
            bare = (await run(git, ["rev-parse", "--is-bare-repository"])).trim();
        } catch (error) {
            if (/not a git repository|bad config|unable to read config/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository is structurally invalid: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
        if (bare !== "true") throw new CorruptCatalogRepositoryError("Catalog Git repository is not bare.");
        try {
            const head = (await run(git, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
            if (!OBJECT_ID.test(head)) throw new CorruptCatalogRepositoryError("Catalog Git repository has no valid HEAD commit.");
        } catch (error) {
            if (error instanceof CorruptCatalogRepositoryError) throw error;
            if (/needed a single revision|bad object|invalid object|not a valid object|could not read|does not exist|is corrupt/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository has an invalid HEAD object: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
        try {
            await run(git, ["fsck", "--connectivity-only", "--no-reflogs"]);
        } catch (error) {
            if (/missing|corrupt|bad object|invalid object|broken link/i.test(errMessage(error))) {
                throw new CorruptCatalogRepositoryError(`Catalog Git repository contains invalid objects: ${errMessage(error)}`, { cause: error });
            }
            throw error;
        }
    }

    private async readSnapshot(key: string, source: CatalogSource, deadlineMs = NETWORK_DEADLINE_MS): Promise<CatalogRepositoryData> {
        const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true });
        const branchCommit = (await run(git, ["rev-parse", "--verify", `refs/heads/${source.branch}^{commit}`])).trim();
        if (!OBJECT_ID.test(branchCommit)) throw new Error(`Branch "${source.branch}" did not resolve to a commit.`);

        const catalogEntry = parseTreeEntry(await run(git, ["ls-tree", "-z", branchCommit, "--", "catalog.json"]));
        if (!catalogEntry || catalogEntry.name !== "catalog.json" || catalogEntry.type !== "blob") {
            throw new InvalidCatalogError(`Branch "${source.branch}" has no catalog.json blob at its tip.`);
        }
        await this.fetchMissingBlobs(key, [catalogEntry.object], [], deadlineMs);
        const catalogCheck = (await this.runWithInput(key, ["cat-file", "--batch-check"], `${catalogEntry.object}\n`)).trim();
        const catalogObject = parseObjectChecks(catalogCheck).get(catalogEntry.object);
        if (catalogObject?.type !== "blob" || catalogObject.size === undefined || catalogObject.size > MAX_CATALOG_BYTES) {
            throw new InvalidCatalogError("catalog.json is missing, is not a blob, or exceeds the 1 MiB size limit.");
        }
        let catalog: Catalog;
        try { catalog = parseCatalog(await run(git, ["cat-file", "blob", catalogEntry.object])); }
        catch (error) { throw new InvalidCatalogError(`catalog.json is invalid: ${errMessage(error)}`); }

        const tagOutput = await runBounded(key, ["for-each-ref", "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(creatordate:iso-strict)%00%(contents:subject)%00%(contents:body)%00", "refs/tags"], MAX_TAG_OUTPUT_BYTES);
        const rawTags = parseTagOutput(tagOutput);
        const tagCommits = Object.create(null) as Record<string, string>;
        const tags: CatalogTag[] = [];
        const catalogIds = catalog.boards.map((board) => board.id);
        for (const item of rawTags) {
            const target = item.objectType === "tag" ? item.peeled : item.object;
            const targetType = item.objectType === "tag" ? item.peeledType : item.objectType;
            if (targetType === "commit" && OBJECT_ID.test(target)) tagCommits[item.tag] = target;
            if (targetType !== "commit" || !OBJECT_ID.test(target)) continue;
            const parsed = parseCatalogReleaseTag(item.tag, catalogIds);
            if (!parsed) continue;
            tags.push({
                tag: item.tag,
                id: parsed.id,
                version: parsed.version,
                commit: target,
                ...(item.date ? { date: item.date } : {}),
                ...(item.objectType === "tag" && item.subject ? { subject: item.subject } : {}),
                ...(item.objectType === "tag" && item.body ? { body: item.body } : {}),
            });
        }
        tags.sort((left, right) => left.tag.localeCompare(right.tag));

        const manifestLocations = await this.resolveManifestLocations(key, tags, catalog);
        const requested = [...new Set(manifestLocations.flatMap((location) => location.manifestBlobId ? [location.manifestBlobId] : []))];
        await this.fetchMissingBlobs(key, requested, [], deadlineMs);
        const { texts: manifestTexts, errors: manifestErrors } = await this.readManifestTexts(key, requested);
        return { branchCommit, catalog, tags, tagCommits, manifestLocations, manifestTexts, manifestErrors };
    }

    private async runWithInput(key: string, args: string[], input: string, prefix: string[] = []): Promise<string> {
        const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true, input: () => input });
        return run(git, [...prefix, ...args]);
    }

    private async binaryWithInput(key: string, args: string[], input: string): Promise<Buffer> {
        const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true, input: () => input });
        return Buffer.from(await git.binaryCatFile(args) as Buffer);
    }

    private async fetchMissingBlobs(key: string, objectIds: string[], prefix: string[] = [], deadlineMs = NETWORK_DEADLINE_MS): Promise<void> {
        if (objectIds.length === 0) return;
        const checks = parseObjectChecks(await this.runWithInput(key, ["cat-file", "--batch-check"], `${objectIds.join("\n")}\n`, prefix));
        const missing = objectIds.filter((oid) => checks.get(oid)?.type === "missing");
        if (missing.length === 0) return;
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), deadlineMs);
        try {
            const networkGit = await catalogGit(catalogRepositoryDirectory(key), {
                noLazyFetch: true,
                abort: controller.signal,
                input: (args) => args.includes("--stdin") ? `${missing.join("\n")}\n` : undefined,
            });
            await run(networkGit, [...prefix, "-c", "fetch.negotiationAlgorithm=noop", "fetch", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "origin", "--stdin"]);
        } finally {
            clearTimeout(deadline);
        }
    }

    private async resolveManifestLocations(key: string, tags: CatalogTag[], catalog: Catalog): Promise<CatalogManifestLocation[]> {
        const boardsById = new Map(catalog.boards.map((board) => [board.id, board]));
        const locations = tags.map((tag): CatalogManifestLocation => ({
            tag: tag.tag,
            id: tag.id,
            version: tag.version,
            commit: tag.commit,
        }));
        const requests = tags.map((tag) => `${tag.commit}:${boardsById.get(tag.id)?.path ?? ""}`);
        if (requests.length === 0) return locations;

        const treeResults = parseBoardTreeChecks(
            await this.runWithInput(key, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], `${requests.join("\n")}\n`),
            requests,
        );
        const uniqueTrees = new Set<string>();
        for (let index = 0; index < locations.length; index += 1) {
            const location = locations[index];
            const result = treeResults[index];
            if ("error" in result) {
                location.error = result.error === "Board path is missing."
                    ? `Board path "${boardsById.get(location.id)?.path ?? ""}" is missing.`
                    : `Board path "${boardsById.get(location.id)?.path ?? ""}" does not resolve to a tree.`;
                continue;
            }
            location.treeHash = result.treeHash;
            uniqueTrees.add(result.treeHash);
        }
        if (uniqueTrees.size === 0) return locations;

        const emptyTree = catalogFormatForObjectId(tags[0].commit);
        const treeIds = [...uniqueTrees];
        const diffInput = treeIds.map((treeId) => `${emptyTree} ${treeId}`).join("\n") + "\n";
        const entriesByTree = parseTreeDiffOutput(
            await this.runWithInput(key, ["diff-tree", "--stdin", "-z"], diffInput),
            emptyTree,
            treeIds,
        );
        for (const location of locations) {
            if (!location.treeHash) continue;
            const manifestEntry = entriesByTree.get(location.treeHash)?.find((entry) => entry.name === "board-manifest.json");
            if (!manifestEntry) {
                location.error = `board-manifest.json is missing at "${boardsById.get(location.id)?.path ?? ""}".`;
            } else if (manifestEntry.mode !== "100644" && manifestEntry.mode !== "100755") {
                location.error = `board-manifest.json at "${boardsById.get(location.id)?.path ?? ""}" has unsupported mode ${manifestEntry.mode}.`;
            } else {
                location.manifestBlobId = manifestEntry.objectId;
            }
        }
        return locations;
    }

    private async readManifestTexts(key: string, objectIds: string[]): Promise<{ texts: Map<string, string>; errors: Map<string, string> }> {
        const uniqueIds = [...new Set(objectIds)];
        const texts = new Map<string, string>();
        const errors = new Map<string, string>();
        if (uniqueIds.length === 0) return { texts, errors };
        const checks = uniqueIds.length
            ? parseObjectChecks(await this.runWithInput(key, ["cat-file", "--batch-check"], `${uniqueIds.join("\n")}\n`))
            : new Map<string, { type: string; size?: number }>();
        const availableIds: string[] = [];
        for (const objectId of uniqueIds) {
            const object = checks.get(objectId);
            if (object?.type !== "blob" || object.size === undefined) {
                errors.set(objectId, "board-manifest.json blob is unavailable locally.");
            } else if (object.size > MAX_MANIFEST_BYTES) {
                errors.set(objectId, `board-manifest.json exceeds the ${MAX_MANIFEST_BYTES / (1024 * 1024)} MiB size limit.`);
            } else {
                availableIds.push(objectId);
            }
        }
        if (availableIds.length === 0) return { texts, errors };

        const git = await catalogGit(catalogRepositoryDirectory(key), { noLazyFetch: true });
        let contents: Map<string, Buffer>;
        try {
            contents = parseManifestBatch(await this.binaryWithInput(key, ["--batch"], `${availableIds.join("\n")}\n`), availableIds);
        } catch {
            contents = new Map();
            for (const objectId of availableIds) {
                contents.set(objectId, Buffer.from(await git.binaryCatFile(["blob", objectId]) as Buffer));
            }
        }
        for (const [objectId, content] of contents) {
            const text = decodeManifest(content);
            if (text === undefined) errors.set(objectId, "board-manifest.json is not valid UTF-8.");
            else texts.set(objectId, text);
        }
        return { texts, errors };
    }
}

function catalogFormatForObjectId(objectId: string): string {
    return objectId.length === 64 ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1;
}

export const catalogRepository = new CatalogRepository();
