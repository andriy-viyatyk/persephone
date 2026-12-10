import fs from "node:fs/promises";
import path from "node:path";
import { BOARD_PUSH_REJECTED, type BoardPushRefused } from "../../shared/board/board-publish";
import { codedError } from "../../shared/coded-error";
import { isGitObjectId } from "../../shared/git-object-id";
import { PushMoved, pushRefspecs } from "../git/git-push";
import { GIT_PUSH_DEADLINE_MS, runGit } from "../git/git-runner";
import { boardCatalogService } from "./catalog-service";
import { catalogRepository } from "./catalog-repository";
import { boardIndexTarget, catalogGitTarget, installIndex } from "./board-index-store";
import { boardTreeBuilder } from "./board-tree-builder";
import type { CatalogBoardLocation } from "./board-location";
import type { RegisteredCatalogSource } from "./source-registry";

export interface RemotePushOptions {
    /** Text of the `BOARD_PUSH_REJECTED` error when the branch moves a second time. */
    movedAgain: string;
    atomic?: boolean;
    didLand?: () => Promise<boolean>;
}

/** Everything a flow wants to say when one of the link steps fails; owned by the flow. */
export interface LinkErrors {
    refreshFailed(detail: string | undefined): Error;
    boardAbsent(): Error;
    treeChanged(onDefaultBranch: boolean): Error;
    /** Absent: the install error is rethrown unchanged (Publish wraps the whole link itself). */
    installFailed?(error: unknown): Error;
}

export interface LinkTarget {
    branch: string;
    commit: string;
    tree: string;
    version: string;
    /** When set, the refreshed catalog must list the board at exactly this path. */
    expectedPath?: string;
}

/** Push to the catalog remote, check remote tags and branches, and link the local board to the pushed result. */
export class BoardRemoteUpdate {
    /** One push. Returns what the flow must return early (`refused`, or the marker that triggers the retry), or `undefined` when the push landed. */
    async push(location: CatalogBoardLocation, refspecs: string[], options: RemotePushOptions): Promise<BoardPushRefused | PushMoved | undefined> {
        const outcome = await pushRefspecs(catalogGitTarget(location), refspecs, { atomic: options.atomic, didLand: options.didLand });
        if (outcome === "refused") return { kind: "refused" };
        if (outcome === "moved") return new PushMoved(() => codedError(BOARD_PUSH_REJECTED, options.movedAgain));
        return undefined;
    }

    async remoteTag(location: CatalogBoardLocation, tag: string): Promise<string | undefined> {
        const output = await runGit(catalogGitTarget(location), ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
            { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
        const rows = output.trim().split(/\r?\n/).filter(Boolean);
        const peeled = rows.find((row) => row.endsWith(`refs/tags/${tag}^{}`));
        const object = peeled ?? rows.find((row) => row.endsWith(`refs/tags/${tag}`));
        return object?.split(/\s+/)[0];
    }

    async remoteBranchContains(location: CatalogBoardLocation, branch: string, commit: string): Promise<boolean> {
        const target = catalogGitTarget(location);
        const output = await runGit(target, ["ls-remote", "origin", `refs/heads/${branch}`], { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
        const remote = output.trim().split(/\s+/)[0];
        if (!isGitObjectId(remote ?? "")) return false;
        return runGit(target, ["merge-base", "--is-ancestor", commit, remote], { noLazyFetch: true }).then(() => true, () => false);
    }

    /** Refresh the source, check the pushed board tree is what the catalog now shows, then install the local index and pin. */
    async link(location: CatalogBoardLocation, source: RegisteredCatalogSource, target: LinkTarget, errors: LinkErrors): Promise<{ commit: string; treeHash: string; version: string }> {
        const state = await boardCatalogService.refreshWhileSourceLocked(source.key, source);
        if (!state.result || state.lastError) throw errors.refreshFailed(state.lastError?.message);
        const board = state.result.boards.find((entry) => entry.id === location.boardId);
        if (!board || (target.expectedPath !== undefined && board.path !== target.expectedPath)) throw errors.boardAbsent();
        const onDefaultBranch = target.branch === source.branch;
        const tip = onDefaultBranch ? state.result.branchCommit : await catalogRepository.prepareBoardBranch(source.key, source, target.branch);
        if (await boardTreeBuilder.pathTree(location, tip, board.path) !== target.tree) throw errors.treeChanged(onDefaultBranch);
        const commit = onDefaultBranch ? target.commit : tip;
        try {
            const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            await installIndex(boardIndexTarget(location), { commit, tree: target.tree, manifestText });
        } catch (error) {
            throw errors.installFailed ? errors.installFailed(error) : error;
        }
        return { commit, treeHash: target.tree, version: target.version };
    }
}

export const boardRemoteUpdate = new BoardRemoteUpdate();
