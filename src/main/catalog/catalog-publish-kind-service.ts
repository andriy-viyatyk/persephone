import fs from "node:fs/promises";
import path from "node:path";
import { parseCatalogDocument } from "../../shared/catalog/catalog-format";
import { codedError } from "../../shared/coded-error";
import { toolsetCatalogKind, siteExtensionCatalogKind } from "../../shared/catalog/catalog-kinds";
import type { CatalogKindDescription } from "../../shared/catalog/catalog-kind";
import { CATALOG_GIT_IDENTITY_MISSING, CATALOG_RELEASE_TAG_CONFLICT, insertCatalogEntry, catalogPullRequestBranch, compareCatalogReleaseVersion } from "../../shared/catalog/catalog-publish";
import type { CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseRequest, CatalogKindReleaseResult } from "../../shared/catalog/catalog-publish";
import { isCatalogSourceKey, isValidCatalogBranch } from "../../shared/board/catalog-source";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { isGitObjectId } from "../../shared/git-object-id";
import { parseStrictSemVer } from "../../shared/version-utils";
import { boardCatalogService } from "../board-catalog/catalog-service";
import { catalogOperationQueue } from "../board-catalog/catalog-operation-queue";
import { catalogRepository } from "../board-catalog/catalog-repository";
import type { RegisteredCatalogSource } from "../board-catalog/source-registry";
import { validateCatalogPublishManifest, validateCatalogPublishPath, isToolsetPublishSecretPath, toolsetPublishSelectionPolicy, siteExtensionPublishSelectionPolicy, setCatalogPublishManifestVersion } from "./catalog-publish-kinds";
import { CatalogPublishFileReview } from "./catalog-publish-review";
import { CatalogTreeBuilder, type CatalogTreeLocation } from "./catalog-tree-builder";
import { catalogIndexLocation, installCatalogIndex, catalogGitTarget, refreshCatalogIndex, resolveCatalogIndexPin } from "./catalog-index-store";
import { catalogRepositoryDirectory } from "./catalog-repository";
import { pushCatalogRefspecs, linkCatalogCheckout, readCatalogRemoteTag, catalogRemoteBranchContains } from "./catalog-remote-update";
import { createCatalogPullRequest } from "./host-pull-request";
import { catalogAdoptionStore } from "./catalog-adoption-store";
import { onDemandCatalogRepository } from "./on-demand-catalog-repository";
import { publishCatalog, listCatalogPublishFiles, selectCatalogPublishFiles, type CatalogPublishPolicy, type CatalogPublishInput } from "./catalog-publish";
import { PushMoved } from "../git/git-push";
import { planCatalogFolderUpdate, releaseCatalogFolder, runCatalogGit, updateCatalogFolderToTip, writeCatalogManifestIfUnchanged, type CatalogReleaseFlowPolicy } from "./catalog-release";
import { GIT_PUSH_DEADLINE_MS } from "../git/git-runner";
import { catalogCheckoutService } from "./catalog-checkout";

interface KindLocation extends CatalogTreeLocation { sourceKey: string; entryPath: string; }

function descriptor(kind: CatalogKindPublishRequest["kind"]): CatalogKindDescription {
    return kind === "toolset" ? toolsetCatalogKind : siteExtensionCatalogKind;
}

function reviewFor(kind: CatalogKindPublishRequest["kind"]): CatalogPublishFileReview {
    return new CatalogPublishFileReview(kind === "toolset" ? toolsetPublishSelectionPolicy() : siteExtensionPublishSelectionPolicy());
}

function treeBuilder(kind: CatalogKindPublishRequest["kind"], review: CatalogPublishFileReview): CatalogTreeBuilder {
    const itemKind = descriptor(kind);
    return new CatalogTreeBuilder({
        catalogFile: itemKind.catalogFile,
        manifestFile: itemKind.manifestFile,
        maxCatalogBytes: 1024 * 1024,
        folderLabel: kind === "toolset" ? "toolset" : "site extension",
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
        fetchObjectBlobs: (sourceKey, objects) => catalogRepository.fetchObjectBlobs(sourceKey, objects),
        validateSelectedPath: kind === "toolset" ? (relativePath) => {
            if (isToolsetPublishSecretPath(relativePath)) throw new TypeError(".env files are never published.");
        } : undefined,
    });
}


/**
 * A toolset never publishes a `.env*` file: naming one is refused, and one inside a selected folder is left out.
 * Site extensions keep the reviewed selection as it is.
 */
async function selectToolsetSafeFiles(request: CatalogKindPublishRequest, location: KindLocation, review: Parameters<typeof selectCatalogPublishFiles>[3]): Promise<string[]> {
    if (request.kind === "toolset" && request.include.some(isToolsetPublishSecretPath)) throw new TypeError(".env files are never published.");
    const include = await selectCatalogPublishFiles(location, request.include, descriptor(request.kind).manifestFile, review);
    return request.kind === "toolset" ? include.filter((file) => !isToolsetPublishSecretPath(file)) : include;
}
function makeLocation(request: CatalogKindPublishRequest, requireDefaultPath = true): KindLocation {
    if (!request || (request.kind !== "toolset" && request.kind !== "siteExtension") || !isCatalogSourceKey(request.sourceKey)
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

async function assertSafeCatalogRoot(root: string, id: string): Promise<void> {
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink() || path.basename(root) !== id
        || resolvedPathCompareKey(await fs.realpath(root)) !== resolvedPathCompareKey(root)) {
        throw new TypeError("Publishing requires the real local item folder named by its catalog id.");
    }
}

/** Kind policy adapter over the staged neutral publish and review engines. */
export class CatalogPublishKindService {
    async listFiles(request: Omit<CatalogKindPublishRequest, "include" | "version" | "pullRequest">): Promise<Awaited<ReturnType<typeof listCatalogPublishFiles>>> {
        const full = { ...request, include: [], version: "0.1.0" } as CatalogKindPublishRequest;
        const location = makeLocation(full, false);
        const review = reviewFor(request.kind);
        await assertSafeCatalogRoot(location.root.path, request.id);
        const manifestPath = path.join(location.root.path, descriptor(request.kind).manifestFile);
        const manifestInfo = await fs.lstat(manifestPath);
        if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
        validateCatalogPublishManifest(request.kind, request.id, await fs.readFile(manifestPath, "utf8"));
        return listCatalogPublishFiles(location, {
            location: () => location,
            rootKey: (value) => resolvedPathCompareKey(value.root.path),
            sourceKey: () => request.sourceKey,
            runRootAndSource: (rootKey, sourceKey, operation) => catalogOperationQueue.runRootAndSource(rootKey, sourceKey, operation),
            requireSource: (sourceKey) => boardCatalogService.requireSource(sourceKey, { enabled: false }),
            assertLocalFolder: async () => undefined,
            prepareTip: (sourceKey, registered) => catalogRepository.preparePublishTip(sourceKey, registered),
            review,
        });
    }

    async publish(request: CatalogKindPublishRequest): Promise<CatalogKindPublishResult> {
        const location = makeLocation(request);
        const kind = descriptor(request.kind);
        const review = reviewFor(request.kind);
        const builder = treeBuilder(request.kind, review);
        return catalogOperationQueue.runRootAndSource(resolvedPathCompareKey(location.root.path), request.sourceKey, async () => {
            const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            const prior = (await catalogAdoptionStore.list()).find((record) => record.kind === request.kind
                && record.sourceKey === request.sourceKey && record.id === request.id);
            if (prior && resolvedPathCompareKey(prior.root) !== resolvedPathCompareKey(location.root.path)) {
                throw new Error(`Catalog item "${request.id}" is already mapped from another local folder.`);
            }
            await assertSafeCatalogRoot(location.root.path, request.id);
            const manifestPath = path.join(location.root.path, kind.manifestFile);
            const manifestInfo = await fs.lstat(manifestPath);
            if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
            const manifestText = await fs.readFile(manifestPath, "utf8");
            const manifest = validateCatalogPublishManifest(request.kind, request.id, manifestText);
            if (manifest.version && manifest.version !== request.version) throw new TypeError("The manifest version changed. Review and confirm again.");
            const updatedManifest = setCatalogPublishManifestVersion(request.kind, request.id, manifestText, request.version);
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            const include = await selectToolsetSafeFiles(request, location, review);
            const publishInput: CatalogPublishInput = { sourceKey: request.sourceKey, id: request.id, path: location.entryPath, include, pullRequest: request.pullRequest };
            const policy: CatalogPublishPolicy<KindLocation, RegisteredCatalogSource, CatalogKindPublishResult> = {
                prepareTip: (key, registered) => catalogRepository.preparePublishTip(key, registered),
                readCatalog: (target, tip) => builder.readCatalogAtTip(target, tip),
                entryAt: (text, id) => parseEntry(text, id, kind),
                pathTree: (target, tip, itemPath) => builder.pathTree(target, tip, itemPath),
                pathObstruction: (target, tip, itemPath) => builder.pathObstruction(target, tip, itemPath),
                insertEntry: (text, id, itemPath) => insertCatalogEntry(text, id, itemPath, kind),
                manifestOverride: { file: kind.manifestFile, text: updatedManifest },
                requireIdentity: (target) => builder.requireIdentity(target),
                buildFolderTree: (target, files, overrides) => builder.buildFolderTree(target, files, overrides),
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
                    await writeCatalogManifestIfUnchanged(manifestPath, manifestText, updatedManifest, kind.manifestFile, "publish");
                    const linked = await linkCatalogCheckout(target, { key: request.sourceKey, branch: registered.branch },
                        { branch: link.branch, commit: link.commit, tree: link.tree, version: link.version, expectedPath: link.path }, {
                            refreshFailed: (detail) => new Error(detail ?? "Catalog refresh failed."),
                            itemAbsent: () => new Error("The published item is absent from the refreshed catalog."),
                            treeChanged: () => new Error("The published item changed before its local link could be installed."),
                            installFailed: (error) => new Error(`The remote was updated, but this folder could not be linked. Retry to reconcile: ${String(error)}`, { cause: error }),
                        }, {
                            refresh: (value) => onDemandCatalogRepository.refresh(request.kind, value.key, registered),
                            refreshed: (state) => state.catalogPresent,
                            refreshError: () => undefined,
                            itemPath: (state, id) => state.catalog.entries.find((entry) => entry.id === id)?.path,
                            branchTip: (value, branch) => branch === value.branch ? catalogRepository.preparePublishTip(value.key, registered)
                                : catalogRepository.prepareBoardBranch(value.key, registered, branch),
                            pathTree: (targetLocation, commit, itemPath) => builder.pathTree(targetLocation, commit, itemPath),
                            install: (targetLocation, options) => installCatalogIndex({ repo: targetLocation.repo, root: targetLocation.root.path,
                                index: targetLocation.index, pin: targetLocation.pin }, { commit: options.commit, tree: options.tree, refresh: true }),
                        });
                    const result: CatalogKindPublishResult = { kind: "done", ...linked, branch: link.branch };
                    try {
                        await catalogAdoptionStore.record({ kind: request.kind, sourceKey: request.sourceKey, id: request.id, root: target.root.path,
                            path: link.path, version: linked.version, ref: { kind: "branch", branch: link.branch }, commit: linked.commit, treeHash: linked.treeHash });
                    } catch (error) {
                        await catalogCheckoutService.dropIndex({ repo: target.repo, root: target.root.path, index: target.index, pin: target.pin,
                            sourceKey: request.sourceKey, itemId: request.id, itemPath: link.path, catalogKind: request.kind }).catch((_error: unknown): undefined => undefined);
                        throw error;
                    }
                    return result;
                },
                pullRequest: async (target, registered, branch, _commit, version) => {
                    await writeCatalogManifestIfUnchanged(manifestPath, manifestText, updatedManifest, kind.manifestFile, "publish");
                    return createCatalogPullRequest({ repositoryUrl: registered.url,
                        gitDirectory: target.repo, branch, base: registered.branch, title: `${request.id} ${version}` });
                },
                resultPullRequest: (branch, details) => ({ kind: "pull-request", branch, ...details }),
                sameIdAtOtherPath: (id, existingPath) => new Error(`Catalog id "${id}" is already published at "${existingPath}".`),
                occupiedPath: (itemPath) => new Error(`Catalog path "${itemPath}" is occupied with different content.`),
                obstructedPath: (itemPath, obstruction) => new Error(`Catalog path "${itemPath}" conflicts with "${obstruction}".`),
                linkFailure: (detail) => new Error(`The remote was updated, but this folder could not be linked. Retry to reconcile. ${detail}`),
                pullRequestFailure: (branch, detail) => new Error(`Pull request branch ${branch} was pushed, but pull request creation failed: ${detail}`),
            };
            return publishCatalog(location, source, publishInput, include, request.version, policy);
        });
    }

    async release(request: CatalogKindReleaseRequest): Promise<CatalogKindReleaseResult> {
        const publishRequest: CatalogKindPublishRequest = { ...request };
        const location = makeLocation(publishRequest, false);
        if (!isGitObjectId(request.commit) || !isGitObjectId(request.treeHash)
            || (request.branch !== undefined && !isValidCatalogBranch(request.branch))
            || (request.notes !== undefined && (typeof request.notes !== "string" || request.notes.length > 32_000 || request.notes.includes("\0")))) {
            throw new TypeError("Invalid catalog release request.");
        }
        const kind = descriptor(request.kind);
        const review = reviewFor(request.kind);
        const builder = treeBuilder(request.kind, review);
        return catalogOperationQueue.runRootAndSource(resolvedPathCompareKey(location.root.path), request.sourceKey, async () => {
            const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            const branch = request.branch ?? source.branch;
            const adoption = await catalogAdoptionStore.find(request.kind, request.sourceKey, request.id, location.root.path);
            if (!adoption || adoption.path !== request.path) throw new TypeError("Release requires a verified catalog mapped root.");
            await assertSafeCatalogRoot(location.root.path, request.id);
            const manifestPath = path.join(location.root.path, kind.manifestFile);
            const manifestInfo = await fs.lstat(manifestPath);
            if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new TypeError("The catalog manifest must be a regular file.");
            const originalManifest = await fs.readFile(manifestPath, "utf8");
            const validation = validateCatalogPublishManifest(request.kind, request.id, originalManifest);
            const updatedManifest = setCatalogPublishManifestVersion(request.kind, request.id, originalManifest, request.version);
            const versionOrder = validation.version ? compareCatalogReleaseVersion(validation.version, request.version) : "invalid";
            if (versionOrder === "invalid" || versionOrder === "lower") throw new TypeError("Release version must be strict SemVer and cannot be lower than the current version.");
            const include = await selectToolsetSafeFiles(request, location, review);
            const pin = await resolveCatalogIndexPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin },
                location.entryPath, { commit: request.commit, treeHash: request.treeHash });
            const state = { base: pin.commit, rebases: 0 };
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
                    const linked = await linkCatalogCheckout(target, { key: request.sourceKey, branch: registered.branch },
                        { branch: targetBranch, commit, tree, version, expectedPath: request.path }, {
                            refreshFailed: (detail) => new Error(detail ?? "Catalog refresh failed."),
                            itemAbsent: () => new Error("The catalog entry is missing after release."),
                            treeChanged: () => new Error("The catalog item changed before it could be linked."),
                            installFailed: (error) => new Error(`The remote was updated, but this folder could not be linked. Retry to reconcile. ${String(error)}`, { cause: error }),
                        }, {
                            refresh: (value) => onDemandCatalogRepository.refresh(request.kind, value.key, registered),
                            refreshed: (snapshot) => snapshot.catalogPresent,
                            refreshError: () => undefined,
                            itemPath: (snapshot, id) => snapshot.catalog.entries.find((entry) => entry.id === id)?.path,
                            branchTip: (_value, targetRef) => targetRef === registered.branch
                                ? catalogRepository.preparePublishTip(request.sourceKey, registered)
                                : catalogRepository.prepareBoardBranch(request.sourceKey, registered, targetRef),
                            pathTree: (targetLocation, tip, entryPath) => builder.pathTree(targetLocation, tip, entryPath),
                            install: (targetLocation, options) => installCatalogIndex({ repo: targetLocation.repo, root: targetLocation.root.path,
                                index: targetLocation.index, pin: targetLocation.pin }, { commit: options.commit, tree: options.tree, refresh: true }),
                        });
                    try {
                        await catalogAdoptionStore.record({ kind: request.kind, sourceKey: request.sourceKey, id: request.id, root: target.root.path,
                            path: request.path, version: linked.version, ref: { kind: "release", tag: kind.formatTag(request.id, version) }, commit: linked.commit, treeHash: linked.treeHash });
                    } catch (error) {
                        await catalogCheckoutService.dropIndex({ repo: target.repo, root: target.root.path, index: target.index, pin: target.pin,
                            sourceKey: request.sourceKey, itemId: request.id, itemPath: request.path, catalogKind: request.kind }).catch((_error: unknown): undefined => undefined);
                        throw error;
                    }
                    return linked;
                },
                done: (linked, targetBranch) => ({ kind: "done", ...linked, tag: targetBranch }),
                releaseDone: (linked, tag) => ({ kind: "done", ...linked, tag }),
                planFolderUpdate: (target, registered, targetBranch, folderPath, files, currentState, overrides) => planCatalogFolderUpdate(target, registered, targetBranch, folderPath, files, currentState, {
                    maxRebases: 2,
                    snapshotFolder: (folderLocation, selected, itemPath, base, changed) => builder.snapshotFolder(folderLocation, selected, itemPath, base, changed),
                    prepareTip: (folderLocation, catalogSource, branchName) => branchName === catalogSource.branch
                        ? catalogRepository.preparePublishTip(request.sourceKey, catalogSource)
                        : catalogRepository.prepareBoardBranch(request.sourceKey, catalogSource, branchName),
                    pathTree: (folderLocation, tip, itemPath) => builder.pathTree(folderLocation, tip, itemPath),
                    pathChanges: (folderLocation, from, to, itemPath) => builder.pathChanges(folderLocation, from, to, itemPath),
                    updateFolderToTip: (folderLocation, baseTree, tipTree, tip, remote, local) => updateCatalogFolderToTip(folderLocation, baseTree, tipTree, tip, remote, local, {
                        target: (targetLocation) => catalogGitTarget({ repo: targetLocation.repo, root: targetLocation.root.path, index: targetLocation.index }),
                        pin: (targetLocation) => targetLocation.pin,
                        refresh: refreshCatalogIndex,
                        run: (target, args, deadlineMs, noLazyFetch) => runCatalogGit(target, args, { deadlineMs, noLazyFetch }),
                        deadlineMs: GIT_PUSH_DEADLINE_MS,
                    }),
                    conflict: (remote, local) => ({ kind: "conflict", remote, local }),
                }, overrides),
                remoteTag: (target, tag) => readCatalogRemoteTag(target, tag),
                remoteBranchContains: (target, branchName, commit) => catalogRemoteBranchContains(target, branchName, commit),
                createTag: async (target, tag, commit, message) => { await runCatalogGit(catalogGitTarget({ repo: target.repo, root: target.root.path, index: target.index }), ["tag", "-a", "-f", tag, commit, "-m", message]); },
                formatTag: (id, version) => kind.formatTag(id, version),
                writeManifest: (target, original, updated, action) => writeCatalogManifestIfUnchanged(path.join(target.root.path, kind.manifestFile), original, updated, kind.manifestFile, action),
                pushMovedAgain: "The target branch moved again while pushing. Try again.",
                releaseMovedAgain: "The target branch moved again while releasing. Try again.",
                releaseTagConflict: () => codedError(CATALOG_RELEASE_TAG_CONFLICT),
                pushRequestMessage: (pushRequest) => pushRequest.message?.trim() || `Update ${pushRequest.id}`,
                releaseRequestMessage: (_releaseRequest, version) => `Release ${request.id} ${version}`,
                tagMessage: (_releaseRequest, version) => request.notes?.trim() || `${request.id} ${version}`,
            };
            return releaseCatalogFolder(location, { source, branch, path: request.path }, {
                id: request.id, pullRequest: request.pullRequest, version: request.version, notes: request.notes,
            }, include, state, { version: request.version, originalManifest, updatedManifest, manifestFile: kind.manifestFile }, policy);
        });
    }
}

export const catalogPublishKindService = new CatalogPublishKindService();
