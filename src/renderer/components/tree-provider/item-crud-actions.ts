import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { errMessage } from "../../../shared/utils";
import { pasteTreeClipboardInto, reportTreePasteFailure } from "./tree-paste-actions";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";
import { showInputDialog } from "../../api/dialogs/InputDialog";
import { resolveNewChild } from "./tree-provider-path";
import { treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";

export interface ItemCrudContext {
    provider: ITreeProvider;
    /** Converts an item into the path expected by provider.rename/list operations. */
    getItemPath(item: ITreeProviderItem): string;
    refresh(): Promise<void>;
}

/** Paste OS clipboard files into a directory and refresh after a successful operation. */
export async function pasteIntoDir(context: ItemCrudContext, directory: string): Promise<void> {
    try {
        if (await pasteTreeClipboardInto(context.provider, directory)) await context.refresh();
    } catch (error: unknown) {
        reportTreePasteFailure(error);
    }
}

/** A tree with a transfer capability addresses a not-yet-listed child by path (a board tree asks
 *  its service for the href); others resolve it through their own link map. */
async function newChildHref(provider: ITreeProvider, path: string): Promise<string> {
    const transfer = treeTransferCapability(provider);
    return transfer ? transfer.resolveContentHref(path) : provider.resolveLink(path);
}

/** Runs a dialog's work; an error without a message gets the action's own. */
async function withFailureMessage(fallback: string, work: () => Promise<void>): Promise<void> {
    try {
        await work();
    } catch (error: unknown) {
        throw new Error(errMessage(error, fallback), { cause: error });
    }
}

export async function createNewFile(context: ItemCrudContext, directory: string): Promise<void> {
    const { provider } = context;
    if (!provider.writable || !provider.addItem) return;

    let changed = false;
    await showInputDialog({
        message: t("menus.enterFileName"),
        title: t("menus.newFile"),
        buttons: [DialogButton.create, DialogButton.cancel],
        submit: {
            button: DialogButton.create,
            run: (value, isOpen) => withFailureMessage(t("menus.failedCreateFile"), async () => {
                const name = value.trim();
                const path = await resolveNewChild(provider, directory, name, { nested: !treeTransferCapability(provider) });
                if (!isOpen()) return; // cancelled while checking
                await provider.addItem?.({
                    href: await newChildHref(provider, path),
                    title: name,
                    category: directory,
                    tags: [],
                    isDirectory: false,
                });
                changed = true;
                if (!isOpen()) void context.refresh(); // cancelled while creating
            }),
        },
    });
    if (changed) await context.refresh();
}

export async function createNewFolder(context: ItemCrudContext, directory: string): Promise<void> {
    const { provider } = context;
    if (!provider.writable || !provider.mkdir) return;

    let changed = false;
    await showInputDialog({
        message: t("menus.enterFolderName"),
        title: t("menus.newFolder"),
        buttons: [DialogButton.create, DialogButton.cancel],
        submit: {
            button: DialogButton.create,
            run: (value, isOpen) => withFailureMessage(t("menus.failedCreateFolder"), async () => {
                const path = await resolveNewChild(provider, directory, value.trim(), { nested: true });
                if (!isOpen()) return;
                await provider.mkdir?.(path);
                changed = true;
                if (!isOpen()) void context.refresh();
            }),
        },
    });
    if (changed) await context.refresh();
}

export async function renameItem(context: ItemCrudContext, item: ITreeProviderItem): Promise<void> {
    const { provider } = context;
    if (!provider.writable || !provider.rename) return;

    let changed = false;
    await showInputDialog({
        message: t("menus.enterNewName"),
        title: item.isDirectory ? t("menus.renameFolder") : t("menus.renameFile"),
        value: item.title,
        buttons: [DialogButton.rename, DialogButton.cancel],
        selectAll: true,
        submit: {
            button: DialogButton.rename,
            run: (value, isOpen) => withFailureMessage(t("menus.failedRename"), async () => {
                // An unchanged name (also one that already ends in a space) just closes.
                if (value === item.title || value.trim() === item.title) return;
                const path = await resolveNewChild(provider, item.category, value.trim(), { renaming: { name: item.title } });
                if (!isOpen()) return;
                await provider.rename?.(context.getItemPath(item), path);
                changed = true;
                if (!isOpen()) void context.refresh();
            }),
        },
    });
    if (changed) await context.refresh();
}
