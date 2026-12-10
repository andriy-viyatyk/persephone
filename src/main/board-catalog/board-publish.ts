import fs from "node:fs/promises";
import path from "node:path";
import { boardDataIdFromRoot } from "../../shared/board/board-data-id";
import { parseCatalog } from "../../shared/board/catalog-format";
import { MAX_BOARD_MANIFEST_BYTES, parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import {
    BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT, insertBoardCatalogEntry,
    proposeBoardCatalogPath, validateGitIdentity, boardPullRequestBranch,
    type BoardPublishFile, type ListBoardPublishFilesRequest, type PublishGitBoardRequest,
    type PublishGitBoardResult, type SetGitIdentityRequest,
} from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import { retryOnceWhenMoved } from "../git/git-push";
import { runGitInDirectory } from "../git/git-runner";
import { boardCatalogService } from "./catalog-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { catalogRepository } from "./catalog-repository";
import { boardPublishFileReview } from "./board-publish-review";
import { catalogBoardLocation, type CatalogBoardLocation } from "./board-location";
import { boardTreeBuilder } from "./board-tree-builder";
import { boardRemoteUpdate, type LinkErrors } from "./board-remote-update";
import type { RegisteredCatalogSource } from "./source-registry";
import { createBoardPullRequest } from "./host-pull-request";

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
        const location = catalogBoardLocation(request, { requireCommit: false });
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocalBoard(location);
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            return boardPublishFileReview.list(location);
        });
    }

    async setGitIdentity(request: SetGitIdentityRequest): Promise<void> {
        const identity = validateGitIdentity(request?.name, request?.email);
        await runGitInDirectory(process.cwd(), ["config", "--global", "user.name", identity.name], { noLazyFetch: true });
        await runGitInDirectory(process.cwd(), ["config", "--global", "user.email", identity.email], { noLazyFetch: true });
    }

    async publish(request: PublishGitBoardRequest): Promise<PublishGitBoardResult> {
        const location = catalogBoardLocation(request, { requireCommit: false });
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            await this.assertLocalBoard(location);
            const pathInCatalog = this.validatePublishRequest(request, location);
            // A source that was never refreshed has no clone yet; the review below runs git in it.
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            const files = await this.selectedFiles(location, request.include);
            const manifest = await this.readManifest(location);
            const folderTree = await boardTreeBuilder.buildFolderTree(location, files);
            let pushed = false;
            try {
                return await retryOnceWhenMoved<PublishGitBoardResult>(async () => {
                    const tip = await catalogRepository.preparePublishTip(request.sourceKey, source);
                    const existingCatalogText = await boardTreeBuilder.readCatalogAtTip(location, tip);
                    const existingCatalog = existingCatalogText === undefined ? undefined : parseCatalog(existingCatalogText);
                    const sameId = existingCatalog?.boards.find((entry) => entry.id === request.boardId);
                    if (sameId && sameId.path !== pathInCatalog) throw codedError(BOARD_ID_TAKEN, `Board id "${request.boardId}" is already published at "${sameId.path}".`);
                    const currentTree = await boardTreeBuilder.pathTree(location, tip, pathInCatalog);
                    if (sameId && currentTree === folderTree) return this.link(location, source, tip, folderTree, manifest.version, true);
                    if (sameId || currentTree) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" is already occupied with different content.`);
                    const obstruction = await boardTreeBuilder.pathObstruction(location, tip, pathInCatalog);
                    if (obstruction) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" conflicts with existing path "${obstruction}".`);
                    const catalogText = insertBoardCatalogEntry(existingCatalogText, request.boardId, pathInCatalog);
                    await boardTreeBuilder.requireIdentity(location);
                    const commit = await boardTreeBuilder.buildCommit(location, { tip, boardPath: pathInCatalog, folderTree, catalogText,
                        message: `Publish ${request.boardId} ${manifest.version}` });
                    const pullRequestBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
                    const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${pullRequestBranch ?? source.branch}`], { movedAgain: MOVED_AGAIN });
                    if (stopped) return stopped;
                    pushed = true;
                    try {
                        if (!pullRequestBranch) return await this.link(location, source, commit, folderTree, manifest.version, false);
                        const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                            branch: pullRequestBranch, base: source.branch, boardId: request.boardId, version: manifest.version });
                        return { kind: "pull-request", branch: pullRequestBranch, ...pull };
                    } catch (error) {
                        throw new Error(pullRequestBranch
                            ? `The publish commit was pushed to pull-request branch ${pullRequestBranch}, but pull-request creation failed: ${errMessage(error)}.`
                            : notLinked(errMessage(error)), { cause: error });
                    }
                });
            } catch (error) {
                if (pushed) throw new Error(notLinked(errMessage(error)), { cause: error });
                throw error;
            }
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

    private async selectedFiles(location: CatalogBoardLocation, include: string[]): Promise<string[]> {
        const reviewed = await boardPublishFileReview.list(location);
        const selected = await boardPublishFileReview.expandSelection(location.root.path, reviewed, include);
        if (!selected.includes("board-manifest.json")) throw new TypeError("The publish selection must include board-manifest.json.");
        return selected;
    }

    private async readManifest(location: CatalogBoardLocation): Promise<{ version: string }> {
        const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
        if (Buffer.byteLength(manifestText) > MAX_BOARD_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");
        // Boards scaffolded by createBoard have no version yet; say what to add instead of the parser's message.
        if (!/"version"\s*:/.test(manifestText)) throw new Error("board-manifest.json has no \"version\". Add one, for example \"version\": \"0.1.0\", then publish again.");
        return parseBoardCheckoutManifest(manifestText);
    }

    private async link(location: CatalogBoardLocation, source: RegisteredCatalogSource, commit: string, tree: string, version: string, identicalLink: boolean): Promise<PublishGitBoardResult> {
        try {
            const linked = await boardRemoteUpdate.link(location, source, { branch: source.branch, commit, tree, version, expectedPath: proposeBoardCatalogPath(location.boardId) }, LINK_ERRORS);
            return { kind: "done", ...linked, branch: source.branch };
        } catch (error) {
            const prefix = identicalLink ? "The identical published content could not be linked" : "The pushed board could not be linked";
            throw new Error(`${prefix}: ${errMessage(error)} Retry with the same content to recover.`, { cause: error });
        }
    }
}

export const boardPublishService = new BoardPublishService();
