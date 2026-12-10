import fs from "node:fs/promises";
import path from "node:path";
import { isValidCatalogBranch } from "../../shared/board/catalog-source";
import { parseBoardCheckoutManifest } from "../../shared/board/board-checkout";
import {
    boardPullRequestBranch, replaceBoardManifestVersion, validateBoardReleaseVersion,
    type BoardPushConflict, type BoardPushRequest, type BoardPushResult,
    type BoardReleaseRequest, type BoardReleaseResult, type BoardPublishFile,
    type ListBoardPushFilesRequest,
} from "../../shared/board/board-publish";
import { errMessage } from "../../shared/utils";
import { retryOnceWhenMoved } from "../git/git-push";
import { GIT_PUSH_DEADLINE_MS, runGit } from "../git/git-runner";
import { formatCatalogReleaseTag } from "../../shared/board/catalog-release";
import { boardCatalogService } from "./catalog-service";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { catalogRepository } from "./catalog-repository";
import { boardIndexTarget, catalogGitTarget, refreshIndex, resolveBoardIndexPin } from "./board-index-store";
import { boardPublishFileReview } from "./board-publish-review";
import { catalogBoardLocation, type CatalogBoardLocation } from "./board-location";
import { boardTreeBuilder, type FolderSnapshot } from "./board-tree-builder";
import { boardRemoteUpdate, type LinkErrors } from "./board-remote-update";
import type { RegisteredCatalogSource } from "./source-registry";
import { createBoardPullRequest } from "./host-pull-request";

/** How many times one Push or Release may bring remote board changes into the folder before reporting a conflict. */
const MAX_REBASES = 2;
const PUSH_MOVED_AGAIN = "The target branch moved again while pushing. Try again.";
const RELEASE_MOVED_AGAIN = "The target branch moved again while releasing. Try again.";
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(`The remote operation succeeded, but catalog refresh failed: ${detail ?? "no result"}. Retry to reconcile.`),
    boardAbsent: () => new Error("The remote operation succeeded, but the board is absent from the refreshed source catalog."),
    treeChanged: (onDefaultBranch) => new Error(onDefaultBranch ? "The remote board changed after push; local linking needs reconciliation." : "The target branch changed after push; local linking needs reconciliation."),
    installFailed: (error) => new Error(`The remote operation succeeded, but index/pin linking failed: ${errMessage(error)}. Retry to reconcile.`, { cause: error }),
};

type PushFamilyRequest = ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest;
type FolderPlan = { kind: "conflict"; result: BoardPushConflict } | { kind: "same" | "ahead"; snapshot: FolderSnapshot; tip: string };

function assertPushRequestFields(request: PushFamilyRequest): void {
    const include = "include" in request ? request.include : undefined;
    if (include !== undefined && (!Array.isArray(include) || include.length > 10_000
        || include.some((entry) => typeof entry !== "string" || !entry || entry.length > 4096 || entry.includes("\0")))) {
        throw new TypeError("Invalid selected files.");
    }
    if ("pullRequest" in request && request.pullRequest !== undefined && typeof request.pullRequest !== "boolean") throw new TypeError("Invalid pull-request option.");
    if ("branch" in request && request.branch !== undefined && !isValidCatalogBranch(request.branch)) throw new TypeError("Invalid target branch.");
    if ("message" in request && request.message !== undefined && (typeof request.message !== "string" || request.message.length > 10_000 || request.message.includes("\0"))) throw new TypeError("Invalid commit message.");
    if ("notes" in request && request.notes !== undefined && (typeof request.notes !== "string" || request.notes.length > 32_000 || request.notes.includes("\0"))) throw new TypeError("Invalid release notes.");
}

const done = (linked: { commit: string; treeHash: string; version: string }, branch: string) => ({ kind: "done" as const, ...linked, branch });

export class BoardReleaseService {
    async listBoardPushFiles(request: ListBoardPushFilesRequest): Promise<BoardPublishFile[]> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
            await catalogRepository.preparePublishTip(request.sourceKey, source);
            const rows = await boardPublishFileReview.list(location);
            // Tracked files always go into a push; the review offers only the untracked ones.
            const tracked = new Set(await boardTreeBuilder.trackedPaths(location, request.treeHash));
            return rows.filter((row) => row.kind !== "file" || !tracked.has(row.path));
        });
    }

    async push(request: BoardPushRequest): Promise<BoardPushResult> {
        const location = await this.location(request);
        return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
            const { source, branch, boardPath } = await this.target(request);
            // The pin is the truth for what is checked out (EPIC-227 Decision 10); a stale recorded commit is only a fallback.
            const state = { base: await this.baseCommit(location, request.commit, request.treeHash, boardPath), rebases: 0 };
            return retryOnceWhenMoved<BoardPushResult>(async () => {
                const plan = await this.planFolderUpdate(location, source, branch, boardPath, request.include, state);
                if (plan.kind === "conflict") return plan.result;
                const { snapshot, tip } = plan;
                if (plan.kind === "same") return done(await boardRemoteUpdate.link(location, source, { branch, commit: tip, tree: snapshot.tree, version: snapshot.version }, LINK_ERRORS), branch);
                await boardTreeBuilder.requireIdentity(location);
                const commit = await boardTreeBuilder.buildCommit(location, { tip, boardPath, folderTree: snapshot.tree, message: request.message?.trim() || `Update ${request.boardId}` });
                const prBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
                const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${prBranch ?? branch}`], { movedAgain: PUSH_MOVED_AGAIN });
                if (stopped) return stopped;
                if (prBranch) {
                    const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                        branch: prBranch, base: branch, boardId: request.boardId, version: snapshot.version });
                    return { kind: "pull-request", branch: prBranch, ...pull };
                }
                return done(await boardRemoteUpdate.link(location, source, { branch, commit, tree: snapshot.tree, version: snapshot.version }, LINK_ERRORS), branch);
            });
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
            const state = { base: await this.baseCommit(location, request.commit, request.treeHash, boardPath), rebases: 0 };
            const tag = formatCatalogReleaseTag(request.boardId, version);
            return retryOnceWhenMoved<BoardReleaseResult>(async () => {
                const plan = await this.planFolderUpdate(location, source, branch, boardPath, request.include, state, new Map([["board-manifest.json", updatedText]]));
                if (plan.kind === "conflict") return plan.result;
                const { snapshot } = plan;
                const tagOnly = plan.kind === "same";
                let commit = plan.tip;
                if (!tagOnly) {
                    await boardTreeBuilder.requireIdentity(location);
                    commit = await boardTreeBuilder.buildCommit(location, { tip: plan.tip, boardPath, folderTree: snapshot.tree, message: `Release ${request.boardId} ${version}` });
                    if (request.pullRequest) {
                        const prBranch = boardPullRequestBranch(request.boardId, commit);
                        const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${prBranch}`], { movedAgain: PUSH_MOVED_AGAIN });
                        if (stopped) return stopped;
                        const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo,
                            branch: prBranch, base: branch, boardId: request.boardId, version });
                        await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "pull-request branch");
                        return { kind: "pull-request", branch: prBranch, ...pull };
                    }
                }
                await boardTreeBuilder.requireIdentity(location);
                const tagMessage = request.notes?.trim() || `${request.boardId} ${version}`;
                const existingTag = await boardRemoteUpdate.remoteTag(location, tag);
                if (existingTag && existingTag !== commit) throw new Error(`Release tag "${tag}" already points to a different commit.`);
                await this.run(location, ["tag", "-a", "-f", tag, commit, "-m", tagMessage]);
                const stopped = await boardRemoteUpdate.push(location,
                    tagOnly ? [`refs/tags/${tag}`] : [`${commit}:refs/heads/${branch}`, `refs/tags/${tag}`],
                    { atomic: !tagOnly, movedAgain: RELEASE_MOVED_AGAIN, didLand: async () => {
                        const after = await boardRemoteUpdate.remoteTag(location, tag).catch((_error: unknown): undefined => undefined);
                        const branchContainsCommit = tagOnly || await boardRemoteUpdate.remoteBranchContains(location, branch, commit);
                        return after === commit && branchContainsCommit;
                    } });
                if (stopped) return stopped;
                await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "remote release");
                const linked = await boardRemoteUpdate.link(location, source, { branch, commit, tree: snapshot.tree, version }, LINK_ERRORS);
                return { kind: "done", ...linked, tag };
            });
        });
    }

    private async location(request: PushFamilyRequest): Promise<CatalogBoardLocation> {
        const location = catalogBoardLocation(request, { requireCommit: true, validateFields: assertPushRequestFields });
        const stat = await fs.lstat(location.root.path);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TypeError("The board root must be a real folder.");
        return location;
    }

    private async target(request: { sourceKey: string; boardId: string; branch?: string }): Promise<{ source: RegisteredCatalogSource; branch: string; boardPath: string }> {
        const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });
        const branch = request.branch ?? source.branch;
        if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
        return { source, branch, boardPath: (await this.requireBoardPath(request.sourceKey, request.boardId)).path };
    }

    private async requireBoardPath(key: string, id: string): Promise<{ path: string }> {
        const state = await boardCatalogService.getLastResult(key);
        const board = state.result?.boards.find((candidate) => candidate.id === id);
        if (!board || state.lastError) throw new Error("The board is not present in the last successful catalog result.");
        return { path: board.path };
    }

    private async baseCommit(location: CatalogBoardLocation, fallback: string, treeHash: string, boardPath: string): Promise<string> {
        return (await resolveBoardIndexPin(boardIndexTarget(location),
            boardPath, { commit: fallback, treeHash })).commit;
    }

    /** Snapshot the folder and compare it with the remote tip, absorbing non-overlapping remote changes (a rebase) first. `state` is owned by the flow so it survives a retry. */
    private async planFolderUpdate(location: CatalogBoardLocation, source: RegisteredCatalogSource, branch: string, boardPath: string, include: string[], state: { base: string; rebases: number }, overrides?: Map<string, string>): Promise<FolderPlan> {
        for (;;) {
            const snapshot = await boardTreeBuilder.snapshotFolder(location, include, boardPath, state.base, overrides);
            const tip = branch === source.branch
                ? await catalogRepository.preparePublishTip(location.sourceKey, source)
                : await catalogRepository.prepareBoardBranch(location.sourceKey, source, branch);
            const remoteTree = await boardTreeBuilder.pathTree(location, tip, boardPath);
            if (remoteTree === snapshot.tree) return { kind: "same", snapshot, tip };
            const baseTree = await boardTreeBuilder.pathTree(location, state.base, boardPath);
            if (remoteTree === baseTree) return { kind: "ahead", snapshot, tip };
            const remote = await boardTreeBuilder.pathChanges(location, state.base, tip, boardPath);
            if (!baseTree || !remoteTree || state.rebases++ >= MAX_REBASES || !await this.updateFolderToTip(location, baseTree, remoteTree, tip, remote, snapshot.local)) {
                return { kind: "conflict", result: { kind: "conflict", remote, local: snapshot.local } };
            }
            state.base = tip;
        }
    }

    /**
     * Rebase step: bring the remote's changes to this board into the folder when none of them touches a file changed
     * here (the persephone-boards workflow rewrites `versions-manifest.json` after every release). A two-tree
     * `read-tree -u -m` keeps local edits to other files and refuses, writing nothing, on any overlap; then the pin
     * moves to the tip, which becomes the new base.
     */
    private async updateFolderToTip(location: CatalogBoardLocation, baseTree: string, tipTree: string, tip: string, remote: string[], local: string[]): Promise<boolean> {
        const localFiles = new Set(local);
        if (remote.some((file) => file === "." || localFiles.has(file))) return false;
        await refreshIndex(catalogGitTarget(location));
        try { await this.run(location, ["read-tree", "-u", "-m", baseTree, tipTree], GIT_PUSH_DEADLINE_MS, false); }
        catch { return false; }
        await this.run(location, ["update-ref", location.pin, tip]);
        return true;
    }

    private async writeManifestIfUnchanged(filePath: string, original: string, updated: string, action: string): Promise<void> {
        const current = await fs.readFile(filePath, "utf8");
        if (current !== original) throw new Error(`The ${action} succeeded, but board-manifest.json changed concurrently; reconcile the local manifest manually.`);
        await fs.writeFile(filePath, updated, "utf8");
    }

    private run(location: CatalogBoardLocation, args: string[], deadlineMs?: number, noLazyFetch = true): Promise<string> {
        return runGit(catalogGitTarget(location), args,
            { noLazyFetch, ...(deadlineMs === undefined ? {} : { deadlineMs }) });
    }
}

export const boardReleaseService = new BoardReleaseService();
