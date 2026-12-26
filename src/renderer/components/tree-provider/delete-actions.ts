// The delete questions and flow of every tree-provider view. A tree with a trash capability moves items to the Recycle
// Bin / Trash and asks a second question before anything is deleted permanently; other trees remove through `deleteItem`.

import type { ILink, ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import type { TrashRefusal } from "../../../ipc/contracts/files";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { treeActionPolicy, treeLinkCapability, treeTrashCapability, type TreeTrashCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { selectPlatformBackend } from "../../../shared/platform-backend";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { fpJoin } from "../../core/utils/file-path";
import { pruneProviderItems } from "./plural-actions";
import { joinTreeChild } from "./tree-path";
import type { ItemCrudContext } from "./item-crud-actions";

const MAX_NAME_LENGTH = 80;
const MAX_LISTED_NAMES = 5;

/** The wording of the platform's bin: "Recycle Bin" on Windows, "Trash" elsewhere. */
interface TrashWording {
    /** Dialog button id; its label is translated. */
    readonly button: string;
    question(title: string): string;
    questionMany(count: number): string;
    couldNotMove(title: string): string;
    couldNotMoveMany(count: number, names: string): string;
}

const recycleBinWording = (): TrashWording => ({
    button: DialogButton.moveToRecycleBin,
    question: title => t("menus.moveToRecycleBinConfirmation", { title }),
    questionMany: count => t("menus.moveItemsToRecycleBinConfirmation", { count }),
    couldNotMove: title => t("menus.couldNotMoveToRecycleBin", { title }),
    couldNotMoveMany: (count, names) => t("menus.itemsCouldNotMoveToRecycleBin", { count, names } as never),
});

const trashWording = (): TrashWording => ({
    button: DialogButton.moveToTrash,
    question: title => t("menus.moveToTrashConfirmation", { title }),
    questionMany: count => t("menus.moveItemsToTrashConfirmation", { count }),
    couldNotMove: title => t("menus.couldNotMoveToTrash", { title }),
    couldNotMoveMany: (count, names) => t("menus.itemsCouldNotMoveToTrash", { count, names } as never),
});

const wording = selectPlatformBackend<TrashWording>("files.trash", {
    win32: recycleBinWording,
    linux: trashWording,
    darwin: trashWording,
});

/** Cuts a long name in the middle, so its start and its extension stay visible. */
function shortName(name: string): string {
    if (name.length <= MAX_NAME_LENGTH) return name;
    const head = Math.ceil((MAX_NAME_LENGTH - 1) / 2);
    return `${name.slice(0, head)}…${name.slice(-(MAX_NAME_LENGTH - 1 - head))}`;
}

function refusalText(reason: TrashRefusal): string {
    const keys: Record<TrashRefusal, Parameters<typeof t>[0]> = {
        "network": "menus.trashReasonNetwork",
        "unsupported-drive": "menus.trashReasonUnsupportedDrive",
        "bin-disabled": "menus.trashReasonBinDisabled",
        "too-large": "menus.trashReasonTooLarge",
        "unsafe-name": "menus.trashReasonUnsafeName",
        "check-failed": "menus.trashReasonCheckFailed",
        "failed": "menus.trashReasonFailed",
    };
    return t(keys[reason]);
}

/** The folder of an item as seen from the tree root. */
function folderInTree(provider: ITreeProvider, item: ILink): string {
    const { category } = item;
    const root = provider.rootPath.replace(/[\\/]+$/, "");
    if (category === root || category === provider.rootPath) return "";
    const separator = category.charAt(root.length);
    return category.startsWith(root) && (separator === "/" || separator === "\\")
        ? category.slice(root.length + 1)
        : category;
}

/** The names a question lists, one per line. A title that occurs twice in `all` is shown with its folder. */
function listedNames(provider: ITreeProvider, items: ILink[], all: ILink[]): string {
    const names = items.slice(0, MAX_LISTED_NAMES).map(item => {
        const folder = all.some(other => other !== item && other.title === item.title)
            ? folderInTree(provider, item)
            : "";
        if (!folder) return shortName(item.title);
        return shortName(treeActionPolicy(provider).localFilesystem
            ? fpJoin(folder, item.title)
            : joinTreeChild(folder, item.title));
    });
    const remaining = items.length - names.length;
    if (remaining > 0) names.push(t("menus.andMoreItems", { count: remaining }));
    return names.join("\n");
}

/** One sentence for several refusals. The warning about a partly removed folder is never left out. */
function sharedRefusalText(reasons: TrashRefusal[]): string {
    if (reasons.every(reason => reason === reasons[0])) return refusalText(reasons[0]);
    const mixed = t("menus.trashReasonMixed");
    return reasons.includes("failed") ? `${mixed} ${refusalText("failed")}` : mixed;
}

async function confirmPermanentDelete(message: string): Promise<boolean> {
    const button = await ui.confirm(
        `${message} ${t("menus.deletePermanentlyQuestion")}`,
        { title: t("menus.deleteConfirmation"), buttons: [DialogButton.deletePermanently, DialogButton.cancel] },
    );
    return button === DialogButton.deletePermanently;
}

async function underProgress<T>(label: string, work: () => Promise<T>): Promise<T> {
    const progress = await ui.createProgress(label);
    return progress.show(work());
}

/** Confirm, then delete one item. */
export async function deleteItemAction(
    context: ItemCrudContext,
    item: ITreeProviderItem,
): Promise<void> {
    const { provider } = context;
    if (!treeActionPolicy(provider).canDeleteItem(item)) return;

    const trash = treeActionPolicy(provider).deleteMode === "trash" ? treeTrashCapability(provider) : undefined;
    try {
        const changed = trash
            ? await trashOne(provider, trash, item)
            : await deleteOneDirectly(provider, item);
        if (!changed) return;
    } catch (error) {
        ui.notify(errMessage(error, t("menus.failedToDelete")), "warning");
        return;
    }
    await context.refresh();
}

async function deleteOneDirectly(provider: ITreeProvider, item: ITreeProviderItem): Promise<boolean> {
    const button = await ui.confirm(
        t("menus.deleteItemConfirmation", { title: item.title }),
        { title: t("menus.deleteConfirmation"), buttons: [DialogButton.delete, DialogButton.cancel] },
    );
    if (button !== DialogButton.delete) return false;
    await removeItem(provider, item);
    return true;
}

/** Permanent removal: by item for a link tree, by href for every other tree. */
async function removeItem(provider: ITreeProvider, item: ILink): Promise<void> {
    const links = treeLinkCapability(provider);
    if (links) await links.deleteLink(item);
    else await provider.deleteItem?.(item.href);
}

/** True when the view must refresh. */
async function trashOne(provider: ITreeProvider, trash: TreeTrashCapability, item: ITreeProviderItem): Promise<boolean> {
    const title = shortName(item.title);
    const move = wording.button;
    const button = await ui.confirm(
        wording.question(title),
        { title: t("menus.deleteConfirmation"), buttons: [move, DialogButton.cancel] },
    );
    if (button !== move) return false;

    const outcome = item.isDirectory
        ? await underProgress(t("menus.deletingProgressTitle"), () => trash.moveToTrash(item.href))
        : await trash.moveToTrash(item.href);
    if (outcome.status === "no-answer") {
        // The OS operation is still pending, so no permanent delete is offered.
        ui.notify(t("menus.trashNoAnswer", { title }), "warning");
        return true;
    }
    if (outcome.status !== "unavailable") return true;
    if (!await confirmPermanentDelete(`${wording.couldNotMove(title)} ${refusalText(outcome.reason)}`)) return false;
    await provider.deleteItem?.(item.href);
    return true;
}

/**
 * What `deleteItemsBatch` did, so the caller knows what still needs doing. The three cases
 * refresh differently, which is why this isn't a boolean:
 *   • `"none"`  — nothing was attempted (no capability, empty set, cancelled confirm). No refresh.
 *   • `"single"` — one item after pruning; `onSingle` ran and owns its own confirm AND refresh.
 *   • `"batch"` — N items processed; the caller should clear its selection and refresh.
 */
export type BatchDeleteOutcome = "none" | "single" | "batch";

/** Runs `remove` over the items under one progress dialog. `remove` reports its own failures by throwing. */
async function forEachWithProgress(items: ILink[], errors: string[], remove: (item: ILink) => Promise<void>): Promise<void> {
    const progress = await ui.createProgress(t("menus.deletingProgressTitle"));
    try {
        await progress.show((async () => {
            let done = 0;
            for (const item of items) {
                progress.label = t("menus.deletingProgress", { done: done + 1, total: items.length, name: item.title });
                try {
                    await remove(item);
                } catch (err) {
                    errors.push(`${shortName(item.title)}: ${errMessage(err, "failed")}`);
                }
                done++;
            }
        })());
    } catch (err) {
        ui.notify(errMessage(err, t("menus.failedToDelete")), "warning");
    }
}

function reportDeleteErrors(errors: string[]): void {
    if (!errors.length) return;
    const shown = errors.slice(0, MAX_LISTED_NAMES).join("\n");
    const remaining = errors.length - MAX_LISTED_NAMES;
    ui.notify(remaining > 0
        ? t("menus.itemsCouldNotBeDeletedWithMore", { errors: shown, count: remaining } as never)
        : t("menus.itemsCouldNotBeDeleted", { errors: shown }), "warning");
}

/** Moves the items to the bin, then asks once about those that cannot go there. */
async function trashMany(provider: ITreeProvider, trash: TreeTrashCapability, targets: ILink[]): Promise<boolean> {
    const move = wording.button;
    const button = await ui.confirm(
        `${wording.questionMany(targets.length)}\n${listedNames(provider, targets, targets)}`,
        { title: t("menus.deleteConfirmation"), buttons: [move, DialogButton.cancel] },
    );
    if (button !== move) return false;

    const errors: string[] = [];
    const refused: { item: ILink; reason: TrashRefusal }[] = [];
    await forEachWithProgress(targets, errors, async item => {
        const outcome = await trash.moveToTrash(item.href);
        if (outcome.status === "unavailable") refused.push({ item, reason: outcome.reason });
        else if (outcome.status === "no-answer") {
            errors.push(t("menus.trashNoAnswer", { title: shortName(item.title) }));
        }
    });

    if (refused.length) {
        const names = listedNames(provider, refused.map(entry => entry.item), targets);
        const message = `${wording.couldNotMoveMany(refused.length, names)}\n${sharedRefusalText(refused.map(entry => entry.reason))}`;
        if (await confirmPermanentDelete(message)) {
            await forEachWithProgress(refused.map(entry => entry.item), errors, async item => {
                await provider.deleteItem?.(item.href);
            });
        }
    }
    reportDeleteErrors(errors);
    return true;
}

async function deleteManyDirectly(provider: ITreeProvider, targets: ILink[]): Promise<boolean> {
    const button = await ui.confirm(
        `${t("menus.deleteItemsConfirmation", { count: targets.length })}\n${listedNames(provider, targets, targets)}`,
        { title: t("menus.deleteConfirmation"), buttons: [DialogButton.delete, DialogButton.cancel] },
    );
    if (button !== DialogButton.delete) return false;

    const errors: string[] = [];
    await forEachWithProgress(targets, errors, item => removeItem(provider, item));
    reportDeleteErrors(errors);
    return true;
}

/**
 * Confirm once, then delete every item. Prunes nested selections first, so a folder plus files
 * inside it deletes the folder only — and the count and names in the confirm are the pruned set.
 *
 * `onSingle` handles the one-item case so each view keeps its own singular confirm wording and
 * its own refresh; nothing changes for the common case.
 */
export async function deleteItemsBatch(
    provider: ITreeProvider,
    items: ILink[],
    onSingle: (item: ILink) => Promise<void>,
): Promise<BatchDeleteOutcome> {
    const policy = treeActionPolicy(provider);
    if (!policy.canDelete || !items.length) return "none";
    if (!items.every((item) => policy.canDeleteItem(item))) return "none";

    let targets: ILink[];
    try {
        targets = pruneProviderItems(provider, items);
    } catch (error) {
        ui.notify(errMessage(error, t("menus.failedToDelete")), "warning");
        return "none";
    }
    if (!targets.length) return "none";
    if (targets.length === 1) {
        await onSingle(targets[0]);
        return "single";
    }

    const trash = policy.deleteMode === "trash" ? treeTrashCapability(provider) : undefined;
    const processed = trash
        ? await trashMany(provider, trash, targets)
        : await deleteManyDirectly(provider, targets);
    return processed ? "batch" : "none";
}
