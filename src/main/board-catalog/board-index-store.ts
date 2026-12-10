import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { boardZipOmissionPaths } from "../../shared/board/board-checkout";
import type { BoardRoot } from "../../shared/board/board-root";
import { isGitObjectId } from "../../shared/git-object-id";
import { errMessage } from "../../shared/utils";
import { parseNulList } from "../git/git-output";
import { runGit, type GitTarget } from "../git/git-runner";
import { tempIndexPath, withTempIndex } from "../git/git-temp-index";

const INSTALLED_NAMESPACE = "refs/persephone/installed/";

export interface BoardIndexTarget { repo: string; root: string; index: string; pin: string; }

/** The Git target for a mapped board root: catalog clone, board folder as work tree, private index. */
export function catalogGitTarget(location: { repo: string; root: BoardRoot; index: string }): Required<GitTarget> {
    return { repo: location.repo, root: location.root.path, index: location.index };
}

/** `catalogGitTarget` plus the installed pin, for index and pin operations. */
export function boardIndexTarget(location: { repo: string; root: BoardRoot; index: string; pin: string }): BoardIndexTarget {
    return { repo: location.repo, root: location.root.path, index: location.index, pin: location.pin };
}

export function boardIndexLocation(repo: string, root: BoardRoot): { index: string; pin: string } {
    const digest = createHash("sha256").update(root.key, "utf8").digest("hex");
    return { index: path.join(repo, "board-index", digest), pin: `${INSTALLED_NAMESPACE}${digest}` };
}

/** Resolve the installed pin first, then use recorded checkout metadata when no pin exists. */
export async function resolveBoardIndexPin(target: BoardIndexTarget, boardPath: string, fallback: { commit: string; treeHash: string }): Promise<{ commit: string; treeHash: string }> {
    const pinned = (await runGit(target, ["for-each-ref", "--format=%(objectname)", target.pin], { noLazyFetch: true })).trim();
    const commit = pinned || fallback.commit;
    const treeHash = pinned
        ? (await runGit(target, ["rev-parse", "--verify", `${commit}:${boardPath}`], { noLazyFetch: true })).trim()
        : fallback.treeHash;
    if (!isGitObjectId(commit) || !isGitObjectId(treeHash)) throw new Error("The installed board pin or recorded checkout is invalid.");
    const type = (await runGit(target, ["cat-file", "-t", treeHash], { noLazyFetch: true })).trim();
    if (type !== "tree") throw new Error("The installed board pin does not resolve to a tree.");
    return { commit, treeHash };
}

function isNotFound(error: unknown): boolean {
    return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

/** Mark only absent, already tracked ZIP omission paths as skip-worktree entries. */
export async function markBoardIndexOmissions(target: Required<GitTarget>, manifestText: string): Promise<void> {
    const omissions = boardZipOmissionPaths(manifestText);
    if (!omissions.length) return;
    const tracked = await runGit(target, ["ls-files", "-z", "--", ...omissions], { noLazyFetch: true });
    const paths = parseNulList(tracked);
    const missing: string[] = [];
    for (const relative of paths) {
        try { await fs.access(path.join(target.root, relative)); }
        catch (error) {
            if (isNotFound(error)) missing.push(relative);
            else throw error;
        }
    }
    if (missing.length) {
        await runGit(target, ["update-index", "--skip-worktree", "-z", "--stdin"], {
            noLazyFetch: true, input: Buffer.from(`${missing.join("\0")}\0`),
        });
    }
}

/** Refresh the stat cache of the index. A `needs update` / `needs merge` report is the normal "files differ" answer, not a failure. */
export async function refreshIndex(target: Required<GitTarget>): Promise<void> {
    try { await runGit(target, ["update-index", "-q", "--refresh"], { noLazyFetch: true }); }
    catch (error) {
        if (!/needs update|needs merge/i.test(errMessage(error))) throw error;
    }
}

export interface InstallIndexOptions {
    commit: string;
    tree: string;
    manifestText: string;
    /** Refresh the stat cache of the new index before it is installed. Default false. */
    refresh?: boolean;
}

/** Build the private board index in a temp file, replace the installed one, then move the pin. A failure after the replace restores the previous index. */
export async function installIndex(target: BoardIndexTarget, options: InstallIndexOptions): Promise<void> {
    const backup = tempIndexPath(target.index, "backup");
    let hadIndex = false;
    let installed = false;
    try {
        try { await fs.copyFile(target.index, backup); hadIndex = true; }
        catch (error) { if (!isNotFound(error)) throw error; }
        await withTempIndex(target.index, "link", async (tempPath) => {
            const temporary = { ...target, index: tempPath };
            await runGit(temporary, ["read-tree", options.tree], { noLazyFetch: true });
            await markBoardIndexOmissions(temporary, options.manifestText);
            if (options.refresh) await refreshIndex(temporary);
            await fs.rename(tempPath, target.index);
            installed = true;
        });
        await runGit(target, ["update-ref", target.pin, options.commit], { noLazyFetch: true });
    } catch (error) {
        if (installed) {
            if (hadIndex) await fs.rename(backup, target.index).catch(() => fs.copyFile(backup, target.index));
            else await fs.rm(target.index, { force: true });
        }
        throw error;
    } finally {
        await fs.rm(backup, { force: true }).catch((): undefined => undefined);
    }
}
