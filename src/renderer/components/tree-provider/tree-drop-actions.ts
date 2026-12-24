// Drop-shaped tree-provider actions shared by the Explorer tree (TreeProviderView/TreeProviderViewModel)
// and CategoryViewModel (the folder-content page): move a set of items into a folder,
// import dropped files, handle an OS-file drop.
//
// Every function here takes a target *descriptor* rather than a tree node — the callers'
// only tree-specific job is resolving "where did this land" into a `DropTarget`. None of
// these functions refresh anything; each returns whether the caller should re-list.
// The drop dispatch (`executeTraitDropAction` in drop-dispatch.ts) is the one caller of these.

import type { IFileLink, ILink, ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { ui } from "../../api/ui";
import { isAlreadyInFolder } from "../../api/copy-files";
import { fpDirname } from "../../core/utils/file-path";
import { pruneNestedItems } from "./plural-actions";
import { isLinkCategory, isTransferOntoItself, treeActionPolicy, treeLinkCapability, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { TreeTransfer, type TreeConflictAction, type TreeTransferResult } from "../../content/tree-providers/TreeTransfer";
import { resolveNewChild, treeItemListPath, treePathBasename } from "./tree-provider-path";
import { showTreeTransferConflictDialog } from "../../api/dialogs/TreeTransferConflictDialog";
import { showTextDialog } from "../../api/dialogs/TextDialog";
import { createProgress } from "../../uikit/Progress/progressModel";
import type { TreeDropMode } from "./tree-drop-mode";
import { createOsTreeDropProvider, osTreeDropRoot, resolveOsTreeDropItem } from "./tree-drop-os-source";
import { confirmOverwriteClashes, transferLocalFiles } from "./local-file-actions";

/**
 * Where a drop lands.
 *
 * `path` is what gets passed to `provider.list` and `planCopy`, and its exact flavor
 * is the provider's **list path** (the archive provider's inner path, not its
 * `archive.zip!inner` href). Every action here, including `dropOsFilesInto`, receives it. The
 * category-href flavour used by `importFilesInto` / `importLinksInto` lives in `TreeDropTarget`.
 *
 * `title` is the folder name shown in the confirm dialogs ("Move 3 items to "src/"?").
 */
export interface DropTarget {
    path: string;
    title: string;
}

export function resolveDropTarget(provider: ITreeProvider, item: ITreeProviderItem): DropTarget {
    const path = item.isDirectory ? treeItemListPath(provider, item) : item.category;
    return { path, title: item.isDirectory ? item.title : treePathBasename(provider, path) || provider.displayName };
}

export async function moveTreeItemsInto(
    provider: ITreeProvider,
    items: ILink[],
    sourcePaths: string[],
    target: DropTarget,
): Promise<boolean> {
    const results = await moveTreeItemsWithResults(provider, items, sourcePaths, target);
    return results.some((result) => result.status === "moved" || result.status === "failed");
}

export async function moveTreeItemsWithResults(
    provider: ITreeProvider,
    items: ILink[],
    sourcePaths: string[],
    target: DropTarget,
): Promise<TreeTransferResult["items"]> {
    if (!provider.writable || !items.length || items.length !== sourcePaths.length) return [];
    if (!provider.rename) {
        ui.notify(t("dialogs.treeTransferRenameUnsupported"), "warning");
        return items.map((source) => ({ source, status: "failed", failures: [t("dialogs.treeTransferRenameUnsupported")] }));
    }
    const moving = items.map((item, index) => ({ item, sourcePath: sourcePaths[index] }))
        .filter(({ item }) => item.category !== target.path);
    const results: TreeTransferResult["items"] = items.filter((item) => item.category === target.path)
        .map((source) => ({ source, status: "skipped" as const, failures: [] as string[] }));
    if (!moving.length) return results;
    const button = await ui.confirm(t("dialogs.treeTransferSameTreeMoveConfirm", {
        countLabel: t("dialogs.treeTransferItemCount", { count: moving.length }),
        target: provider.displayName, folder: target.title,
    }), { title: t("dialogs.treeTransferTitle"), buttons: [DialogButton.move, DialogButton.cancel] });
    if (button !== DialogButton.move) {
        return items.map((source) => ({ source, status: "skipped", failures: [t("dialogs.treeTransferCancelled")] }));
    }
    const capability = treeTransferCapability(provider);
    const outcomes = [...results] as TreeTransferResult["items"];
    for (const { item, sourcePath } of moving) {
        if (!sourcePath) {
            outcomes.push({ source: item, status: "failed", failures: [t("dialogs.treeTransferFailed")] });
            continue;
        }
        try {
            if (capability) {
                const inside = capability.isInside(sourcePath, target.path);
                if (inside !== false) throw new Error(t("dialogs.treeTransferFailed"));
            }
            const newPath = await resolveNewChild(provider, target.path, item.title);
            await provider.rename(sourcePath, newPath);
            outcomes.push({ source: item, destinationPath: newPath, status: "moved", failures: [] });
        } catch (error: unknown) {
            outcomes.push({ source: item, status: "failed", failures: [errMessage(error)] });
        }
    }
    await showTransferSummary(outcomes);
    return outcomes;
}

/** Leaves out the items that already sit in the target folder; says so when that leaves nothing to bring. */
export function itemsToBring<T>(items: T[], isThere: (item: T) => boolean): T[] {
    const rest = items.filter((item) => !isThere(item));
    if (items.length && !rest.length) {
        ui.notify(t("menus.itemsAlreadyInFolder", { count: items.length }), "info");
    }
    return rest;
}

export async function copyLocalItemsInto(provider: ITreeProvider, sourceItems: ILink[], target: DropTarget): Promise<boolean> {
    if (!treeActionPolicy(provider).localFilesystem) return false;
    const items = itemsToBring(sourceItems, (item) => isAlreadyInFolder(item.href, target.path));
    if (!items.length) return false;
    await transferLocalFiles({
        provider,
        sources: items.map((item) => item.href),
        targetDir: target.path,
        wording: "items",
        report: "results-dialog",
        ask: async (count) => {
            const button = await ui.confirm(t("dialogs.treeTransferLocalCopyConfirm", {
                countLabel: t("dialogs.treeTransferItemCount", { count }), target: target.title,
            }), { title: t("dialogs.treeTransferTitle"), buttons: [DialogButton.copy, DialogButton.cancel] });
            return button === DialogButton.copy ? false : undefined;
        },
    });
    return true;
}

export async function transferTreeItems(
    sourceProvider: ITreeProvider,
    targetProvider: ITreeProvider,
    items: ILink[],
    target: DropTarget,
    mode: TreeDropMode,
): Promise<boolean> {
    await transferTreeItemsWithResults(sourceProvider, targetProvider, items, target, mode);
    return true;
}

/** Run the shared transfer UI and return its per-item outcome to clipboard owners. */
export function transferTreeItemsWithResults(
    sourceProvider: ITreeProvider,
    targetProvider: ITreeProvider,
    items: ILink[],
    target: DropTarget,
    mode: TreeDropMode,
): Promise<TreeTransferResult["items"]> {
    return runTreeTransfer(sourceProvider, targetProvider, items, target, mode);
}

export async function transferTreeFiles(
    files: IFileLink[],
    targetProvider: ITreeProvider,
    target: DropTarget,
    mode: TreeDropMode,
): Promise<boolean> {
    if (!files.length) return false;
    const batches = new Map<string, IFileLink[]>();
    const aggregate: TreeTransferResult["items"] = [];
    for (const file of files) {
        if (!file.filePath) {
            aggregate.push({ source: fileLinkResultSource(file), status: "failed", failures: [t("dialogs.treeTransferMissingFilePath")] });
            continue;
        }
        try {
            const root = osTreeDropRoot(file.filePath);
            const batch = batches.get(root) ?? [];
            batch.push(file);
            batches.set(root, batch);
        } catch (error: unknown) {
            aggregate.push({ source: fileLinkResultSource(file), status: "failed", failures: [errMessage(error)] });
        }
    }
    if (!batches.size) {
        await showTransferSummary(aggregate);
        return true;
    }
    const actionButton = mode === "move" ? DialogButton.move : DialogButton.copy;
    const confirmed = await ui.confirm(t("dialogs.treeTransferConfirm", {
        action: t(mode === "move" ? "dialogs.treeTransferMove" : "dialogs.treeTransferCopy"),
        countLabel: t("dialogs.treeTransferItemCount", { count: files.length }),
        target: targetProvider.displayName, folder: target.title,
    }), { title: t("dialogs.treeTransferTitle"), buttons: [actionButton, DialogButton.cancel] });
    if (confirmed !== actionButton) return true;
    const operationController = new AbortController();
    const sharedChoice: { action?: TreeConflictAction } = {};
    for (const [root, batch] of batches) {
        if (operationController.signal.aborted) {
            aggregate.push(...batch.map((file) => ({ source: fileLinkResultSource(file), status: "cancelled" as const, failures: [t("dialogs.treeTransferCancelled")] })));
            continue;
        }
        let sourceProvider: ITreeProvider | undefined;
        try {
            sourceProvider = createOsTreeDropProvider(root);
            const sourceItems: ILink[] = [];
            for (const file of batch) {
                const filePath = file.filePath;
                if (!filePath) continue;
                const source = await resolveOsTreeDropItem(sourceProvider, filePath);
                if (source) sourceItems.push(source);
                else aggregate.push({ source: fileLinkResultSource(file), status: "failed", failures: [t("dialogs.treeTransferSourceUnavailable", { name: filePath })] });
            }
            if (!sourceItems.length) continue;
            const result = await runTreeTransfer(sourceProvider, targetProvider, sourceItems, target, mode,
                { sharedChoice, showSummary: false, skipConfirmation: true, controller: operationController });
            aggregate.push(...result);
        } catch (error: unknown) {
            aggregate.push(...batch.map((file) => ({ source: fileLinkResultSource(file), status: "failed" as const, failures: [errMessage(error)] })));
        } finally {
            sourceProvider?.dispose?.();
        }
    }
    if (aggregate.length) await showTransferSummary(aggregate);
    return true;
}

function fileLinkResultSource(file: IFileLink): ILink {
    return {
        title: file.name || t("dialogs.treeTransferUnknownItem"),
        href: file.filePath ?? "",
        category: file.filePath ? fpDirname(file.filePath) : "",
        tags: [],
        isDirectory: false,
    };
}

interface TreeTransferRunOptions {
    /** Apply-to-all conflict choice shared by several runs of one drop. */
    sharedChoice?: { action?: TreeConflictAction };
    /** Show the per-item summary dialog when the run ends. Default true. */
    showSummary?: boolean;
    /** The caller already asked the user to confirm. Default false. */
    skipConfirmation?: boolean;
    /** Aborted when the user cancels the confirmation or the progress dialog; lets a multi-batch drop stop. */
    controller?: AbortController;
}

async function runTreeTransfer(
    sourceProvider: ITreeProvider,
    targetProvider: ITreeProvider,
    items: ILink[],
    target: DropTarget,
    mode: TreeDropMode,
    options: TreeTransferRunOptions = {},
): Promise<TreeTransferResult["items"]> {
    const { sharedChoice, showSummary = true, skipConfirmation = false, controller: externalController } = options;
    const moveLabel = mode === "move" ? DialogButton.move : DialogButton.copy;
    const bring = itemsToBring(items, (item) => isTransferOntoItself(sourceProvider, item, targetProvider, target.path));
    if (items.length && !bring.length) return [];
    if (!skipConfirmation) {
        const confirmed = await ui.confirm(t("dialogs.treeTransferConfirm", {
            action: t(mode === "move" ? "dialogs.treeTransferMove" : "dialogs.treeTransferCopy"),
            countLabel: t("dialogs.treeTransferItemCount", { count: bring.length }),
            target: targetProvider.displayName,
            folder: target.title,
        }), { title: t("dialogs.treeTransferTitle"), buttons: [moveLabel, DialogButton.cancel] });
        if (confirmed !== moveLabel) {
            externalController?.abort();
            return [];
        }
    }
    const move = mode === "move";
    const progress = createProgress(t("dialogs.treeTransferProgressTitle"), { cancelLabel: t("dialogs.buttonCancel") });
    const cancelExternal = () => externalController?.abort();
    progress.signal.addEventListener("abort", cancelExternal, { once: true });
    try {
        const result = await progress.show(new TreeTransfer().transfer(
            { provider: sourceProvider, items: bring },
            { provider: targetProvider, folderPath: target.path },
            {
                move,
                signal: progress.signal,
                onConflict: async (conflict) => {
                    if (sharedChoice?.action) return { action: sharedChoice.action, applyToAll: true };
                    const choice = await showTreeTransferConflictDialog(conflict, progress.signal, () => {
                        progress.cancel();
                        externalController?.abort();
                    });
                    if (!choice) throw new Error(t("dialogs.treeTransferCancelled"));
                    if (choice.applyToAll && sharedChoice) sharedChoice.action = choice.action;
                    return choice;
                },
                onProgress: (value) => {
                    progress.label = value.filesTotal === undefined || value.bytesTotal === undefined
                        ? t("dialogs.treeTransferProgressUnknownTotals", {
                            filesDone: value.filesDone, bytesDone: value.bytesDone, name: value.currentName,
                        })
                        : t("dialogs.treeTransferProgress", {
                            filesDone: value.filesDone, filesTotal: value.filesTotal,
                            bytesDone: value.bytesDone, bytesTotal: value.bytesTotal,
                            name: value.currentName,
                        });
                },
            },
        ));
        if (showSummary) await showTransferSummary(result.items);
        progress.signal.removeEventListener("abort", cancelExternal);
        return result.items;
    } catch (error: unknown) {
        progress.signal.removeEventListener("abort", cancelExternal);
        if (!progress.signal.aborted) ui.notify(errMessage(error, t("dialogs.treeTransferFailed")), "warning");
        return [{ source: bring[0] ?? { title: "", href: "", category: "", tags: [], isDirectory: false }, status: "failed", failures: [errMessage(error, t("dialogs.treeTransferFailed"))] }];
    }
}

async function showTransferSummary(items: TreeTransferResult["items"]): Promise<void> {
    const statusKey = {
        copied: "dialogs.treeTransferStatusCopied", moved: "dialogs.treeTransferStatusMoved",
        skipped: "dialogs.treeTransferStatusSkipped", failed: "dialogs.treeTransferStatusFailed",
        cancelled: "dialogs.treeTransferStatusCancelled", "copied-not-deleted": "dialogs.treeTransferStatusCopiedNotDeleted",
    } as const;
    const lines = items.map((item) => {
        const status = t(statusKey[item.status]);
        const failures = item.failures.length ? t("dialogs.treeTransferFailureDetails", { failures: item.failures.join("\n") }) : "";
        return t("dialogs.treeTransferResultItem", { name: item.source.title, status, failures });
    });
    if (!lines.length) return;
    await showTextDialog({ title: t("dialogs.treeTransferResultsTitle"), text: lines.join("\n\n"), readOnly: true, options: { wordWrap: "on", minimap: false } });
}

/**
 * Move `sourceItems` into `target`. Branch order is load-bearing:
 *   1. The link capability (by item), then `moveToCategory` — link/catalog providers, batch, no confirm.
 *   2. `treeActionPolicy(provider).localFilesystem` — the file provider (hrefs are absolute paths): batch move via
 *      `transferLocalFiles`, i.e. the same flow the clipboard paste and the OS-file drop use,
 *      so N items move with one confirm, one progress overlay and collected per-item failures.
 *   3. `provider.rename` with exactly one item — Mneme's provider-level single-item move.
 *
 * Testing `rename` before `localFilesystem` would be a bug: `MnemeTreeProvider` implements
 * `rename`, but its hrefs are not local absolute paths, so `planCopy` would be handed
 * something it cannot resolve.
 *
 * Returns true when the caller should re-list.
 */
export async function moveItemsInto(
    provider: ITreeProvider,
    sourceItems: ILink[],
    target: DropTarget,
): Promise<boolean> {
    if (!provider.writable) return false;
    const targetPath = target.path;

    // Separate directory (category) items from regular link items
    const links = treeLinkCapability(provider);
    const isCategory = (item: ILink) => links ? isLinkCategory(provider, item) : item.isDirectory;
    const dirItems = sourceItems.filter(isCategory);
    const linkItems = sourceItems.filter((i) => !isCategory(i));
    const dirsHandled = !!(provider.renameCategoryPath && dirItems.length);

    // Move category sub-trees via renameCategoryPath (link providers)
    if (dirsHandled) {
        for (const dir of dirItems) {
            await provider.renameCategoryPath?.(dir.href, targetPath);
        }
    }

    // Items still needing handling: links always, dirs only if not handled above
    const remaining = dirsHandled ? linkItems : sourceItems;

    if (links && remaining.length) {
        await links.moveLinks(remaining, targetPath);
    } else if (provider.moveToCategory && remaining.length) {
        await provider.moveToCategory(remaining.map((i) => i.href), targetPath);
    } else if (treeActionPolicy(provider).localFilesystem && remaining.length) {
        if (!(await moveFilesInto(provider, remaining, target))) return false;
    } else if (provider.rename && remaining.length === 1) {
        const source = remaining[0];
        const bt = await ui.confirm(
            t("menus.moveOneConfirmation", { name: source.title, target: target.title }),
            { title: t("menus.move"), buttons: [DialogButton.move, DialogButton.cancel] },
        );
        if (bt !== DialogButton.move) return false;

        try {
            const newPath = await resolveNewChild(provider, targetPath, source.title);
            await provider.rename(source.href, newPath);
        } catch (err) {
            ui.notify(errMessage(err, t("menus.failedToMove")), "warning");
            return false;
        }
    } else {
        return false;
    }

    return true;
}

/**
 * Move N absolute-path items into `target` (file providers only). Returns false when the
 * caller should skip its refresh — nothing was attempted (all no-ops, an illegal
 * folder-into-itself move, or a cancelled confirm).
 */
async function moveFilesInto(
    provider: ITreeProvider,
    items: ILink[],
    target: DropTarget,
): Promise<boolean> {
    const targetPath = target.path;

    // Prune again rather than trusting the sender: a drag from a tree arrives pruned
    // (dragItemsFor), but a cross-window drop is a raw payload.
    const targets = pruneNestedItems(items);
    // Sources already sitting in the target folder are pure no-ops — skip them silently
    // (planCopy marks them too, but filtering here keeps a drop onto the own folder without a message).
    const moving = targets.filter((i) => !isAlreadyInFolder(i.href, targetPath));
    if (!moving.length) return false;

    const result = await transferLocalFiles({
        provider,
        sources: moving.map((i) => i.href),
        targetDir: targetPath,
        wording: "items",
        report: "moved",
        intoItself: (name) => t("menus.cannotMoveFolderIntoItself", { name }),
        ask: async (count) => {
            const bt = await ui.confirm(
                count === 1 && moving.length === 1
                    ? t("menus.moveOneConfirmation", { name: moving[0].title, target: target.title })
                    : t("menus.moveManyConfirmation", { count, target: target.title } as never),
                { title: t("menus.move"), buttons: [DialogButton.move, DialogButton.cancel] },
            );
            return bt === DialogButton.move ? true : undefined;
        },
    });
    return result !== undefined;
}

/** Import dropped file-like items (IFileLink) into `targetCategory`. Confirms before
 *  overwriting same-named files. Returns true when the caller should re-list. */
export async function importFilesInto(
    provider: ITreeProvider,
    items: IFileLink[],
    targetCategory: string,
): Promise<boolean> {
    if (!provider.writable || !provider.importFiles || !items.length) return false;

    // Only file-backed providers (those with fs rename) overwrite a same-named file. Catalog providers
    // (link collections) dedupe by href inside importFiles, so skip the title-based overwrite prompt.
    if (provider.rename
        && !await confirmOverwriteClashes(provider, targetCategory, items.map((i) => i.name), "files")) return false;

    try {
        await provider.importFiles(items, targetCategory);
    } catch (err) {
        ui.notify(errMessage(err, t("menus.failedToImportFiles")), "warning");
        return false;
    }
    return true;
}

/** OS-file drop into a file-backed folder. Real files (with a path) get a Move / Copy /
 *  Cancel choice; byte-only items (e.g. a Mneme doc dragged in) can't be "moved", so they
 *  fall back to the plain byte import. File providers only — non-file providers route
 *  straight to `importFilesInto`. Returns true when the caller should re-list. */
export async function dropOsFilesInto(
    provider: ITreeProvider,
    droppedItems: IFileLink[],
    target: DropTarget,
): Promise<boolean> {
    if (!provider.writable || !treeActionPolicy(provider).localFilesystem) return false;

    const targetDir = target.path;
    const items = itemsToBring(droppedItems, (item) => !!item.filePath && isAlreadyInFolder(item.filePath, targetDir));
    if (!items.length) return false;
    const paths = items.map((i) => i.filePath).filter((p): p is string => !!p);
    const allRealFiles = paths.length > 0 && paths.length === items.length;

    // Byte-only content can't be relocated — keep the existing import (copy/write).
    if (!allRealFiles) {
        return importFilesInto(provider, items, targetDir);
    }

    let cancelled = false;
    await transferLocalFiles({
        provider,
        sources: paths,
        targetDir,
        wording: "files",
        report: (move) => move ? "moved" : "copied",
        ask: async (count) => {
            const bt = await ui.confirm(count === 1 && items.length === 1
                ? t("menus.moveOrCopyOneConfirmation", { name: items[0].name, target: target.title })
                : t("menus.moveOrCopyManyConfirmation", { count, target: target.title } as never), {
                title: t("menus.moveOrCopy"),
                buttons: [DialogButton.move, DialogButton.copy, DialogButton.cancel],
            });
            if (bt === DialogButton.move) return true;
            if (bt === DialogButton.copy) return false;
            cancelled = true;
            return undefined;
        },
    });
    return !cancelled;
}

/** Import dragged links into `targetCategory` (catalog providers). True when the caller should re-list. */
export async function importLinksInto(provider: ITreeProvider, items: ILink[], targetCategory: string): Promise<boolean> {
    if (!provider.importLinks || !items.length) return false;
    try {
        await provider.importLinks(items, targetCategory);
    } catch (err) {
        ui.notify(errMessage(err, t("menus.failedToImportLinks")), "warning");
        return false;
    }
    return true;
}
