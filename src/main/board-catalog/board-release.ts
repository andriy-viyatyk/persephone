import fs from "node:fs/promises";
import path from "node:path";
import { isValidCatalogBranch } from "../../shared/catalog/catalog-source";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import { assertCatalogPushRequestFields, CATALOG_RELEASE_TAG_CONFLICT } from "../../shared/catalog/catalog-publish";
import { codedError } from "../../shared/coded-error";
import {
    boardPullRequestBranch, replaceBoardManifestVersion, validateBoardReleaseVersion,
    type BoardPushRequest, type BoardPushResult,
    type BoardReleaseRequest, type BoardReleaseResult, type BoardPublishFile,
    type ListBoardPushFilesRequest,
} from "../../shared/board/board-publish";
import { errMessage } from "../../shared/utils";
import {
    listCatalogPushFiles, planCatalogFolderUpdate, pushCatalogFolderUpdate, releaseCatalogFolder, resolveCatalogBaseCommit,
    runCatalogGit, updateCatalogFolderToTip, writeCatalogManifestIfUnchanged,
    type CatalogReleaseFlowPolicy,
} from "../catalog/catalog-release";
import { GIT_PUSH_DEADLINE_MS } from "../git/git-runner";
import { formatCatalogReleaseTag } from "../../shared/board/catalog-release";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { boardCatalogResults } from "./board-catalog-results";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { boardCatalogRepository } from "./board-catalog-repository";
import { boardIndexTarget, catalogGitTarget, refreshIndex, resolveBoardIndexPin } from "./board-index-store";
import { boardPublishFileReview } from "./board-publish-review";
import { catalogBoardLocation, type CatalogBoardLocation } from "./board-location";
import { boardTreeBuilder, type FolderSnapshot } from "./board-tree-builder";
import { boardRemoteUpdate, type LinkErrors } from "./board-remote-update";
import type { RegisteredCatalogSource } from "../catalog/catalog-source-registry";
import { createCatalogPullRequest } from "../catalog/host-pull-request";

const PUSH_MOVED_AGAIN = "The target branch moved again while pushing. Try again.";
const RELEASE_MOVED_AGAIN = "The target branch moved again while releasing. Try again.";
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(`The remote operation succeeded, but catalog refresh failed: ${detail ?? "no result"}. Retry to reconcile.`),
    boardAbsent: () => new Error("The remote operation succeeded, but the board is absent from the refreshed source catalog."),
    treeChanged: (onDefaultBranch) => new Error(onDefaultBranch ? "The remote board changed after push; local linking needs reconciliation." : "The target branch changed after push; local linking needs reconciliation."),
    installFailed: (error) => new Error(`The remote operation succeeded, but index/pin linking failed: ${errMessage(error)}. Retry to reconcile.`, { cause: error }),
};

type PushFamilyRequest = ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest;
/** A flow result before the board's catalog path is added to it. */
type Unplaced<T> = T extends { kind: "done" } ? Omit<T, "path"> : T;
const done = (linked: { commit: string; treeHash: string; version: string }, branch: string) => ({ kind: "done" as const, ...linked, branch });

export class BoardReleaseService {
    async listBoardPushFiles(request: ListBoardPushFilesRequest): Promise<BoardPublishFile[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await boardCatalogRepository.preparePublishTip(request.sourceKey, source);
            // Tracked files always go into a push; the review offers only the untracked ones.
            return listCatalogPushFiles(location, request.treeHash, boardPublishFileReview,
                (target, treeHash) => boardTreeBuilder.trackedPaths(target, treeHash));
        });
    }

    async push(request: BoardPushRequest): Promise<BoardPushResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { source, branch, boardPath } = await this.target(request);
            // The pin is the truth for what is checked out (EPIC-227 Decision 10); a stale recorded commit is only a fallback.
            const state = { base: await resolveCatalogBaseCommit(boardIndexTarget(location), boardPath,
                { commit: request.commit, treeHash: request.treeHash }, resolveBoardIndexPin), rebases: 0 };
            const result = await pushCatalogFolderUpdate(location, { source, branch, path: boardPath }, {
                id: request.boardId, pullRequest: request.pullRequest, message: request.message,
            }, request.include, state, this.flowPolicy()) as Unplaced<BoardPushResult>;
            return result.kind === "done" ? { ...result, path: boardPath } : result;
        });
    }

    async release(request: BoardReleaseRequest): Promise<BoardReleaseResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { source, branch, boardPath } = await this.target(request);
            const manifestPath = path.join(location.root.path, "board-manifest.json");
            const originalText = await fs.readFile(manifestPath, "utf8");
            const manifest = parseBoardCheckoutManifest(originalText);
            const version = validateBoardReleaseVersion(manifest.version, request.version);
            const updatedText = replaceBoardManifestVersion(originalText, version);
            const state = { base: await resolveCatalogBaseCommit(boardIndexTarget(location), boardPath,
                { commit: request.commit, treeHash: request.treeHash }, resolveBoardIndexPin), rebases: 0 };
            const result = await releaseCatalogFolder(location, { source, branch, path: boardPath }, {
                id: request.boardId, pullRequest: request.pullRequest, version, notes: request.notes,
            }, request.include, state, { version, originalManifest: originalText, updatedManifest: updatedText, manifestFile: "board-manifest.json" }, this.flowPolicy()) as Unplaced<BoardReleaseResult>;
            return result.kind === "done" ? { ...result, path: boardPath } : result;
        });
    }

    private async location(request: PushFamilyRequest): Promise<CatalogBoardLocation> {
        const location = catalogBoardLocation(request, { requireCommit: true, validateFields: (fields) => assertCatalogPushRequestFields(fields, isValidCatalogBranch) });
        const stat = await fs.lstat(location.root.path);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TypeError("The board root must be a real folder.");
        return location;
    }

    private async target(request: { sourceKey: string; boardId: string; branch?: string }): Promise<{ source: RegisteredCatalogSource; branch: string; boardPath: string }> {
        const source = await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
        const branch = request.branch ?? source.branch;
        if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
        return { source, branch, boardPath: (await this.requireBoardPath(request.sourceKey, request.boardId)).path };
    }

    private async requireBoardPath(key: string, id: string): Promise<{ path: string }> {
        const state = await boardCatalogResults.getLastResult(key);
        const board = state.result?.boards.find((candidate) => candidate.id === id);
        if (!board || state.lastError) throw new Error("The board is not present in the last successful catalog result.");
        return { path: board.path };
    }

    private flowPolicy(): CatalogReleaseFlowPolicy<CatalogBoardLocation, RegisteredCatalogSource, FolderSnapshot, Unplaced<BoardPushResult | BoardReleaseResult>> {
        return {
            requireIdentity: (location) => boardTreeBuilder.requireIdentity(location),
            buildCommit: (location, request) => boardTreeBuilder.buildCommit(location, {
                tip: request.tip, boardPath: request.path, folderTree: request.tree, message: request.message,
            }),
            pullRequestBranch: boardPullRequestBranch,
            push: (location, refspecs, options) => boardRemoteUpdate.push(location, refspecs, options),
            createPullRequest: (location, source, branch, base, version) => createCatalogPullRequest({
                repositoryUrl: source.url, gitDirectory: location.repo, branch, base, title: `${location.boardId} ${version}`,
            }),
            pullRequestResult: (branch, details) => ({ kind: "pull-request", branch, ...details }),
            link: (location, source, branch, commit, tree, version) => boardRemoteUpdate.link(location, source, { branch, commit, tree, version }, LINK_ERRORS),
            done,
            releaseDone: (linked, tag) => ({ kind: "done", ...linked, tag }),
            planFolderUpdate: (location, source, branch, pathValue, include, state, overrides) => planCatalogFolderUpdate(location, source, branch, pathValue, include, state, {
                maxRebases: 2,
                snapshotFolder: (target, files, folder, base, updated) => boardTreeBuilder.snapshotFolder(target, files, folder, base, updated),
                prepareTip: (target, catalogSource, targetBranch) => targetBranch === catalogSource.branch
                    ? boardCatalogRepository.preparePublishTip(target.sourceKey, catalogSource)
                    : boardCatalogRepository.prepareBranchTip(target.sourceKey, catalogSource, targetBranch),
                pathTree: (target, commit, folder) => boardTreeBuilder.pathTree(target, commit, folder),
                pathChanges: (target, from, to, folder) => boardTreeBuilder.pathChanges(target, from, to, folder),
                updateFolderToTip: (target, baseTree, tipTree, tip, remote, local) => updateCatalogFolderToTip(target, baseTree, tipTree, tip, remote, local, {
                    target: catalogGitTarget,
                    pin: () => location.pin,
                    refresh: refreshIndex,
                    run: (gitTarget, args, deadlineMs, noLazyFetch) => runCatalogGit(gitTarget, args, { deadlineMs, noLazyFetch }),
                    deadlineMs: GIT_PUSH_DEADLINE_MS,
                }),
                conflict: (remote, local) => ({ kind: "conflict", remote, local }),
            }, overrides),
            remoteTag: (location, tag) => boardRemoteUpdate.remoteTag(location, tag),
            snapshotTree: async (location, folder, files, base, updated) => (await boardTreeBuilder.snapshotFolder(location, files, folder, base, updated)).tree,
            taggedTree: async (location, tag, commit, folder) => { await boardRemoteUpdate.fetchTag(location, tag); return boardTreeBuilder.pathTree(location, commit, folder); },
            remoteBranchContains: (location, branch, commit) => boardRemoteUpdate.remoteBranchContains(location, branch, commit),
            createTag: async (location, tag, commit, message) => { await runCatalogGit(catalogGitTarget(location), ["tag", "-a", "-f", tag, commit, "-m", message]); },
            formatTag: formatCatalogReleaseTag,
            writeManifest: (location, original, updated, action) => writeCatalogManifestIfUnchanged(path.join(location.root.path, "board-manifest.json"), original, updated, "board-manifest.json", action),
            pushMovedAgain: PUSH_MOVED_AGAIN,
            releaseMovedAgain: RELEASE_MOVED_AGAIN,
            releaseTagConflict: () => codedError(CATALOG_RELEASE_TAG_CONFLICT),
            pushRequestMessage: (request) => request.message?.trim() || `Update ${request.id}`,
            releaseRequestMessage: (request, version) => `Release ${request.id} ${version}`,
            tagMessage: (request, version) => request.notes?.trim() || `${request.id} ${version}`,
        };
    }

}

export const boardReleaseService = new BoardReleaseService();
