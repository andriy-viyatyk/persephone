import fs from "node:fs/promises";
import path from "node:path";
import { isSafeBoardId } from "../../shared/board/board-data-id";
import { isValidCatalogBranch } from "../../shared/board/catalog-source";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import {
    BOARD_PUSH_REJECTED,
    boardPullRequestBranch, classifyBoardPushRejection, replaceBoardManifestVersion,
    validateBoardPublishIdentity, validateBoardReleaseVersion, type BoardPushRequest, type BoardPushResult,
    type BoardReleaseRequest, type BoardReleaseResult, type BoardPublishFile,
    type ListBoardPushFilesRequest,
} from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import { boardCatalogService } from "./catalog-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { catalogRepository, catalogRepositoryDirectory } from "./catalog-repository";
import { boardIndexLocation, resolveBoardIndexPin } from "./board-index-location";
import { CATALOG_PUSH_DEADLINE_MS, catalogGitErrorOutput, runCatalogGit } from "./catalog-git-runner";
import { boardPublishService, type PublishLocation } from "./board-publish";
import { createBoardPullRequest } from "./host-pull-request";
import { installBoardIndexAndPin } from "./board-index-omissions";

const OBJECT_ID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i;
/** How many times one Push or Release may bring remote board changes into the folder before reporting a conflict. */
const MAX_REBASES = 2;
const RELEASE_TAG = (id: string, version: string) => `${id}-v${version}`;

function nulValues(output: string): string[] {
    const result = output ? output.split("\0") : [];
    if (result.at(-1) === "") result.pop();
    return result;
}

function treeEntry(output: string): { mode: string; type: string; object: string; name: string } | undefined {
    const record = output.replace(/\0$/, "");
    if (!record) return undefined;
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Git returned a malformed tree entry.");
    const [mode, type, object] = record.slice(0, tab).split(" ");
    return { mode, type, object, name: record.slice(tab + 1) };
}

export class BoardReleaseService {
    async listBoardPushFiles(request: ListBoardPushFilesRequest): Promise<BoardPublishFile[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await this.requireSource(request.sourceKey);
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            const rows = await boardPublishService.listPublishFilesWhileLocked(request);
            // Tracked files always go into a push; the review offers only the untracked ones.
            if (!OBJECT_ID.test(request.treeHash)) throw new TypeError("Invalid recorded board tree.");
            const tracked = new Set(nulValues(await this.run(location, ["ls-tree", "-r", "-z", "--name-only", request.treeHash])));
            return rows.filter((row) => row.kind !== "file" || !tracked.has(row.path));
        });
    }

    async push(request: BoardPushRequest): Promise<BoardPushResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await this.requireSource(request.sourceKey);
            const branch = request.branch ?? source.branch;
            if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
            const board = await this.requireBoardPath(request.sourceKey, request.boardId);
            // The pin is the truth for what is checked out (EPIC-227 Decision 10); a stale recorded commit is only a fallback.
            let base = await this.baseCommit(location, request.commit, request.treeHash, board.path);
            let attempt = 0;
            let rebases = 0;
            while (true) {
                const snapshot = await this.snapshot(location, request.include, board.path, base);
                const tip = branch === source.branch
                    ? await catalogRepository.preparePublishTip(request.sourceKey, source)
                    : await catalogRepository.prepareBoardBranch(request.sourceKey, source, branch);
                const remoteTree = await this.pathTree(location, tip, board.path);
                if (remoteTree === snapshot.tree) {
                    const result = await this.link(location, source, branch, tip, remoteTree, snapshot.version);
                    return { kind: "done", ...result, branch };
                }
                const baseTree = await this.pathTree(location, base, board.path);
                if (remoteTree !== baseTree) {
                    const remote = await this.pathChanges(location, base, tip, board.path);
                    if (!baseTree || !remoteTree || rebases++ >= MAX_REBASES || !await this.updateFolderToTip(location, baseTree, remoteTree, tip, remote, snapshot.local)) {
                        return { kind: "conflict", remote, local: snapshot.local };
                    }
                    base = tip;
                    continue;
                }
                await boardPublishService.requireIdentity(location);
                const commit = await boardPublishService.buildCommit({ sourceKey: request.sourceKey, root: location.root.path,
                    tip, boardPath: board.path, folderTree: snapshot.tree, message: request.message?.trim() || `Update ${request.boardId}` });
                const prBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
                const destination = prBranch ?? branch;
                try {
                    await this.run(location, ["push", "origin", `${commit}:refs/heads/${destination}`], CATALOG_PUSH_DEADLINE_MS, false);
                    if (prBranch) {
                        const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                            branch: prBranch, base: branch, boardId: request.boardId, version: snapshot.version });
                        return { kind: "pull-request", branch: prBranch, ...pull };
                    }
                    const linked = await this.link(location, source, branch, commit, snapshot.tree, snapshot.version);
                    return { kind: "done", ...linked, branch };
                } catch (error) {
                    const classification = classifyBoardPushRejection(catalogGitErrorOutput(error));
                    if (classification === "refused") return { kind: "refused" };
                    if (classification !== "moved") throw error;
                    if (attempt++ > 0) throw codedError(BOARD_PUSH_REJECTED, "The target branch moved again while pushing. Try again.");
                }
            }
        });
    }

    async release(request: BoardReleaseRequest): Promise<BoardReleaseResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await this.requireSource(request.sourceKey);
            const branch = request.branch ?? source.branch;
            if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
            const board = await this.requireBoardPath(request.sourceKey, request.boardId);
            const manifestPath = path.join(location.root.path, "board-manifest.json");
            const originalText = await fs.readFile(manifestPath, "utf8");
            const manifest = parseBoardCheckoutManifest(originalText);
            const version = validateBoardReleaseVersion(manifest.version, request.version);
            const updatedText = replaceBoardManifestVersion(originalText, version);
            let base = await this.baseCommit(location, request.commit, request.treeHash, board.path);
            const tag = RELEASE_TAG(request.boardId, version);
            let attempt = 0;
            let rebases = 0;
            while (true) {
                const snapshot = await this.snapshot(location, request.include, board.path, base, new Map([["board-manifest.json", updatedText]]));
                const tip = branch === source.branch
                    ? await catalogRepository.preparePublishTip(request.sourceKey, source)
                    : await catalogRepository.prepareBoardBranch(request.sourceKey, source, branch);
                const remoteTree = await this.pathTree(location, tip, board.path);
                let commit: string;
                const tagOnly = remoteTree === snapshot.tree;
                if (tagOnly) commit = tip;
                else {
                    const baseTree = await this.pathTree(location, base, board.path);
                    if (remoteTree !== baseTree) {
                        const remote = await this.pathChanges(location, base, tip, board.path);
                        if (!baseTree || !remoteTree || rebases++ >= MAX_REBASES || !await this.updateFolderToTip(location, baseTree, remoteTree, tip, remote, snapshot.local)) {
                            return { kind: "conflict", remote, local: snapshot.local };
                        }
                        base = tip;
                        continue;
                    }
                    await boardPublishService.requireIdentity(location);
                    commit = await boardPublishService.buildCommit({ sourceKey: request.sourceKey, root: location.root.path,
                        tip, boardPath: board.path, folderTree: snapshot.tree, message: `Release ${request.boardId} ${version}` });
                }
                if (request.pullRequest) {
                    if (!tagOnly) {
                        const prBranch = boardPullRequestBranch(request.boardId, commit);
                        try {
                            await this.run(location, ["push", "origin", `${commit}:refs/heads/${prBranch}`], CATALOG_PUSH_DEADLINE_MS, false);
                        } catch (error) {
                            const classification = classifyBoardPushRejection(catalogGitErrorOutput(error));
                            if (classification === "refused") return { kind: "refused" };
                            if (classification === "moved" && attempt++ === 0) continue;
                            if (classification === "moved") throw codedError(BOARD_PUSH_REJECTED, "The target branch moved again while pushing. Try again.");
                            throw error;
                        }
                        const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                            branch: prBranch, base: branch, boardId: request.boardId, version });
                        await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "pull-request branch");
                        return { kind: "pull-request", branch: prBranch, ...pull };
                    }
                }
                await boardPublishService.requireIdentity(location);
                const tagMessage = request.notes?.trim() || `${request.boardId} ${version}`;
                const existingTag = await this.remoteTag(location, tag);
                if (existingTag && existingTag !== commit) throw new Error(`Release tag "${tag}" already points to a different commit.`);
                await this.run(location, ["tag", "-a", "-f", tag, commit, "-m", tagMessage]);
                try {
                    if (tagOnly) await this.run(location, ["push", "origin", `refs/tags/${tag}`], CATALOG_PUSH_DEADLINE_MS, false);
                    else await this.run(location, ["push", "--atomic", "origin", `${commit}:refs/heads/${branch}`, `refs/tags/${tag}`], CATALOG_PUSH_DEADLINE_MS, false);
                } catch (error) {
                    const after = await this.remoteTag(location, tag).catch((_error: unknown): undefined => undefined);
                    const branchContainsCommit = tagOnly || await this.remoteBranchContains(location, branch, commit);
                    if (after !== commit || !branchContainsCommit) {
                        const classification = classifyBoardPushRejection(catalogGitErrorOutput(error));
                        if (classification === "refused") return { kind: "refused" };
                        if (classification === "moved" && attempt++ === 0) continue;
                        if (classification === "moved") throw codedError(BOARD_PUSH_REJECTED, "The target branch moved again while releasing. Try again.");
                        throw error;
                    }
                }
                await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "remote release");
                const link = await this.link(location, source, branch, commit, snapshot.tree, version);
                return { kind: "done", ...link, tag };
            }
        });
    }

    private async location(request: ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest): Promise<PublishLocation> {
        if (!request || !/^[a-f0-9]{16}$/.test(request.sourceKey) || !isSafeBoardId(request.boardId)
            || !OBJECT_ID.test(request.commit) || !OBJECT_ID.test(request.treeHash)) throw new TypeError("Invalid board push request.");
        const include = "include" in request ? request.include : undefined;
        if (include !== undefined && (!Array.isArray(include) || include.length > 10_000
            || include.some((entry) => typeof entry !== "string" || !entry || entry.length > 4096 || entry.includes("\0")))) {
            throw new TypeError("Invalid selected files.");
        }
        if ("pullRequest" in request && request.pullRequest !== undefined && typeof request.pullRequest !== "boolean") throw new TypeError("Invalid pull-request option.");
        if ("branch" in request && request.branch !== undefined && !isValidCatalogBranch(request.branch)) throw new TypeError("Invalid target branch.");
        if ("message" in request && request.message !== undefined && (typeof request.message !== "string" || request.message.length > 10_000 || request.message.includes("\0"))) throw new TypeError("Invalid commit message.");
        if ("notes" in request && request.notes !== undefined && (typeof request.notes !== "string" || request.notes.length > 32_000 || request.notes.includes("\0"))) throw new TypeError("Invalid release notes.");
        const root = validateBoardPublishIdentity(request.root, request.boardId);
        const repo = catalogRepositoryDirectory(request.sourceKey);
        const { index, pin } = boardIndexLocation(repo, root);
        const stat = await fs.lstat(root.path);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TypeError("The board root must be a real folder.");
        return { repo, root, index, pin, sourceKey: request.sourceKey, boardId: request.boardId };
    }

    private async requireSource(key: string) {
        await boardCatalogService.assertSourceAvailable(key);
        const source = (await boardCatalogService.listSources()).find((candidate) => candidate.key === key);
        if (!source) throw new Error("The catalog source is not registered.");
        return source;
    }

    private async requireBoardPath(key: string, id: string): Promise<{ path: string }> {
        const state = await boardCatalogService.getLastResult(key);
        const board = state.result?.boards.find((candidate) => candidate.id === id);
        if (!board || state.lastError) throw new Error("The board is not present in the last successful catalog result.");
        return { path: board.path };
    }

    private async snapshot(location: PublishLocation, include: string[], boardPath: string, base: string, overrides = new Map<string, string>()): Promise<{ tree: string; local: string[]; version: string }> {
        const reviewed = await boardPublishService.listPublishFilesWhileLocked({ sourceKey: location.sourceKey, root: location.root.path, boardId: location.boardId });
        const selected = await boardPublishService.expandSelection(location.root.path, reviewed, include);
        const baseTree = await this.pathTree(location, base, boardPath);
        if (!baseTree) throw new Error("The installed board path is missing from its pinned commit.");
        const trackedEntries = nulValues(await this.run(location, ["ls-tree", "-r", "-z", baseTree])).map(treeEntry)
            .filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.type === "blob");
        const skipWorktree = new Set(nulValues(await this.run(location, ["ls-files", "-t", "-z"]))
            .filter((record) => record.startsWith("S ")).map((record) => record.slice(2)));
        const files = new Set<string>();
        const deleted: string[] = [];
        const preserved = new Map<string, { mode: string; object: string }>();
        for (const entry of trackedEntries) {
            const relative = entry.name;
            if (relative.split(/[\\/]/).includes(".git")) continue;
            try {
                const stat = await fs.lstat(path.resolve(location.root.path, relative));
                if (!stat.isFile() || stat.isSymbolicLink()) throw new TypeError(`Tracked path "${relative}" is not a regular file.`);
                files.add(relative);
            } catch (error) {
                if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                    if (skipWorktree.has(relative)) preserved.set(relative, { mode: entry.mode, object: entry.object });
                    else deleted.push(relative);
                }
                else throw error;
            }
        }
        for (const relative of selected) files.add(relative);
        for (const key of overrides.keys()) files.add(key);
        const present = [...files].filter((file) => !deleted.includes(file));
        const built = await boardPublishService.buildFolderTree(location, present, overrides, preserved);
        try {
            const baseTree = await this.pathTree(location, base, boardPath).catch((_error: unknown): undefined => undefined);
            const local = baseTree ? await this.treeChanges(location, baseTree, built.tree) : [...present, ...deleted];
            const manifestText = overrides.get("board-manifest.json") ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            const version = parseBoardCheckoutManifest(manifestText).version;
            return { tree: built.tree, local: [...new Set([...local, ...deleted])].sort(), version };
        } finally { await fs.rm(built.index, { force: true }).catch((_error: unknown): undefined => undefined); }
    }

    private async baseCommit(location: PublishLocation, fallback: string, treeHash: string, boardPath: string): Promise<string> {
        return (await resolveBoardIndexPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin },
            boardPath, { commit: fallback, treeHash })).commit;
    }

    private async pathTree(location: PublishLocation, commit: string, boardPath: string): Promise<string | undefined> {
        const entry = treeEntry(await this.run(location, ["ls-tree", "-d", "-z", commit, "--", boardPath]));
        return entry?.type === "tree" && entry.name === boardPath ? entry.object : undefined;
    }

    private async treeChanges(location: PublishLocation, from: string, to: string, prefix?: string): Promise<string[]> {
        if (!from || !to) return [];
        const args = ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to];
        if (prefix) args.push("--", prefix);
        return nulValues(await this.run(location, args)).map((file) => prefix && file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file).sort();
    }

    private async pathChanges(location: PublishLocation, from: string, to: string, prefix: string): Promise<string[]> {
        const paths = nulValues(await this.run(location, ["diff-tree", "--no-commit-id", "-r", "--name-only", "-z", from, to, "--", prefix]));
        const relative = paths.map((file) => file === prefix ? "." : file.startsWith(`${prefix}/`) ? file.slice(prefix.length + 1) : file).sort();
        return relative.length ? relative : ["."];
    }

    /**
     * Rebase step: bring the remote's changes to this board into the folder when none of them touches a file changed
     * here (the persephone-boards workflow rewrites `versions-manifest.json` after every release). A two-tree
     * `read-tree -u -m` keeps local edits to other files and refuses, writing nothing, on any overlap; then the pin
     * moves to the tip, which becomes the new base.
     */
    private async updateFolderToTip(location: PublishLocation, baseTree: string, tipTree: string, tip: string, remote: string[], local: string[]): Promise<boolean> {
        const localFiles = new Set(local);
        if (remote.some((file) => file === "." || localFiles.has(file))) return false;
        try { await this.run(location, ["update-index", "-q", "--refresh"]); }
        catch (error) { if (!/needs update|needs merge/i.test(errMessage(error))) throw error; }
        try { await this.run(location, ["read-tree", "-u", "-m", baseTree, tipTree], CATALOG_PUSH_DEADLINE_MS, false); }
        catch { return false; }
        await this.run(location, ["update-ref", location.pin, tip]);
        return true;
    }

    private async remoteTag(location: PublishLocation, tag: string): Promise<string | undefined> {
        const output = await this.run(location, ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`], CATALOG_PUSH_DEADLINE_MS, false);
        const rows = output.trim().split(/\r?\n/).filter(Boolean);
        const peeled = rows.find((row) => row.endsWith(`refs/tags/${tag}^{}`));
        const object = peeled ?? rows.find((row) => row.endsWith(`refs/tags/${tag}`));
        return object?.split(/\s+/)[0];
    }

    private async remoteBranchContains(location: PublishLocation, branch: string, commit: string): Promise<boolean> {
        const output = await this.run(location, ["ls-remote", "origin", `refs/heads/${branch}`], CATALOG_PUSH_DEADLINE_MS, false);
        const remote = output.trim().split(/\s+/)[0];
        if (!OBJECT_ID.test(remote ?? "")) return false;
        return this.run(location, ["merge-base", "--is-ancestor", commit, remote]).then(() => true, () => false);
    }

    private async link(location: PublishLocation, source: { key: string; url: string; branch: string }, branch: string, commit: string, tree: string, version: string): Promise<{ commit: string; treeHash: string; version: string }> {
        const state = await boardCatalogService.refreshWhileSourceLocked(source.key, source);
        if (!state.result || state.lastError) throw new Error(`The remote operation succeeded, but catalog refresh failed: ${state.lastError?.message ?? "no result"}. Retry to reconcile.`);
        const board = state.result.boards.find((candidate) => candidate.id === location.boardId);
        if (!board) throw new Error("The remote operation succeeded, but the board is absent from the refreshed source catalog.");
        if (branch === source.branch) {
            if (await this.pathTree(location, state.result.branchCommit, board.path) !== tree) throw new Error("The remote board changed after push; local linking needs reconciliation.");
        } else {
            const tip = await catalogRepository.prepareBoardBranch(source.key, source, branch);
            if (await this.pathTree(location, tip, board.path) !== tree) throw new Error("The target branch changed after push; local linking needs reconciliation.");
            commit = tip;
        }
        try {
            const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            await installBoardIndexAndPin({ repo: location.repo, root: location.root.path, index: location.index, pin: location.pin }, commit, tree, manifestText);
        } catch (error) {
            throw new Error(`The remote operation succeeded, but index/pin linking failed: ${errMessage(error)}. Retry to reconcile.`, { cause: error });
        }
        return { commit, treeHash: tree, version };
    }

    private async writeManifestIfUnchanged(filePath: string, original: string, updated: string, action: string): Promise<void> {
        const current = await fs.readFile(filePath, "utf8");
        if (current !== original) throw new Error(`The ${action} succeeded, but board-manifest.json changed concurrently; reconcile the local manifest manually.`);
        await fs.writeFile(filePath, updated, "utf8");
    }

    private run(location: PublishLocation, args: string[], deadlineMs?: number, noLazyFetch = true): Promise<string> {
        return runCatalogGit({ repo: location.repo, root: location.root.path, index: location.index }, args,
            { noLazyFetch, ...(deadlineMs === undefined ? {} : { deadlineMs }) });
    }
}

export const boardReleaseService = new BoardReleaseService();
