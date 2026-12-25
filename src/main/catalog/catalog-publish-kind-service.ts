import fs from "node:fs/promises";
import path from "node:path";
import { parseCatalogDocument } from "../../shared/catalog/catalog-format";
import { codedError } from "../../shared/coded-error";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";
import type { CatalogKindDescription, OnDemandCatalogKindDescription } from "../../shared/catalog/catalog-kind";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { CATALOG_ID_IN_USE, CATALOG_ITEM_MOVED, type CatalogInstallRecord } from "../../shared/catalog/catalog-install";
import {
    CATALOG_GIT_IDENTITY_MISSING, CATALOG_RELEASE_TAG_CONFLICT, insertCatalogEntry, catalogPullRequestBranch, compareCatalogReleaseVersion,
    isCatalogChangedList, type CatalogKindPublishRequest, type CatalogKindPublishResult, type CatalogKindReleaseRequest,
    type CatalogKindReleaseResult, type CatalogReleaseReview,
} from "../../shared/catalog/catalog-publish";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/catalog/catalog-source";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { isGitObjectId } from "../../shared/git-object-id";
import { parseStrictSemVer } from "../../shared/version-utils";
import { catalogSourceService } from "./catalog-source-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import type { RegisteredCatalogSource } from "./catalog-source-registry";
import { validateCatalogPublishPath, setCatalogPublishManifestVersion } from "./catalog-publish-kinds";
import { CatalogPublishFileReview } from "./catalog-publish-review";
import { CatalogTreeBuilder, type CatalogTreeLocation } from "./catalog-tree-builder";
import { catalogIndexLocation, installCatalogIndex, catalogGitTarget, refreshCatalogIndex, resolveCatalogIndexPin, isNotFound } from "./catalog-index-store";
import { catalogRepositoryDirectory } from "./catalog-repository";
import { pushCatalogRefspecs, linkCatalogCheckout, readCatalogRemoteTag, fetchCatalogRemoteTag, catalogRemoteBranchContains } from "./catalog-remote-update";
import { createCatalogPullRequest } from "./host-pull-request";
import { pullRequestWarning, requireListedEntry } from "./catalog-push-rules";
import { catalogInstallService } from "./catalog-install-service";
import { catalogInstallStore } from "./catalog-install-store";
import { assertSafeItemRoot } from "./catalog-item-root";
import { onDemandCatalogRepository } from "./on-demand-catalog-repository";
import { publishCatalog, listCatalogPublishFiles, selectCatalogPublishFiles, type CatalogPublishPolicy, type CatalogPublishInput } from "./catalog-publish";
import { PushMoved } from "../git/git-push";
import { planCatalogFolderUpdate, releaseCatalogFolder, runCatalogGit, updateCatalogFolderToTip, writeCatalogManifestIfUnchanged, type CatalogReleaseFlowPolicy } from "./catalog-release";
import { catalogCheckoutService } from "./catalog-checkout";

interface KindLocation extends CatalogTreeLocation { sourceKey: string; entryPath: string; }

function descriptor(kind: OnDemandCatalogKind): OnDemandCatalogKindDescription {
    return onDemandCatalogKinds[kind];
}

function reviewFor(kind: OnDemandCatalogKind): CatalogPublishFileReview {
    return new CatalogPublishFileReview(descriptor(kind).label);
}

function treeBuilder(kind: OnDemandCatalogKind, review: CatalogPublishFileReview): CatalogTreeBuilder {
    const itemKind = descriptor(kind);
    return new CatalogTreeBuilder({
        catalogFile: itemKind.catalogFile,
        manifestFile: itemKind.manifestFile,
        maxCatalogBytes: 1024 * 1024,
        folderLabel: itemKind.label,
        validatePath: (id, value) => validateCatalogPublishPath(kind, id, value),
        readVersion: (text) => {
            const parsed = JSON.parse(text) as { version?: unknown };
            if (typeof parsed.version !== "string" || !parseStrictSemVer(parsed.version)) throw new TypeError("A strict SemVer manifest version is required.");
            return parsed.version;
        },
        invalidCommit: () => new Error("Git did not return a valid catalog commit."),
        catalogTooLarge: () => new Error("Catalog exceeds the 1 MiB size limit."),
        incompatibleCatalog: () => new Error(`${itemKind.catalogFile} has an incompatible entry.`),
        identityMissing: () => codedError(CATALOG_GIT_IDENTITY_MISSING),
        review,
        fetchObjectBlobs: (sourceKey, objects) => onDemandCatalogRepository.fetchObjectBlobs(kind, sourceKey, objects),
    });
}

function makeLocation(request: CatalogKindPublishRequest, requireDefaultPath = true): KindLocation {
    if (!request || !Object.hasOwn(onDemandCatalogKinds, request.kind) || !isCatalogSourceKey(request.sourceKey)
        || !descriptor(request.kind).isValidId(request.id) || typeof request.root !== "string" || !path.isAbsolute(request.root)
        || typeof request.path !== "string" || !Array.isArray(request.include)
        || request.include.some((item) => typeof item !== "string") || typeof request.version !== "string" || !parseStrictSemVer(request.version)
        || (request.pullRequest !== undefined && typeof request.pullRequest !== "boolean")) throw new TypeError("Invalid catalog publish request.");
    const entryPath = validateCatalogPublishPath(request.kind, request.id, request.path);
    if (requireDefaultPath && entryPath !== descriptor(request.kind).defaultPath(request.id)) {
        throw new TypeError(`Publish path must be "${descriptor(request.kind).defaultPath(request.id)}".`);
    }
    const rootPath = path.resolve(request.root);
    if (path.basename(rootPath) !== request.id) throw new TypeError(`The ${request.kind} folder name must match its catalog id.`);
    const repo = catalogRepositoryDirectory(request.sourceKey);
    const { index, pin } = catalogIndexLocation(repo, request.kind, { path: rootPath });
    return { repo, root: { path: rootPath }, index, pin, sourceKey: request.sourceKey, id: request.id, entryPath };
}

function parseEntry(text: string | undefined, id: string, kind: CatalogKindDescription): { id: string; path: string } | undefined {
    if (!text) return undefined;
    return parseCatalogDocument(text, { entriesKey: kind.entriesKey, entryLabel: kind.kind, isValidId: kind.isValidId }).entries.find((entry) => entry.id === id);
}

async function requireItemFolder(root: string, id: string): Promise<void> {
    if (await assertSafeItemRoot(root, id) !== "present") throw new TypeError("Publishing requires the real local item folder named by its catalog id.");
}

/** Whether another install still owns this id: shown, and its folder is not gone. */
async function ownedElsewhere(prior: CatalogInstallRecord, sourceKey: string, root: string): Promise<boolean> {
    if (prior.sourceKey === sourceKey && resolvedPathCompareKey(prior.root) === resolvedPathCompareKey(root)) return false;
    if (!catalogInstallStore.isShown(prior)) return false;
    return fs.lstat(prior.root).then(() => true, (error: unknown) => {
        if (isNotFound(error)) return false;
        throw error;
    });
}

/** Kind policy adapter over the staged neutral publish and review engines. */
export class CatalogPublishKindService {
    async listFiles(request: Omit<CatalogKindPublishRequest, "include" | "version" | "pullRequest">): Promise<Awaited<ReturnType<typeof listCatalogPublishFiles>>> {
        const full = { ...request, include: [], version: "0.1.0" } as CatalogKindPublishRequest;
        const location = makeLocation(full, false);
        const review = reviewFor(request.kind);
        await requireItemFolder(location.root.path, request.id);
        const manifestPath = path.join(location.root.path, descriptor(request.kind).manifestFile);
        const manifestInfo = await fs.lstat(manifestPath);
        if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
        descriptor(request.kind).validateManifest(await fs.readFile(manifestPath, "utf8"), request.id);
        return listCatalogPublishFiles(location, {
            location: () => location,
            rootKey: (value) => resolvedPathCompareKey(value.root.path),
            sourceKey: () => request.sourceKey,
            runRootAndSource: (rootKey, sourceKey, operation) => catalogOperationQueue.runRootAndSource(rootKey, sourceKey, operation),
            requireSource: (sourceKey) => catalogSourceService.requireSource(sourceKey, { enabled: false }),
            assertLocalFolder: async () => undefined,
            prepareTip: (sourceKey, registered) => onDemandCatalogRepository.preparePublishTip(request.kind, sourceKey, registered),
            review,
        });
    }

    async publish(request: CatalogKindPublishRequest): Promise<CatalogKindPublishResult> {
        const location = makeLocation(request);
        const kind = descriptor(request.kind);
        const review = reviewFor(request.kind);
        const builder = treeBuilder(request.kind, review);
        return catalogInstallService.transaction(request.kind, request.id, () => catalogOperationQueue.runRootAndSource(resolvedPathCompareKey(location.root.path), request.sourceKey, async () => {
            const source = await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            const prior = await catalogInstallStore.get(request.kind, request.id);
            if (prior && await ownedElsewhere(prior, request.sourceKey, location.root.path)) {
                throw codedError(CATALOG_ID_IN_USE, `Catalog item "${request.id}" is already installed from another source or folder.`);
            }
            await requireItemFolder(location.root.path, request.id);
            const manifestPath = path.join(location.root.path, kind.manifestFile);
            const manifestInfo = await fs.lstat(manifestPath);
            if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
            const manifestText = await fs.readFile(manifestPath, "utf8");
            const manifest = kind.validateManifest(manifestText, request.id);
            if (manifest.version && manifest.version !== request.version) throw new TypeError("The manifest version changed. Review and confirm again.");
            const updatedManifest = setCatalogPublishManifestVersion(request.kind, request.id, manifestText, request.version);
            await onDemandCatalogRepository.preparePublishTip(request.kind, request.sourceKey, source);
            const include = await selectCatalogPublishFiles(location, request.include, kind.manifestFile, review);
            const publishInput: CatalogPublishInput = { sourceKey: request.sourceKey, id: request.id, path: location.entryPath, include, pullRequest: request.pullRequest };
            const policy: CatalogPublishPolicy<KindLocation, RegisteredCatalogSource, CatalogKindPublishResult> = {
                prepareTip: (key, registered) => onDemandCatalogRepository.preparePublishTip(request.kind, key, registered),
                readCatalog: (target, tip) => builder.readCatalogAtTip(target, tip),
                entryAt: (text, id) => parseEntry(text, id, kind),
                pathTree: (target, tip, itemPath) => builder.pathTree(target, tip, itemPath),
                pathObstruction: (target, tip, itemPath) => builder.pathObstruction(target, tip, itemPath),
                insertEntry: (text, id, itemPath) => insertCatalogEntry(text, id, itemPath, kind),
                manifestOverride: { file: kind.manifestFile, text: updatedManifest },
                requireIdentity: (target) => builder.requireIdentity(target),
                buildFolderTree: (target, files, overrides, modeTree) => builder.buildFolderTree(target, files, overrides, undefined, modeTree),
                buildCommit: (target, commit) => builder.buildCommit(target, { tip: commit.tip, folderPath: commit.path, folderTree: commit.tree,
                    catalogText: commit.catalogText, message: commit.message }),
                sourceBranch: (registered) => registered.branch,
                publishBranch: (_target, registered, commit) => request.pullRequest ? catalogPullRequestBranch(request.id, commit, kind.isValidId) : registered.branch,
                push: async (target, refspec) => {
                    const result = await pushCatalogRefspecs(target, [refspec], {});
                    if (result === "moved") return new PushMoved(() => new Error("The target branch moved again while publishing. Try again."));
                    if (result === "refused") return { kind: "refused" };
                    return undefined;
                },
                link: async (target, registered, link, _identical) => {
                    await writeCatalogManifestIfUnchanged(manifestPath, manifestText, updatedManifest, kind.manifestFile);
                    const linked = await linkCatalogCheckout(target, { key: request.sourceKey, branch: registered.branch },
                        { branch: link.branch, commit: link.commit, tree: link.tree, version: link.version, expectedPath: link.path }, {
                            refreshFailed: (detail) => new Error(`The catalog could not be refreshed: ${detail ?? "no result"}.`),
                            itemAbsent: () => new Error("The catalog does not list the item at its path."),
                            treeChanged: () => new Error("The item changed on the branch after the push."),
                        }, {
                            refresh: (value) => onDemandCatalogRepository.refresh(request.kind, value.key, registered),
                            refreshed: (state) => state.catalogPresent,
                            refreshError: () => undefined,
                            itemPath: (state, id) => state.catalog.entries.find((entry) => entry.id === id)?.path,
                            branchTip: (value, branch) => branch === value.branch ? onDemandCatalogRepository.preparePublishTip(request.kind, value.key, registered)
                                : onDemandCatalogRepository.prepareBranchTip(request.kind, value.key, registered, branch),
                            pathTree: (targetLocation, commit, itemPath) => builder.pathTree(targetLocation, commit, itemPath),
                            install: (targetLocation, options) => installCatalogIndex({ repo: targetLocation.repo, root: targetLocation.root.path,
                                index: targetLocation.index, pin: targetLocation.pin }, { commit: options.commit, tree: options.tree, refresh: true }),
                        });
                    const result: CatalogKindPublishResult = { kind: "done", ...linked, branch: link.branch };
                    try {
                        await catalogInstallStore.replace(request.kind, request.id, prior, { kind: request.kind, sourceKey: request.sourceKey,
                            id: request.id, root: target.root.path, path: link.path, version: linked.version,
                            ref: { kind: "branch", branch: link.branch }, commit: linked.commit, treeHash: linked.treeHash,
                            origin: "published" });
                        catalogInstallService.forgetUndo(request.kind, request.id);
                    } catch (error) {
                        await catalogCheckoutService.dropIndex({ repo: target.repo, root: target.root.path, index: target.index, pin: target.pin,
                            sourceKey: request.sourceKey, itemId: request.id, itemPath: link.path, catalogKind: request.kind }).catch((_error: unknown): undefined => undefined);
                        throw error;
                    }
                    return result;
                },
                pullRequest: async (target, registered, branch, _commit, version) => {
                    const manifestWarning = await pullRequestWarning(() => writeCatalogManifestIfUnchanged(manifestPath, manifestText, updatedManifest, kind.manifestFile));
                    const pull = await createCatalogPullRequest({ repositoryUrl: registered.url,
                        gitDirectory: target.repo, branch, base: registered.branch, title: `${request.id} ${version}` });
                    return { ...pull, ...(manifestWarning ? { manifestWarning } : {}) };
                },
                resultPullRequest: (branch, details) => ({ kind: "pull-request", branch, ...details }),
                sameIdAtOtherPath: (id, existingPath) => new Error(`Catalog id "${id}" is already published at "${existingPath}".`),
                occupiedPath: (itemPath) => new Error(`Catalog path "${itemPath}" is occupied with different content.`),
                obstructedPath: (itemPath, obstruction) => new Error(`Catalog path "${itemPath}" conflicts with "${obstruction}".`),
                pullRequestFailure: (branch, detail) => new Error(`Pull request branch ${branch} was pushed, but pull request creation failed: ${detail}`),
            };
            return publishCatalog(location, source, publishInput, include, request.version, policy);
        }));
    }

    /** What a Release of an installed item shows. */
    async reviewRelease(request: Pick<CatalogKindReleaseRequest, "kind" | "id" | "commit">): Promise<CatalogReleaseReview> {
        if (!request || !Object.hasOwn(onDemandCatalogKinds, request.kind) || typeof request.id !== "string"
            || !descriptor(request.kind).isValidId(request.id) || !isGitObjectId(request.commit)) {
            throw new TypeError("Invalid catalog release request.");
        }
        const builder = treeBuilder(request.kind, reviewFor(request.kind));
        return catalogInstallService.onRecord(request, async (record) => {
            const location = makeLocation({ kind: record.kind, sourceKey: record.sourceKey, id: record.id, root: record.root,
                path: record.path, include: [], version: "0.1.0" }, false);
            const source = await catalogSourceService.requireSource(record.sourceKey, { enabled: false });
            await requireItemFolder(location.root.path, request.id);
            await onDemandCatalogRepository.preparePublishTip(request.kind, record.sourceKey, source);
            const pin = await resolveCatalogIndexPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin },
                location.entryPath, record);
            return builder.reviewFolder(location, record.path, pin.commit);
        });
    }

    async release(request: CatalogKindReleaseRequest): Promise<CatalogKindReleaseResult> {
        if (!request || !Object.hasOwn(onDemandCatalogKinds, request.kind) || typeof request.id !== "string"
            || !descriptor(request.kind).isValidId(request.id) || !isGitObjectId(request.commit)
            || !Array.isArray(request.include) || request.include.some((item) => typeof item !== "string")
            || typeof request.version !== "string" || !parseStrictSemVer(request.version)
            || (request.reviewed !== undefined && !isCatalogChangedList(request.reviewed))
            || (request.pullRequest !== undefined && typeof request.pullRequest !== "boolean")
            || (request.notes !== undefined && (typeof request.notes !== "string" || request.notes.length > 32_000 || request.notes.includes("\0")))) {
            throw new TypeError("Invalid catalog release request.");
        }
        const kind = descriptor(request.kind);
        const review = reviewFor(request.kind);
        const builder = treeBuilder(request.kind, review);
        return catalogInstallService.transaction(request.kind, request.id, () => catalogInstallService.onRecord(request, async (record) => {
            const location = makeLocation({ kind: record.kind, sourceKey: record.sourceKey, id: record.id, root: record.root,
                path: record.path, include: request.include, version: request.version }, false);
            const source = await catalogSourceService.requireSource(record.sourceKey, { enabled: false });
            const branch = record.ref.kind === "branch" && isValidCatalogBranch(record.ref.branch) ? record.ref.branch : source.branch;
            await requireItemFolder(location.root.path, request.id);
            // Before any write: nothing is pushed for a removed item, and a release from the old folder of a moved one would push a
            // tag the catalog cannot read.
            const tip = await onDemandCatalogRepository.preparePublishTip(request.kind, record.sourceKey, source);
            const listed = requireListedEntry(parseEntry(await builder.readCatalogAtTip(location, tip), request.id, kind));
            if (listed.path !== record.path) throw codedError(CATALOG_ITEM_MOVED, listed.path);
            const manifestPath = path.join(location.root.path, kind.manifestFile);
            const manifestInfo = await fs.lstat(manifestPath);
            if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
            const originalManifest = await fs.readFile(manifestPath, "utf8");
            const validation = kind.validateManifest(originalManifest, request.id);
            const updatedManifest = setCatalogPublishManifestVersion(request.kind, request.id, originalManifest, request.version);
            const versionOrder = validation.version ? compareCatalogReleaseVersion(validation.version, request.version) : "invalid";
            if (versionOrder === "invalid" || versionOrder === "lower") throw new TypeError("Release version must be strict SemVer and cannot be lower than the current version.");
            const pin = await resolveCatalogIndexPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin },
                location.entryPath, record);
            const state = { base: pin.commit, rebases: 0, reviewed: request.reviewed };
            const policy: CatalogReleaseFlowPolicy<KindLocation, RegisteredCatalogSource, import("./catalog-tree-builder").FolderSnapshot, CatalogKindReleaseResult> = {
                requireIdentity: (target) => builder.requireIdentity(target),
                buildCommit: (target, commit) => builder.buildCommit(target, { tip: commit.tip, folderPath: commit.path, folderTree: commit.tree, message: commit.message }),
                pullRequestBranch: (id, commit) => catalogPullRequestBranch(id, commit, kind.isValidId),
                push: async (target, refspecs, options) => {
                    const outcome = await pushCatalogRefspecs(target, refspecs, { atomic: options.atomic, didLand: options.didLand });
                    if (outcome === "moved") return new PushMoved(() => new Error(options.movedAgain));
                    if (outcome === "refused") return { kind: "refused" };
                    return undefined;
                },
                createPullRequest: (target, registered, prBranch, base, version) => createCatalogPullRequest({
                    repositoryUrl: registered.url, gitDirectory: target.repo, branch: prBranch, base, title: `${request.id} ${version}`,
                }),
                pullRequestResult: (prBranch, details) => ({ kind: "pull-request", branch: prBranch, ...details }),
                link: async (target, registered, targetBranch, commit, tree, version) => {
                    const linked = await linkCatalogCheckout(target, { key: record.sourceKey, branch: registered.branch },
                        { branch: targetBranch, commit, tree, version, expectedPath: record.path }, {
                            refreshFailed: (detail) => new Error(`The catalog could not be refreshed: ${detail ?? "no result"}.`),
                            itemAbsent: () => new Error("The catalog does not list the item at its path."),
                            treeChanged: () => new Error("The item changed on the branch after the push."),
                        }, {
                            refresh: (value) => onDemandCatalogRepository.refresh(request.kind, value.key, registered),
                            refreshed: (snapshot) => snapshot.catalogPresent,
                            refreshError: () => undefined,
                            itemPath: (snapshot, id) => snapshot.catalog.entries.find((entry) => entry.id === id)?.path,
                            branchTip: (_value, targetRef) => targetRef === registered.branch
                                ? onDemandCatalogRepository.preparePublishTip(request.kind, record.sourceKey, registered)
                                : onDemandCatalogRepository.prepareBranchTip(request.kind, record.sourceKey, registered, targetRef),
                            pathTree: (targetLocation, tip, entryPath) => builder.pathTree(targetLocation, tip, entryPath),
                            install: (targetLocation, options) => installCatalogIndex({ repo: targetLocation.repo, root: targetLocation.root.path,
                                index: targetLocation.index, pin: targetLocation.pin }, { commit: options.commit, tree: options.tree, refresh: true }),
                        });
                    // A failed write is reported and keeps the index: the pin is right, and a retry writes the record.
                    await catalogInstallStore.replace(record.kind, record.id, record, { ...record, version: linked.version,
                        ref: { kind: "release", tag: kind.formatTag(request.id, version) }, commit: linked.commit, treeHash: linked.treeHash });
                    catalogInstallService.forgetUndo(record.kind, record.id);
                    return linked;
                },
                done: (linked, targetBranch) => ({ kind: "done", ...linked, tag: targetBranch }),
                releaseDone: (linked, tag) => ({ kind: "done", ...linked, tag }),
                planFolderUpdate: (target, registered, targetBranch, folderPath, files, currentState, overrides) => planCatalogFolderUpdate(target, registered, targetBranch, folderPath, files, currentState, {
                    maxRebases: 2,
                    snapshotFolder: (folderLocation, selected, itemPath, base, changed) => builder.snapshotFolder(folderLocation, selected, itemPath, base, changed),
                    prepareTip: (folderLocation, catalogSource, branchName) => branchName === catalogSource.branch
                        ? onDemandCatalogRepository.preparePublishTip(request.kind, record.sourceKey, catalogSource)
                        : onDemandCatalogRepository.prepareBranchTip(request.kind, record.sourceKey, catalogSource, branchName),
                    pathTree: (folderLocation, tip, itemPath) => builder.pathTree(folderLocation, tip, itemPath),
                    pathChanges: (folderLocation, from, to, itemPath) => builder.pathChanges(folderLocation, from, to, itemPath),
                    updateFolderToTip: (folderLocation, baseTree, tipTree, tip, remote, local) => updateCatalogFolderToTip(folderLocation, baseTree, tipTree, tip, remote, local, {
                        target: (targetLocation) => ({ repo: targetLocation.repo, root: targetLocation.root.path, index: targetLocation.index,
                            pin: targetLocation.pin, sourceKey: targetLocation.sourceKey, itemId: request.id, itemPath: folderPath, catalogKind: request.kind }),
                        refresh: refreshCatalogIndex,
                    }),
                    conflict: (remote, local) => ({ kind: "conflict", remote, local }),
                }, overrides),
                remoteTag: (target, tag) => readCatalogRemoteTag(target, tag),
                snapshotTree: async (target, itemPath, files, base, changed) => (await builder.snapshotFolder(target, files, itemPath, base, changed)).tree,
                taggedTree: async (target, tag, commit, itemPath) => { await fetchCatalogRemoteTag(target, tag); return builder.pathTree(target, commit, itemPath); },
                remoteBranchContains: (target, branchName, commit) => catalogRemoteBranchContains(target, branchName, commit),
                createTag: async (target, tag, commit, message) => { await runCatalogGit(catalogGitTarget({ repo: target.repo, root: target.root.path, index: target.index }), ["tag", "-a", "-f", tag, commit, "-m", message]); },
                formatTag: (id, version) => kind.formatTag(id, version),
                writeManifest: (target, original, updated) => writeCatalogManifestIfUnchanged(path.join(target.root.path, kind.manifestFile), original, updated, kind.manifestFile),
                pushMovedAgain: "The target branch moved again while pushing. Try again.",
                releaseMovedAgain: "The target branch moved again while releasing. Try again.",
                releaseTagConflict: () => codedError(CATALOG_RELEASE_TAG_CONFLICT),
                pushRequestMessage: (pushRequest) => pushRequest.message?.trim() || `Update ${pushRequest.id}`,
                releaseRequestMessage: (_releaseRequest, version) => `Release ${request.id} ${version}`,
                tagMessage: (_releaseRequest, version) => request.notes?.trim() || `${request.id} ${version}`,
            };
            return releaseCatalogFolder(location, { source, branch, path: record.path }, {
                id: request.id, pullRequest: request.pullRequest, version: request.version, notes: request.notes,
            }, request.include, state, { version: request.version, originalManifest, updatedManifest, manifestFile: kind.manifestFile }, policy);
        }));
    }
}

export const catalogPublishKindService = new CatalogPublishKindService();
