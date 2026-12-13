import fs from "node:fs/promises";
import path from "node:path";
import type { BoardRoot } from "../../shared/board/board-root";
import { boardZipOmissionPaths } from "../../shared/board/board-checkout";
import { parseNulList } from "../git/git-output";
import { runGit, type GitTarget } from "../git/git-runner";
import {
    catalogGitTarget as sharedCatalogGitTarget,
    catalogIndexLocation,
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
