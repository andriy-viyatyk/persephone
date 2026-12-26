// Recursive file/folder copy + move onto the local filesystem: `planCopy` decides what happens to
// each item of a batch, `runCopy` does it. Built on `app.fs` per the no-direct-`fs` coding standard.

import { fs } from "./fs";
import { copyFileOver } from "./data-files";
import { fpBasename, fpJoin, fpNormalizeForCompare } from "../core/utils/file-path";
import { isKeyInside } from "../../shared/path-containment";
import { beginPathMove, completePathMove } from "./path-watch";
import { t } from "../../shared/i18n/t";
import { errMessage } from "../../shared/utils";

export interface CopyPathsOptions {
    /** Move (cut-paste) instead of copy. Sources are removed only after their
     *  copy fully succeeds; a same-volume move uses a single rename. */
    move: boolean;
    /** Progress tick, called per file. `total` counts files (not directories). */
    onProgress?: (done: number, total: number, currentName: string) => void;
}

export type CopyPlanStatus = "ready" | "missing" | "already-there" | "into-itself" | "duplicate-name";

export interface CopyPlanItem {
    source: string;
    target: string;
    status: CopyPlanStatus;
    isDirectory: boolean;
    targetExists: boolean;
}

export interface CopyPlan {
    items: CopyPlanItem[];
}

export interface CopyItemResult {
    source: string;
    target: string;
    status: "done" | "skipped" | "failed";
    /** Lines for the caller's report; empty when there is nothing to say. */
    messages: string[];
}

/** True when `sourcePath` already sits directly in `folder`: there is nothing to copy or move. */
export function isAlreadyInFolder(sourcePath: string, folder: string): boolean {
    return fpNormalizeForCompare(fpJoin(folder, fpBasename(sourcePath))) === fpNormalizeForCompare(sourcePath);
}

/** The path with links resolved; the path itself where that is not possible (missing, inside an archive). */
function realPathOrSelf(filePath: string): string {
    try {
        return fs.realPath(filePath);
    } catch {
        return filePath;
    }
}

/** Decide what happens to each of `paths` when it goes into `targetDir`. Writes nothing. */
export async function planCopy(paths: string[], targetDir: string): Promise<CopyPlan> {
    const targetDirKeys = [targetDir, realPathOrSelf(targetDir)].map(fpNormalizeForCompare);
    const taken = new Set<string>();
    const items: CopyPlanItem[] = [];
    for (const source of paths) {
        const target = fpJoin(targetDir, fpBasename(source));
        const stat = await fs.stat(source);
        const targetExists = (await fs.stat(target)).exists;
        const targetKey = fpNormalizeForCompare(target);
        const sourceKeys = [source, realPathOrSelf(source)].map(fpNormalizeForCompare);
        let status: CopyPlanStatus = "ready";
        if (!stat.exists) {
            status = "missing";
        } else if (isAlreadyInFolder(source, targetDir)
            || (targetExists && fpNormalizeForCompare(realPathOrSelf(target)) === sourceKeys[1])) {
            status = "already-there";
        } else if (stat.isDirectory
            && sourceKeys.some((from) => targetDirKeys.some((into) => isKeyInside(from, into)))) {
            status = "into-itself";
        } else if (taken.has(targetKey)) {
            status = "duplicate-name";
        } else {
            taken.add(targetKey);
        }
        items.push({ source, target, status, isDirectory: stat.isDirectory, targetExists });
    }
    return { items };
}

/**
 * Carry out a plan. Existing files are overwritten — the question is the caller's. A path written by this call is
 * never replaced by it, links inside a copied folder are left out, and a moved source that was not copied whole stays.
 * One item's failure does not stop the others.
 */
export async function runCopy(plan: CopyPlan, opts: CopyPathsOptions): Promise<CopyItemResult[]> {
    const counts = new Map<CopyPlanItem, number>();
    for (const item of plan.items) {
        if (item.status !== "ready") continue;
        // Only for the progress: a folder that cannot be listed fails as its own item below.
        counts.set(item, item.isDirectory ? await countFiles(item.source).catch(() => 1) : 1);
    }
    const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
    let done = 0;
    const tick = (name: string) => {
        done++;
        opts.onProgress?.(done, total, name);
    };

    const created = new Set<string>();
    const results: CopyItemResult[] = [];
    for (const item of plan.items) {
        const { source, target } = item;
        const name = fpBasename(source);
        const result = (status: CopyItemResult["status"], messages: string[] = []) => {
            results.push({ source, target, status, messages });
        };
        const targetKey = fpNormalizeForCompare(target);
        if (item.status === "missing") {
            result("failed", [t("menus.copySourceMissing", { path: source })]);
        } else if (item.status === "already-there") {
            result("skipped");
        } else if (item.status === "into-itself") {
            result("failed", [t("menus.cannotPasteFolderIntoItself", { name })]);
        } else if (item.status === "duplicate-name" || created.has(targetKey)) {
            result("failed", [t("menus.copyDuplicateName", { path: source, name })]);
        } else {
            // Before writing: a partly copied item counts.
            created.add(targetKey);
            try {
                if (opts.move && !(await fs.stat(target)).exists) {
                    // Fast path: plain rename (same volume, destination free). Links move with the folder.
                    try {
                        await fs.rename(source, target);
                        done += counts.get(item) ?? 0;
                        opts.onProgress?.(done, total, name);
                        result("done");
                        continue;
                    } catch {
                        // Cross-volume (EXDEV) or locked — fall through to copy + delete.
                    }
                }
                const skippedLinks: string[] = [];
                const sourceRootKey = fpNormalizeForCompare(realPathOrSelf(source));
                await copyEntry(source, target, item.isDirectory, sourceRootKey, tick, skippedLinks);
                const messages = skippedLinks.map((path) => t("menus.copySkippedLink", { path }));
                if (opts.move && skippedLinks.length) messages.push(t("menus.moveSourceKept", { name }));
                if (opts.move && !skippedLinks.length) await removeMovedSource(source, target, item.isDirectory);
                result(skippedLinks.length ? "failed" : "done", messages);
            } catch (err) {
                result("failed", [`${name}: ${errMessage(err)}`]);
            }
        }
    }
    return results;
}

async function removeMovedSource(source: string, target: string, isDirectory: boolean): Promise<void> {
    const moveId = await beginPathMove(source, target);
    let succeeded = false;
    try {
        if (isDirectory) {
            await fs.removeDir(source, true);
        } else {
            await fs.delete(source);
        }
        succeeded = true;
    } finally {
        await completePathMove(moveId, succeeded);
    }
}

/** The files a copy of `dirPath` writes; links are left out. */
async function countFiles(dirPath: string): Promise<number> {
    let count = 0;
    for (const entry of await fs.listDirWithTypes(dirPath)) {
        if (entry.isLink) continue;
        count += entry.isDirectory
            ? await countFiles(fpJoin(dirPath, entry.name))
            : 1;
    }
    return count;
}

/**
 * Copy one file or directory subtree. A link inside it is noted in `skippedLinks` and not copied. So is an existing
 * destination folder that leads back into the source (`sourceRootKey`): writing there would write into the source.
 */
async function copyEntry(
    src: string,
    dest: string,
    isDirectory: boolean,
    sourceRootKey: string,
    tick: (name: string) => void,
    skippedLinks: string[],
): Promise<void> {
    if (!isDirectory) {
        await copyFileOver(src, dest);
        tick(fpBasename(src));
        return;
    }
    if ((await fs.stat(dest)).exists && isKeyInside(sourceRootKey, fpNormalizeForCompare(realPathOrSelf(dest)))) {
        skippedLinks.push(dest);
        return;
    }
    await fs.mkdir(dest);
    for (const entry of await fs.listDirWithTypes(src)) {
        const entryPath = fpJoin(src, entry.name);
        if (entry.isLink) {
            skippedLinks.push(entryPath);
            continue;
        }
        await copyEntry(entryPath, fpJoin(dest, entry.name), entry.isDirectory, sourceRootKey, tick, skippedLinks);
    }
}
