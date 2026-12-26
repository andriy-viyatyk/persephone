import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CatalogKindId } from "../../shared/catalog/catalog-kind";
import { CATALOG_LOCKED } from "../../shared/catalog/catalog-error";
import { codedError } from "../../shared/coded-error";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { isGitObjectId } from "../../shared/git-object-id";
import { errMessage } from "../../shared/utils";
import { parseNulList, parseTreeEntry } from "../git/git-output";
import { runGit, type GitTarget } from "../git/git-runner";
import { tempIndexPath, withTempIndex } from "../git/git-temp-index";
import { openFiles } from "../os/open-file-holder";

const INSTALLED_NAMESPACE = "refs/persephone/installed/";
/** `update-ref` holds its lock for milliseconds: one of this age is left over. */
const REF_LOCK_AGE_MS = 30_000;
const REF_LOCK_POLL_MS = 100;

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

async function removeLock(lock: string): Promise<void> {
    if (await openFiles.removeIfNotOpen(lock) === "open") {
        throw codedError(CATALOG_LOCKED, "Another Git process is still working on this item.");
    }
}

/**
 * Remove the lock files that a killed Git left. Call it only under the item's root and source lock.
 *
 * An index lock stays open while its Git process lives, so a lock that no process has open is left over. Git closes
 * a ref lock early, so that says nothing there. But every Git process of this app ends inside the source lock that
 * started it (maintenance runs in the foreground, a limit or Cancel kills the whole tree), so a ref lock found here
 * belongs to an orphan of a crashed app or to nobody, and its age decides.
 */
export async function clearAbandonedLocks(target: CatalogIndexTarget, signal?: AbortSignal): Promise<void> {
    await removeLock(`${target.index}.lock`);
    for (const lock of [path.join(target.repo, `${target.pin}.lock`), path.join(target.repo, "packed-refs.lock")]) {
        if (await outlivesItsCommand(lock, signal)) await removeLock(lock);
    }
}

/** Waits for a young ref lock; `false` when it goes away by itself. A lock dated in the future counts from now. */
async function outlivesItsCommand(lock: string, signal?: AbortSignal): Promise<boolean> {
    const start = Date.now();
    for (;;) {
        let modified: number;
        try { modified = (await fs.stat(lock)).mtimeMs; }
        catch (error) {
            if (isNotFound(error)) return false;
            throw error;
        }
        if (Date.now() - Math.min(modified, start) >= REF_LOCK_AGE_MS) return true;
        await delay(REF_LOCK_POLL_MS, undefined, { signal }).catch((error: unknown) => { signal?.throwIfAborted(); throw error; });
    }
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

/**
 * Where the files of an item come from: its pin, and the folder of the pinned commit. An update to a moved folder
 * that stopped before its record was written leaves a pin whose folder is not the recorded one; the index says which.
 */
export async function resolveCatalogCheckout(
    target: CatalogIndexTarget, id: string, recorded: { commit: string; treeHash: string; path: string },
): Promise<{ commit: string; treeHash: string; path: string }> {
    const pinned = (await runGit(target, ["for-each-ref", "--format=%(objectname)", target.pin], { noLazyFetch: true })).trim();
    if (pinned && pinned !== recorded.commit) {
        let indexExists = true;
        try { await fs.access(target.index); } catch (error) {
            if (!isNotFound(error)) throw error;
            indexExists = false;
        }
        if (indexExists) {
            // Without the work tree: the folder may be gone.
            const indexTree = (await runGit({ repo: target.repo, index: target.index }, ["write-tree", "--missing-ok"], { noLazyFetch: true })).trim();
            const itemPath = await findItemTree(target.repo, pinned, recorded.path, id, indexTree);
            if (itemPath) return { commit: pinned, treeHash: indexTree, path: itemPath };
        }
    }
    return { ...await resolveCatalogIndexPin(target, recorded.path, recorded), path: recorded.path };
}

/** The folder of the item in `commit` that holds exactly `tree`: the recorded one first. */
async function findItemTree(repo: string, commit: string, recordedPath: string, id: string, tree: string): Promise<string | undefined> {
    const listed = await runGit({ repo }, ["ls-tree", "-r", "-d", "-z", "--full-tree", commit], { noLazyFetch: true });
    const folders = parseNulList(listed).map((record) => parseTreeEntry(record)).filter((entry) => entry?.object === tree);
    const found = folders.find((entry) => entry?.name === recordedPath)
        ?? folders.find((entry) => entry?.name === id || entry?.name.endsWith(`/${id}`));
    return found?.name;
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
    await clearAbandonedLocks(target);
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
