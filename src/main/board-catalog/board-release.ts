import fs from "node:fs/promises";
import path from "node:path";
import { isValidCatalogBranch } from "../../shared/catalog/catalog-source";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import { assertCatalogPushRequestFields, CATALOG_RELEASE_TAG_CONFLICT, type CatalogReleaseReview } from "../../shared/catalog/catalog-publish";
import { codedError } from "../../shared/coded-error";
import { CATALOG_ITEM_MOVED } from "../../shared/catalog/catalog-install";
import {
    boardPullRequestBranch, replaceBoardManifestVersion, validateBoardReleaseVersion,
    type BoardPushRequest, type BoardPushResult,
    type BoardReleaseRequest, type BoardReleaseResult, type BoardPublishFile,
    type ListBoardPushFilesRequest,
} from "../../shared/board/board-publish";
import { parseCatalog } from "../../shared/board/catalog-format";
import {
    planCatalogFolderUpdate, pushCatalogFolderUpdate, releaseCatalogFolder, resolveCatalogBaseCommit,
    runCatalogGit, updateCatalogFolderToTip, writeCatalogManifestIfUnchanged,
    type CatalogReleaseFlowPolicy,
} from "../catalog/catalog-release";
import { resolveCatalogCheckout } from "../catalog/catalog-index-store";
import { recordedPath } from "./board-checkout";
import { requireListedEntry } from "../catalog/catalog-push-rules";
import { formatCatalogReleaseTag } from "../../shared/board/catalog-release";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { boardCatalogRepository } from "./board-catalog-repository";
import { boardIndexTarget, catalogGitTarget, refreshIndex, resolveBoardIndexPin } from "./board-index-store";
import { catalogBoardLocation, type CatalogBoardLocation } from "./board-location";
import { boardTreeBuilder, type FolderSnapshot } from "./board-tree-builder";
import { boardRemoteUpdate, type LinkErrors } from "./board-remote-update";
import type { RegisteredCatalogSource } from "../catalog/catalog-source-registry";
import { createCatalogPullRequest } from "../catalog/host-pull-request";

const PUSH_MOVED_AGAIN = "The target branch moved again while pushing. Try again.";
const RELEASE_MOVED_AGAIN = "The target branch moved again while releasing. Try again.";
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(`The catalog could not be refreshed: ${detail ?? "no result"}.`),
    boardAbsent: () => new Error("The catalog does not list the item at its path."),
    treeChanged: () => new Error("The item changed on the branch after the push."),
};

type PushFamilyRequest = ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest;
/** A flow result before the board's catalog path is added to it. */
type Unplaced<T> = T extends { kind: "done" } ? Omit<T, "path"> : T;
const done = (linked: { commit: string; treeHash: string; version: string }, branch: string) => ({ kind: "done" as const, ...linked, branch });

export class BoardReleaseService {
    async listBoardPushFiles(request: ListBoardPushFilesRequest): Promise<BoardPublishFile[]> {
        return (await this.reviewBoardPush(request)).files;
    }

    async reviewBoardPush(request: ListBoardPushFilesRequest): Promise<CatalogReleaseReview> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { boardPath } = await this.target(request, location);
            const base = await resolveCatalogBaseCommit(boardIndexTarget(location), boardPath,
                { commit: request.commit, treeHash: request.treeHash }, resolveBoardIndexPin);
            return boardTreeBuilder.reviewFolder(location, boardPath, base);
        });
    }

    async push(request: BoardPushRequest): Promise<BoardPushResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { source, branch, boardPath } = await this.target(request, location);
            // The pin is the truth for what is checked out (EPIC-227 Decision 10); a stale recorded commit is only a fallback.
            const state = { base: await resolveCatalogBaseCommit(boardIndexTarget(location), boardPath,
                { commit: request.commit, treeHash: request.treeHash }, resolveBoardIndexPin), rebases: 0, reviewed: request.reviewed };
            const result = await pushCatalogFolderUpdate(location, { source, branch, path: boardPath }, {
                id: request.boardId, pullRequest: request.pullRequest, message: request.message,
            }, request.include, state, this.flowPolicy()) as Unplaced<BoardPushResult>;
            return result.kind === "done" ? { ...result, path: boardPath } : result;
        });
    }

    async release(request: BoardReleaseRequest): Promise<BoardReleaseResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { source, branch, boardPath } = await this.target(request, location);
            const manifestPath = path.join(location.root.path, "board-manifest.json");
            const originalText = await fs.readFile(manifestPath, "utf8");
            const manifest = parseBoardCheckoutManifest(originalText);
            const version = validateBoardReleaseVersion(manifest.version, request.version);
            const updatedText = replaceBoardManifestVersion(originalText, version);
            const state = { base: await resolveCatalogBaseCommit(boardIndexTarget(location), boardPath,
                { commit: request.commit, treeHash: request.treeHash }, resolveBoardIndexPin), rebases: 0, reviewed: request.reviewed };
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

    private async target(request: PushFamilyRequest & { branch?: string }, location: CatalogBoardLocation): Promise<{ source: RegisteredCatalogSource; branch: string; boardPath: string }> {
        const source = await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
        const branch = request.branch ?? source.branch;
        if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
        const boardPath = await this.listedBoardPath(source, location);
        await this.assertNotMoved(request, location, boardPath);
        return { source, branch, boardPath };
    }

    /** The files of a moved board still come from the old folder. Refused before anything is pushed. */
    private async assertNotMoved(request: PushFamilyRequest, location: CatalogBoardLocation, listed: string): Promise<void> {
        const { commit, treeHash } = request as ListBoardPushFilesRequest;
        // An older record has no path: the catalog of the checked-out commit tells it.
        const recorded = recordedPath(request) ?? await this.catalogPathAt(location, commit) ?? listed;
        const checkout = await resolveCatalogCheckout(boardIndexTarget(location), location.boardId, { commit, treeHash, path: recorded });
        if (checkout.path !== listed) throw codedError(CATALOG_ITEM_MOVED, listed);
    }

    private async catalogPathAt(location: CatalogBoardLocation, commit: string): Promise<string | undefined> {
        const text = await boardTreeBuilder.readCatalogAtTip(location, commit);
        return text === undefined ? undefined : parseCatalog(text).boards.find((entry) => entry.id === location.boardId)?.path;
    }

    /** Where the catalog at the fetched default branch keeps the board. No stored result, so a failed refresh blocks nothing. */
    private async listedBoardPath(source: RegisteredCatalogSource, location: CatalogBoardLocation): Promise<string> {
        const tip = await boardCatalogRepository.preparePublishTip(location.sourceKey, source);
        const text = await boardTreeBuilder.readCatalogAtTip(location, tip);
        return requireListedEntry(text === undefined ? undefined : parseCatalog(text).boards.find((entry) => entry.id === location.boardId)).path;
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
            link: (location, source, branch, commit, tree, version, checkBranchTip) => boardRemoteUpdate.link(location, source,
                { branch, commit, tree, version, checkBranchTip }, LINK_ERRORS),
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
                    target: (value) => ({ ...boardIndexTarget(value), sourceKey: value.sourceKey, itemId: value.boardId, itemPath: pathValue }),
                    refresh: refreshIndex,
                }),
                conflict: (remote, local) => ({ kind: "conflict", remote, local }),
            }, overrides),
            remoteTag: (location, tag) => boardRemoteUpdate.remoteTag(location, tag),
            snapshotTree: async (location, folder, files, base, updated) => (await boardTreeBuilder.snapshotFolder(location, files, folder, base, updated)).tree,
            taggedTree: async (location, tag, commit, folder) => { await boardRemoteUpdate.fetchTag(location, tag); return boardTreeBuilder.pathTree(location, commit, folder); },
            remoteBranchContains: (location, branch, commit) => boardRemoteUpdate.remoteBranchContains(location, branch, commit),
            createTag: async (location, tag, commit, message) => { await runCatalogGit(catalogGitTarget(location), ["tag", "-a", "-f", tag, commit, "-m", message]); },
            formatTag: formatCatalogReleaseTag,
            writeManifest: (location, original, updated) => writeCatalogManifestIfUnchanged(path.join(location.root.path, "board-manifest.json"), original, updated, "board-manifest.json"),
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
