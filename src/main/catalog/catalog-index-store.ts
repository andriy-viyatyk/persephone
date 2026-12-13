import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { CatalogKindId } from "../../shared/catalog/catalog-kind";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { isGitObjectId } from "../../shared/git-object-id";
import { errMessage } from "../../shared/utils";
import { runGit, type GitTarget } from "../git/git-runner";
import { tempIndexPath, withTempIndex } from "../git/git-temp-index";

const INSTALLED_NAMESPACE = "refs/persephone/installed/";

export interface CatalogIndexTarget { repo: string; root: string; index: string; pin: string; }
export interface CatalogIndexLocation { index: string; pin: string; }

/** Builds a Git target for a mapped catalog subtree and its private index. */
export function catalogGitTarget(location: { repo: string; root: string; index: string }): Required<GitTarget> {
    return { repo: location.repo, root: location.root, index: location.index };
}

/** The board digest is a compatibility contract; other kinds use a disjoint resolved-folder identity. */
export function catalogIndexLocation(
    repo: string, kind: CatalogKindId, root: { key?: string; path: string },
): CatalogIndexLocation {
    const identity = kind === "board" ? root.key : `\0${kind}\0${resolvedPathCompareKey(root.path)}`;
    if (!identity) throw new TypeError("A board index requires its canonical root key.");
    const digest = createHash("sha256").update(identity, "utf8").digest("hex");
    return { index: path.join(repo, kind === "board" ? "board-index" : "catalog-index", digest), pin: `${INSTALLED_NAMESPACE}${digest}` };
}

/** Resolve the installed pin first, then use recorded checkout metadata when no pin exists. */
export async function resolveCatalogIndexPin(
    target: CatalogIndexTarget, itemPath: string, fallback: { commit: string; treeHash: string },
): Promise<{ commit: string; treeHash: string }> {
    const pinned = (await runGit(target, ["for-each-ref", "--format=%(objectname)", target.pin], { noLazyFetch: true })).trim();
    const commit = pinned || fallback.commit;
    const treeHash = pinned
        ? (await runGit(target, ["rev-parse", "--verify", `${commit}:${itemPath}`], { noLazyFetch: true })).trim()
        : fallback.treeHash;
    if (!isGitObjectId(commit) || !isGitObjectId(treeHash)) throw new Error("The installed catalog pin or recorded checkout is invalid.");
    const type = (await runGit(target, ["cat-file", "-t", treeHash], { noLazyFetch: true })).trim();
    if (type !== "tree") throw new Error("The installed catalog pin does not resolve to a tree.");
    return { commit, treeHash };
}

export function isNotFound(error: unknown): boolean {
    return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

/** Refresh the stat cache; tracked changes are returned by the subsequent diff. */
export async function refreshCatalogIndex(target: Required<GitTarget>): Promise<void> {
    try { await runGit(target, ["update-index", "-q", "--refresh"], { noLazyFetch: true }); }
    catch (error) {
        if (!/needs update|needs merge/i.test(errMessage(error))) throw error;
    }
}

export interface InstallCatalogIndexOptions {
    commit: string;
    tree: string;
    refresh?: boolean;
    prepareIndex?: (target: Required<GitTarget>) => Promise<void>;
}

/** Build the private index in a temporary file, install it, then move the pin. */
export async function installCatalogIndex(target: CatalogIndexTarget, options: InstallCatalogIndexOptions): Promise<void> {
    const backup = tempIndexPath(target.index, "backup");
    let hadIndex = false;
    let installed = false;
    try {
        try { await fs.copyFile(target.index, backup); hadIndex = true; }
        catch (error) { if (!isNotFound(error)) throw error; }
        await withTempIndex(target.index, "link", async (tempPath) => {
            const temporary = { ...target, index: tempPath };
            await runGit(temporary, ["read-tree", options.tree], { noLazyFetch: true });
            await options.prepareIndex?.(temporary);
            if (options.refresh) await refreshCatalogIndex(temporary);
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
