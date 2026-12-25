import fs from "node:fs/promises";
import path from "node:path";
import type { BoardRoot } from "../../shared/board/board-root";
import { boardZipOmissionPaths } from "../../shared/board/board-checkout";
import { parseNulList } from "../git/git-output";
import { runGit, type GitTarget } from "../git/git-runner";
import {
    catalogGitTarget as sharedCatalogGitTarget,
    catalogIndexLocation,
    clearAbandonedLocks,
    installCatalogIndex,
    refreshCatalogIndex,
    resolveCatalogIndexPin,
    type CatalogIndexTarget,
    type InstallCatalogIndexOptions,
} from "../catalog/catalog-index-store";

export interface BoardIndexTarget extends CatalogIndexTarget {}

/** Board adapter retained for the existing checkout service API. */
export function catalogGitTarget(location: { repo: string; root: BoardRoot; index: string }): Required<GitTarget> {
    return sharedCatalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index });
}

export function boardIndexTarget(location: { repo: string; root: BoardRoot; index: string; pin: string }): BoardIndexTarget {
    return { repo: location.repo, root: location.root.path, index: location.index, pin: location.pin };
}

export function boardIndexLocation(repo: string, root: BoardRoot): { index: string; pin: string } {
    return catalogIndexLocation(repo, "board", root);
}

export function resolveBoardIndexPin(target: BoardIndexTarget, boardPath: string, fallback: { commit: string; treeHash: string }): Promise<{ commit: string; treeHash: string }> {
    return resolveCatalogIndexPin(target, boardPath, fallback);
}

/**
 * The mark of an install: a catalog install made this folder. Publishing and releasing link a pin and an index
 * for an author's folder too, so those prove nothing. Call these under the board's root and source lock.
 */
export async function markBoardCreated(target: BoardIndexTarget, commit: string): Promise<void> {
    await runGit({ repo: target.repo }, ["update-ref", await unlockedCreatedRef(target), commit], { noLazyFetch: true });
}

/** The commit a catalog install made the folder from; empty without a mark. */
export async function readBoardCreated(target: BoardIndexTarget): Promise<string> {
    return (await runGit({ repo: target.repo }, ["for-each-ref", "--format=%(objectname)", createdRef(target)],
        { noLazyFetch: true })).trim();
}

export async function clearBoardCreated(target: BoardIndexTarget): Promise<void> {
    await runGit({ repo: target.repo }, ["update-ref", "-d", await unlockedCreatedRef(target)], { noLazyFetch: true });
}

function createdRef(target: BoardIndexTarget): string {
    return `refs/persephone/created/${target.pin.slice(target.pin.lastIndexOf("/") + 1)}`;
}

/** The ref of the mark, without a lock that a killed Git left on it. */
async function unlockedCreatedRef(target: BoardIndexTarget): Promise<string> {
    const ref = createdRef(target);
    await clearAbandonedLocks({ ...target, pin: ref });
    return ref;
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
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") missing.push(relative);
            else throw error;
        }
    }
    if (missing.length) {
        await runGit(target, ["update-index", "--skip-worktree", "-z", "--stdin"], {
            noLazyFetch: true, input: Buffer.from(`${missing.join("\0")}\0`),
        });
    }
}

export function refreshIndex(target: Required<GitTarget>): Promise<void> {
    return refreshCatalogIndex(target);
}

export interface InstallIndexOptions extends Omit<InstallCatalogIndexOptions, "prepareIndex"> {
    manifestText: string;
}

export function installIndex(target: BoardIndexTarget, options: InstallIndexOptions): Promise<void> {
    return installCatalogIndex(target, {
        commit: options.commit,
        tree: options.tree,
        refresh: options.refresh,
        prepareIndex: (temporary) => markBoardIndexOmissions(temporary, options.manifestText),
    });
}
