import fs from "node:fs/promises";
import path from "node:path";
import { BoardRoot } from "../../shared/board/board-root";
import { boardDataIdFromRoot, isSafeBoardId } from "../../shared/board/board-data-id";
import { parseCatalog, validateCatalogBoardPath } from "../../shared/board/catalog-format";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import {
    BOARD_GIT_IDENTITY_MISSING, BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT,
    BOARD_PUSH_REJECTED, classifyBoardPushRejection, insertBoardCatalogEntry,
    proposeBoardCatalogPath, validateBoardPublishIdentity, validateGitIdentity, boardPullRequestBranch,
    type BoardPublishFile, type ListBoardPublishFilesRequest, type PublishGitBoardRequest,
    type PublishGitBoardResult, type SetGitIdentityRequest,
} from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import { catalogGit } from "../git-binary";
import { boardCatalogService } from "./catalog-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { catalogRepository, catalogRepositoryDirectory } from "./catalog-repository";
import { boardIndexLocation } from "./board-index-location";
import { CATALOG_PUSH_DEADLINE_MS, catalogGitErrorOutput, runCatalogGit } from "./catalog-git-runner";
import { installBoardIndexAndPin } from "./board-index-omissions";
import { boardPublishFileReview } from "./board-publish-review";
import { createBoardPullRequest } from "./host-pull-request";

const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

export interface PublishLocation { repo: string; root: BoardRoot; index: string; pin: string; sourceKey: string; boardId: string; }

export interface BoardCommitBuildRequest {
    sourceKey: string;
    root: string;
    tip: string;
    boardPath: string;
    folderTree: string;
    catalogText?: string;
    message: string;
}

function nulValues(output: string): string[] {
    const values = output ? output.split("\0") : [];
    if (values.at(-1) === "") values.pop();
    return values;
}

function treeEntry(output: string): { mode: string; type: string; object: string; name: string } | undefined {
    if (!output) return undefined;
    const value = output.replace(/\0$/, "");
    const tab = value.indexOf("\t");
    if (tab < 0) throw new Error("Git returned a malformed tree entry.");
    const [mode, type, object] = value.slice(0, tab).split(" ");
    return { mode, type, object, name: value.slice(tab + 1) };
}

export class BoardPublishService {
    async listPublishFiles(request: ListBoardPublishFilesRequest): Promise<BoardPublishFile[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocalBoard(location);
            const source = (await boardCatalogService.listSources()).find(({ key }) => key === request.sourceKey);
            if (!source) throw new Error("The selected catalog source is unavailable.");
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            return boardPublishFileReview.list(location);
        });
    }

    async setGitIdentity(request: SetGitIdentityRequest): Promise<void> {
        const identity = validateGitIdentity(request?.name, request?.email);
        const git = await catalogGit(process.cwd(), { noLazyFetch: true });
        await git.raw(["config", "--global", "user.name", identity.name]);
        await git.raw(["config", "--global", "user.email", identity.email]);
    }

    async publish(request: PublishGitBoardRequest): Promise<PublishGitBoardResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            await boardCatalogService.assertSourceAvailable(request.sourceKey);
            await this.assertLocalBoard(location);
            const source = (await boardCatalogService.listSources()).find(({ key }) => key === request.sourceKey);
            if (!source) throw new Error("The selected catalog source is unavailable.");
            const pathInCatalog = this.validatePublishRequest(request, location);
            // A source that was never refreshed has no clone yet; the review below runs git in it.
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            const reviewed = await this.listPublishFilesWhileLocked(request);
            const selectedFiles = await this.expandSelection(location.root.path, reviewed, request.include);
            if (!selectedFiles.includes("board-manifest.json")) throw new TypeError("The publish selection must include board-manifest.json.");
            const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            if (Buffer.byteLength(manifestText) > MAX_MANIFEST_BYTES) throw new Error("board-manifest.json exceeds the 4 MiB size limit.");
            // Boards scaffolded by createBoard have no version yet; say what to add instead of the parser's message.
            if (!/"version"\s*:/.test(manifestText)) throw new Error("board-manifest.json has no \"version\". Add one, for example \"version\": \"0.1.0\", then publish again.");
            const manifest = parseBoardCheckoutManifest(manifestText);
            const folderTree = await this.buildFolderTree(location, selectedFiles);
            let pushed = false;
            try {
                let attempt = 0;
                while (true) {
                    const tip = await catalogRepository.preparePublishTip(request.sourceKey, source);
                    const existingCatalogText = await this.readCatalogAtTip(location, tip);
                    const existingCatalog = existingCatalogText === undefined ? undefined : parseCatalog(existingCatalogText);
                    const sameId = existingCatalog?.boards.find((entry) => entry.id === request.boardId);
                    if (sameId && sameId.path !== pathInCatalog) throw codedError(BOARD_ID_TAKEN, `Board id "${request.boardId}" is already published at "${sameId.path}".`);
                    const currentTree = await this.pathTree(location, tip, pathInCatalog);
                    if (sameId && currentTree === folderTree.tree) {
                        return this.refreshAndLink(location, source, tip, folderTree.tree, manifest.version, true);
                    }
                    if (sameId || currentTree) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" is already occupied with different content.`);
                    const obstruction = await this.pathObstruction(location, tip, pathInCatalog);
                    if (obstruction) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" conflicts with existing path "${obstruction}".`);
                    const catalogText = insertBoardCatalogEntry(existingCatalogText, request.boardId, pathInCatalog);
                    await this.requireIdentity(location);
                    const commit = await this.buildCommit({ sourceKey: request.sourceKey, root: location.root.path,
                        tip, boardPath: pathInCatalog, folderTree: folderTree.tree, catalogText,
                        message: `Publish ${request.boardId} ${manifest.version}` });
                    const pullRequestBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
                    try {
                        await this.run(location, ["push", "origin", `${commit}:refs/heads/${pullRequestBranch ?? source.branch}`], false, undefined, CATALOG_PUSH_DEADLINE_MS);
                        pushed = true;
                        if (pullRequestBranch) {
                            const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                                branch: pullRequestBranch, base: source.branch, boardId: request.boardId, version: manifest.version });
                            return { kind: "pull-request", branch: pullRequestBranch, ...pull };
                        }
                        return await this.refreshAndLink(location, source, commit, folderTree.tree, manifest.version, false);
                    } catch (error) {
                        if (pushed) {
                            const message = pullRequestBranch
                                ? `The publish commit was pushed to pull-request branch ${pullRequestBranch}, but pull-request creation failed: ${errMessage(error)}.`
                                : `The board was pushed, but its catalog link could not be completed: ${errMessage(error)} Retry with the same content to link it.`;
                            throw new Error(message, { cause: error });
                        }
                        const rejection = classifyBoardPushRejection(catalogGitErrorOutput(error));
                        if (rejection === "refused") return { kind: "refused" };
                        if (rejection !== "moved") throw error;
                        if (attempt++ > 0) throw codedError(BOARD_PUSH_REJECTED, "The catalog branch moved again. Refresh and try publishing once more.");
                    }
                }
            } catch (error) {
                if (pushed) throw new Error(`The board was pushed, but its catalog link could not be completed: ${errMessage(error)} Retry with the same content to link it.`, { cause: error });
                throw error;
            } finally {
                await fs.rm(folderTree.index, { force: true }).catch((): undefined => undefined);
            }
        });
    }

    async location(request: ListBoardPublishFilesRequest): Promise<PublishLocation> {
        if (!request || !/^[a-f0-9]{16}$/.test(request.sourceKey) || !isSafeBoardId(request.boardId)) throw new TypeError("Invalid board publish request.");
        const root = validateBoardPublishIdentity(request.root, request.boardId);
        const repo = catalogRepositoryDirectory(request.sourceKey);
        const { index, pin } = boardIndexLocation(repo, root);
        return { repo, root, index, pin, sourceKey: request.sourceKey, boardId: request.boardId };
    }

    private async assertLocalBoard(location: PublishLocation): Promise<void> {
        const info = await fs.lstat(location.root.path);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new TypeError("Publish requires a local board folder.");
        const manifest = await fs.stat(path.join(location.root.path, "board-manifest.json"));
        if (!manifest.isFile()) throw new TypeError("Publish requires board-manifest.json.");
    }

    private validatePublishRequest(request: PublishGitBoardRequest, location: PublishLocation): string {
        if (boardDataIdFromRoot(location.root) !== request.boardId) throw new TypeError("Board id does not match the board folder.");
        const proposed = proposeBoardCatalogPath(request.boardId);
        if (request.path !== proposed) throw new TypeError(`Publish path must be "${proposed}".`);
        if (!Array.isArray(request.include) || request.include.some((entry) => typeof entry !== "string")) throw new TypeError("Publish selection is invalid.");
        if (request.pullRequest !== undefined && typeof request.pullRequest !== "boolean") throw new TypeError("Invalid pull-request option.");
        return proposed;
    }

    async listPublishFilesWhileLocked(locationRequest: ListBoardPublishFilesRequest): Promise<BoardPublishFile[]> {
        const location = await this.location(locationRequest);
        return boardPublishFileReview.list(location);
    }

    async expandSelection(root: string, review: BoardPublishFile[], requested: string[]): Promise<string[]> {
        return boardPublishFileReview.expandSelection(root, review, requested);
    }

    async buildFolderTree(location: PublishLocation, files: string[], overrides: ReadonlyMap<string, string> = new Map(), preserved: ReadonlyMap<string, { mode: string; object: string }> = new Map()): Promise<{ tree: string; index: string }> {
        const index = `${location.index}.${process.pid}.${Date.now()}.publish`;
        const temporary = { ...location, index };
        await fs.mkdir(path.dirname(index), { recursive: true });
        const records: string[] = [];
        try {
            await this.run(temporary, ["read-tree", "--empty"]);
            const checked: { relative: string; fullPath: string; mode: string }[] = [];
            for (const relative of files) {
                if (relative.split(/[\\/]/).includes(".git")) throw new TypeError("The .git directory cannot be published.");
                const fullPath = path.resolve(location.root.path, relative);
                const rel = path.relative(location.root.path, fullPath);
                if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new TypeError(`Unsafe publish path "${relative}".`);
                let parent = location.root.path;
                const segments = relative.split(/[\\/]/);
                for (const segment of segments.slice(0, -1)) {
                    parent = path.join(parent, segment);
                    const parentInfo = await fs.lstat(parent);
                    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new TypeError(`Path "${relative}" traverses an unsafe directory.`);
                }
                const stat = await fs.lstat(fullPath);
                if (!stat.isFile() || stat.isSymbolicLink()) throw new TypeError(`Selected path "${relative}" is no longer a regular file.`);
                // hash-object --stdin-paths has no -z: paths are newline-separated.
                if (/[\r\n]/.test(fullPath)) throw new TypeError(`Unsupported publish path "${relative}".`);
                checked.push({ relative, fullPath, mode: stat.mode & 0o111 ? "100755" : "100644" });
            }
            // One process hashes every file; --no-filters keeps the bytes as they are on disk (as --stdin did).
            const diskFiles = checked.filter(({ relative }) => !overrides.has(relative));
            const oids = diskFiles.length
                ? (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin-paths"], false, `${diskFiles.map(({ fullPath }) => fullPath).join("\n")}\n`)).trim().split(/\r?\n/)
                : [];
            const overrideOids = new Map<string, string>();
            for (const [relative, content] of overrides) {
                overrideOids.set(relative, (await this.run(temporary, ["hash-object", "-w", "--no-filters", "--stdin"], false, content)).trim());
            }
            const fileOids = new Map<string, string>();
            let oidIndex = 0;
            for (const { relative } of checked) fileOids.set(relative, overrideOids.get(relative) ?? oids[oidIndex++]);
            if (fileOids.size !== checked.length || [...fileOids.values()].some((oid) => !oid || !OBJECT_ID.test(oid))) throw new Error("Git did not hash every selected file.");
            checked.forEach(({ relative, mode }) => records.push(`${mode} ${fileOids.get(relative)}\t${relative}\0`));
            for (const [relative, entry] of preserved) {
                if (files.includes(relative)) continue;
                if (!OBJECT_ID.test(entry.object) || !/^(?:100644|100755)$/.test(entry.mode)) throw new TypeError(`Invalid preserved index entry for "${relative}".`);
                records.push(`${entry.mode} ${entry.object}\t${relative}\0`);
            }
            if (records.length) await this.run(temporary, ["update-index", "-z", "--add", "--index-info"], false, Buffer.from(records.join("")));
            // Preserved entries (files a zip install left out) may have no local blob in the blob-less clone.
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            if (!OBJECT_ID.test(tree)) throw new Error("Git did not return a valid board tree.");
            return { tree, index };
        } catch (error) {
            await fs.rm(index, { force: true }).catch((): undefined => undefined);
            throw error;
        }
    }

    /** Build a tree-replacement commit; callers hold the source and board-root operation locks. */
    async buildCommit(request: BoardCommitBuildRequest): Promise<string> {
        if (!OBJECT_ID.test(request.tip) || !OBJECT_ID.test(request.folderTree)) throw new TypeError("Commit tree and parent must be full Git object ids.");
        const boardId = boardDataIdFromRoot(BoardRoot.from(request.root));
        if (!boardId || !isSafeBoardId(boardId)) throw new TypeError("Invalid local board id.");
        validateCatalogBoardPath(boardId, request.boardPath);
        const location = await this.location({ sourceKey: request.sourceKey, root: request.root, boardId });
        return this.buildCommitAtLocation(location, request.tip, request.boardPath, request.folderTree, request.catalogText, request.message);
    }

    private async buildCommitAtLocation(location: PublishLocation, tip: string, catalogPath: string, folderTree: string, catalogText: string | undefined, message: string): Promise<string> {
        const index = `${location.index}.${process.pid}.${Date.now()}.commit`;
        const temporary = { ...location, index };
        try {
            await fs.mkdir(path.dirname(index), { recursive: true });
            await this.run(temporary, ["read-tree", tip]);
            const current = nulValues(await this.run(temporary, ["ls-files", "-z", "--", catalogPath]));
            if (current.length) await this.run(temporary, ["update-index", "--force-remove", "-z", "--stdin"], false, Buffer.from(`${current.join("\0")}\0`));
            // Not `read-tree --prefix`: it reads every blob already in the index, which a blob-less clone does not hold.
            const folderEntries = nulValues(await this.run(temporary, ["ls-tree", "-r", "-z", folderTree])).map((record) => {
                const entry = treeEntry(record);
                if (!entry || entry.type !== "blob" || !OBJECT_ID.test(entry.object)) throw new Error("The board folder tree has an unsupported entry.");
                return `${entry.mode} ${entry.object}\t${catalogPath}/${entry.name}\0`;
            });
            if (folderEntries.length) await this.run(temporary, ["update-index", "-z", "--add", "--index-info"], true, Buffer.from(folderEntries.join("")));
            if (catalogText !== undefined) {
                const catalogOid = (await this.run(temporary, ["hash-object", "-w", "--stdin"], false, catalogText)).trim();
                await this.run(temporary, ["update-index", "--add", "--cacheinfo", `100644,${catalogOid},catalog.json`]);
            }
            // The tip's other blobs are not in the blob-less clone; the remote has them, so skip git's existence check.
            const tree = (await this.run(temporary, ["write-tree", "--missing-ok"])).trim();
            const commit =(await this.run(temporary, ["commit-tree", tree, "-p", tip, "-m", message])).trim();
            if (!OBJECT_ID.test(commit)) throw new Error("Git did not return a valid commit.");
            return commit;
        } finally { await fs.rm(index, { force: true }).catch((): undefined => undefined); }
    }

    private async readCatalogAtTip(location: PublishLocation, tip: string): Promise<string | undefined> {
        const entry = treeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", "catalog.json"]));
        if (!entry) return undefined;
        if (entry.name !== "catalog.json" || entry.type !== "blob") throw codedError(BOARD_PUBLISH_CONFLICT, "The branch has an incompatible catalog.json entry.");
        await catalogRepository.fetchObjectBlobs(location.sourceKey, [entry.object]);
        const check = (await this.run(location, ["cat-file", "-s", entry.object])).trim();
        if (!/^\d+$/.test(check) || Number(check) > 1024 * 1024) throw new Error("catalog.json exceeds the 1 MiB size limit.");
        return this.run(location, ["cat-file", "blob", entry.object]);
    }

    private async pathTree(location: PublishLocation, tip: string, catalogPath: string): Promise<string | undefined> {
        const output = await this.run(location, ["ls-tree", "-d", "-z", tip, "--", catalogPath]);
        const entry = treeEntry(output);
        return entry?.type === "tree" ? entry.object : undefined;
    }

    /** A parent folder that is not a tree, or anything at the path itself, blocks publishing there. */
    private async pathObstruction(location: PublishLocation, tip: string, catalogPath: string): Promise<string | undefined> {
        const segments = catalogPath.split("/");
        for (let length = 1; length <= segments.length; length++) {
            const prefix = segments.slice(0, length).join("/");
            const entry = treeEntry(await this.run(location, ["ls-tree", "-z", tip, "--", prefix]));
            if (!entry || entry.name !== prefix) continue;
            if (length === segments.length || entry.type !== "tree") return prefix;
        }
        return undefined;
    }

    async requireIdentity(location: PublishLocation): Promise<void> {
        const output = await this.run(location, ["config", "--get", "user.name"]).catch(() => "");
        const email = await this.run(location, ["config", "--get", "user.email"]).catch(() => "");
        if (!output.trim() || !email.trim()) throw codedError(BOARD_GIT_IDENTITY_MISSING, "Git user.name and user.email must be configured before publishing.");
    }

    async refreshAndLink(location: PublishLocation, source: { key: string; url: string; branch: string }, commit: string, tree: string, version: string, identicalLink: boolean): Promise<PublishGitBoardResult> {
        try {
            const state = await boardCatalogService.refreshWhileSourceLocked(source.key, source);
            if (!state.result || state.lastError) throw new Error(state.lastError?.message ?? "Catalog refresh did not produce a successful result.");
            const board = state.result.boards.find((entry) => entry.id === location.boardId);
            if (!board || board.path !== proposeBoardCatalogPath(location.boardId)) throw codedError(BOARD_PUBLISH_CONFLICT, "The refreshed catalog does not contain this board at its published path.");
            const refreshedTree = await this.pathTree(location, state.result.branchCommit, board.path);
            if (refreshedTree !== tree) throw codedError(BOARD_PUBLISH_CONFLICT, "The published board changed again before its local link could be installed.");
            const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            await installBoardIndexAndPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin }, commit, tree, manifestText);
            return { kind: "done", commit, treeHash: tree, version, branch: source.branch };
        } catch (error) {
            const prefix = identicalLink ? "The identical published content could not be linked" : "The pushed board could not be linked";
            throw new Error(`${prefix}: ${errMessage(error)} Retry with the same content to recover.`, { cause: error });
        }
    }

    run(location: PublishLocation, args: string[], noLazyFetch = true, input?: string | Buffer, deadlineMs?: number): Promise<string> {
        return runCatalogGit({ repo: location.repo, root: location.root.path, index: location.index }, args, { noLazyFetch, ...(input === undefined ? {} : { input }), ...(deadlineMs === undefined ? {} : { deadlineMs }) });
    }
}

export const boardPublishService = new BoardPublishService();
