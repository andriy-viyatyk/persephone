import fs from "node:fs/promises";
import path from "node:path";
import { boardDataIdFromRoot } from "../../shared/board/board-data-id";
import { parseCatalog } from "../../shared/board/catalog-format";
import { MAX_BOARD_MANIFEST_BYTES, parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import {
    BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT, insertBoardCatalogEntry,
    proposeBoardCatalogPath, boardPullRequestBranch,
    type BoardPublishFile, type ListBoardPublishFilesRequest, type PublishGitBoardRequest,
    type PublishGitBoardResult, type SetGitIdentityRequest,
} from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { runGitInDirectory } from "../git/git-runner";
import { catalogSourceService } from "../catalog/catalog-source-service";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { boardCatalogRepository } from "./board-catalog-repository";
import { boardPublishFileReview } from "./board-publish-review";
import { catalogBoardLocation, type CatalogBoardLocation } from "./board-location";
import { boardTreeBuilder } from "./board-tree-builder";
import { boardRemoteUpdate, type LinkErrors } from "./board-remote-update";
import type { RegisteredCatalogSource } from "../catalog/catalog-source-registry";
import { createCatalogPullRequest } from "../catalog/host-pull-request";
import { linkCatalogPublish, listCatalogPublishFiles, publishCatalog, selectCatalogPublishFiles, setCatalogGitIdentity } from "../catalog/catalog-publish";

const MOVED_AGAIN = "The catalog branch moved again. Refresh and try publishing once more.";
/** Shown when the push landed but the catalog link did not. publish() applies it twice (inner and outer catch), so the final message repeats the sentence; this is today's text and is kept. */
const notLinked = (detail: string): string => `The board was pushed, but its catalog link could not be completed: ${detail} Retry with the same content to link it.`;
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(detail ?? "Catalog refresh did not produce a successful result."),
    boardAbsent: () => codedError(BOARD_PUBLISH_CONFLICT, "The refreshed catalog does not contain this board at its published path."),
    treeChanged: () => codedError(BOARD_PUBLISH_CONFLICT, "The published board changed again before its local link could be installed."),
};

export class BoardPublishService {
    async listPublishFiles(request: ListBoardPublishFilesRequest): Promise<BoardPublishFile[]> {
        return listCatalogPublishFiles(request, {
            location: (value) => catalogBoardLocation(value, { requireCommit: false }),
            rootKey: (location) => location.root.key,
            sourceKey: (value) => value.sourceKey,
            runRootAndSource: (rootKey, sourceKey, operation) => catalogOperationQueue.runRootAndSource(rootKey, sourceKey, operation),
            requireSource: (sourceKey) => catalogSourceService.requireSource(sourceKey, { enabled: false }),
            assertLocalFolder: (location) => this.assertLocalBoard(location),
            prepareTip: (sourceKey, source) => boardCatalogRepository.preparePublishTip(sourceKey, source),
            review: boardPublishFileReview,
        });
    }

    async setGitIdentity(request: SetGitIdentityRequest): Promise<void> {
        await setCatalogGitIdentity(request?.name, request?.email, async (identity) => {
            await runGitInDirectory(process.cwd(), ["config", "--global", "user.name", identity.name], { noLazyFetch: true });
            await runGitInDirectory(process.cwd(), ["config", "--global", "user.email", identity.email], { noLazyFetch: true });
        });
    }

    async publish(request: PublishGitBoardRequest): Promise<PublishGitBoardResult> {
        const location = catalogBoardLocation(request, { requireCommit: false });
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await catalogSourceService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocalBoard(location);
            const pathInCatalog = this.validatePublishRequest(request, location);
            // A source that was never refreshed has no clone yet; the review below runs git in it.
            await boardCatalogRepository.preparePublishTip(request.sourceKey, source);
            const files = await selectCatalogPublishFiles(location, request.include, "board-manifest.json", boardPublishFileReview);
            const manifest = await this.readManifest(location);
            return publishCatalog(location, source, {
                sourceKey: request.sourceKey, id: request.boardId, path: pathInCatalog, include: request.include, pullRequest: request.pullRequest,
            }, files, manifest.version, {
                prepareTip: (sourceKey, registered) => boardCatalogRepository.preparePublishTip(sourceKey, registered),
                readCatalog: (targetLocation, tip) => boardTreeBuilder.readCatalogAtTip(targetLocation as CatalogBoardLocation, tip),
                entryAt: (text, id) => (text === undefined ? undefined : parseCatalog(text).boards.find((entry) => entry.id === id)),
                pathTree: (targetLocation, tip, folder) => boardTreeBuilder.pathTree(targetLocation as CatalogBoardLocation, tip, folder),
                pathObstruction: (targetLocation, tip, folder) => boardTreeBuilder.pathObstruction(targetLocation as CatalogBoardLocation, tip, folder),
                insertEntry: insertBoardCatalogEntry,
                requireIdentity: (targetLocation) => boardTreeBuilder.requireIdentity(targetLocation as CatalogBoardLocation),
                buildFolderTree: (targetLocation, selected) => boardTreeBuilder.buildFolderTree(targetLocation as CatalogBoardLocation, selected),
                buildCommit: (targetLocation, commit) => boardTreeBuilder.buildCommit(targetLocation as CatalogBoardLocation, {
                    tip: commit.tip, boardPath: commit.path, folderTree: commit.tree, catalogText: commit.catalogText, message: commit.message,
                }),
                sourceBranch: (registered) => registered.branch,
                publishBranch: (_targetLocation, registered, commit) => request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : registered.branch,
                push: (targetLocation, refspec) => boardRemoteUpdate.push(targetLocation as CatalogBoardLocation, [refspec], { movedAgain: MOVED_AGAIN }),
                link: (targetLocation, registered, target, identical) => this.link(targetLocation as CatalogBoardLocation, registered,
                    target.commit, target.tree, target.version, identical),
                pullRequest: (targetLocation, registered, branch, _commit, version) => createCatalogPullRequest({
                    repositoryUrl: registered.url, gitDirectory: (targetLocation as CatalogBoardLocation).repo,
                    branch, base: registered.branch, title: `${request.boardId} ${version}`,
                }),
                resultPullRequest: (branch, details) => ({ kind: "pull-request", branch, ...details }),
                sameIdAtOtherPath: (id, existingPath) => codedError(BOARD_ID_TAKEN, `Board id "${id}" is already published at "${existingPath}".`),
                occupiedPath: (folder) => codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${folder}" is already occupied with different content.`),
                obstructedPath: (folder, obstruction) => codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${folder}" conflicts with existing path "${obstruction}".`),
                linkFailure: (detail) => new Error(notLinked(detail)),
                pullRequestFailure: (branch, detail) => new Error(`The publish commit was pushed to pull-request branch ${branch}, but pull-request creation failed: ${detail}.`),
            });
        });
    }

    private async assertLocalBoard(location: CatalogBoardLocation): Promise<void> {
        const info = await fs.lstat(location.root.path);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new TypeError("Publish requires a local board folder.");
        const manifest = await fs.stat(path.join(location.root.path, "board-manifest.json"));
        if (!manifest.isFile()) throw new TypeError("Publish requires board-manifest.json.");
    }

    private validatePublishRequest(request: PublishGitBoardRequest, location: CatalogBoardLocation): string {
        if (boardDataIdFromRoot(location.root) !== request.boardId) throw new TypeError("Board id does not match the board folder.");
        const proposed = proposeBoardCatalogPath(request.boardId);
        if (request.path !== proposed) throw new TypeError(`Publish path must be "${proposed}".`);
        if (!Array.isArray(request.include) || request.include.some((entry) => typeof entry !== "string")) throw new TypeError("Publish selection is invalid.");
        if (request.pullRequest !== undefined && typeof request.pullRequest !== "boolean") throw new TypeError("Invalid pull-request option.");
        return proposed;
    }

    private async readManifest(location: CatalogBoardLocation): Promise<{ version: string }> {
        const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
        if (Buffer.byteLength(manifestText) > MAX_BOARD_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");
        // Boards scaffolded by createBoard have no version yet; say what to add instead of the parser's message.
        if (!/"version"\s*:/.test(manifestText)) throw new Error("board-manifest.json has no \"version\". Add one, for example \"version\": \"0.1.0\", then publish again.");
        return parseBoardCheckoutManifest(manifestText);
    }

    private async link(location: CatalogBoardLocation, source: RegisteredCatalogSource, commit: string, tree: string, version: string, identicalLink: boolean): Promise<PublishGitBoardResult> {
        return linkCatalogPublish(identicalLink, async () => {
            const linked = await boardRemoteUpdate.link(location, source, { branch: source.branch, commit, tree, version, expectedPath: proposeBoardCatalogPath(location.boardId) }, LINK_ERRORS);
            return { kind: "done", ...linked, branch: source.branch, path: proposeBoardCatalogPath(location.boardId) };
        }, (identical, detail, cause) => {
            const prefix = identical ? "The identical published content could not be linked" : "The pushed board could not be linked";
            return new Error(`${prefix}: ${detail} Retry with the same content to recover.`, { cause });
        });
    }
}

export const boardPublishService = new BoardPublishService();
