import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import type { MenuItem } from "../../uikit/Menu";
import { isUrlOrCurl } from "../../content/link-utils";
import { toClipboard } from "../../api/clipboard";
import {
    CopyIcon,
    CutIcon,
    DeleteIcon,
    FolderOpenIcon,
    NewFileIcon,
    NewFolderIcon,
    PasteIcon,
    RenameIcon,
    TerminalIcon,
    DownloadIcon,
} from "../../theme/icons";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import { t } from "../../../shared/i18n/t";
import { getPlatformFeature } from "../../../shared/platform-features";

export interface ItemMenuActions {
    createFile(directory: string): void;
    createFolder(directory: string): void;
    paste(directory: string): void;
    rename(item: ITreeProviderItem): void;
    deleteItem(item: ITreeProviderItem): void;
    copyItems(items: ITreeProviderItem[], cut: boolean): void;
    downloadItems(items: ITreeProviderItem[]): void;
}

/**
 * The four "change what is on disk" actions, as one group placed directly after the
 * clipboard group. File and folder rows build it from here so the two menus agree: before
 * this, folders opened with New File / New Folder and kept Rename / Delete near the bottom,
 * while files got New File / New Folder appended last of all by the background handler.
 *
 * `directory` is where New File / New Folder create — the folder itself for a folder row,
 * the file's parent for a file row. Rename and Delete are suppressed for a tree root, which
 * owns neither operation.
 */
function pushEditGroup(
    items: MenuItem[],
    options: {
        provider: ITreeProvider;
        item: ITreeProviderItem;
        directory: string;
        actions: Pick<ItemMenuActions, "createFile" | "createFolder" | "rename" | "deleteItem">;
        allowRenameDelete: boolean;
    },
): void {
    const { provider, item, directory, actions, allowRenameDelete } = options;
    const policy = treeActionPolicy(provider);
    const startIndex = items.length;

    if (allowRenameDelete && policy.canRename) {
        items.push({
            id: "rename",
            label: t("menus.renameAction"),
            icon: RenameIcon.createElement(),
            onClick: () => actions.rename(item),
        });
    }
    if (allowRenameDelete && policy.canDelete) {
        items.push({
            id: "delete",
            label: t("menus.delete"),
            icon: DeleteIcon.createElement(),
            onClick: () => actions.deleteItem(item),
        });
    }
    if (policy.canCreateFile) items.push({
        id: "new-file", label: t("menus.newFileAction"), icon: NewFileIcon.createElement(),
        onClick: () => actions.createFile(directory),
    });
    if (policy.canCreateFolder) items.push({
        id: "new-folder", label: t("menus.newFolderAction"), icon: NewFolderIcon.createElement(),
        onClick: () => actions.createFolder(directory),
    });

    // Whichever of the four survived the provider's capabilities opens the group.
    const first = items[startIndex];
    if (first && startIndex > 0) first.startGroup = true;
}

export function getFileMenuItems(
    provider: ITreeProvider,
    item: ITreeProviderItem,
    actions: ItemMenuActions,
    /** The file's parent — what Paste and New File / New Folder target, as Ctrl+V does. */
    directory: string,
): MenuItem[] {
    const policy = treeActionPolicy(provider);
    const isUrl = !policy.localFilesystem || isUrlOrCurl(item.href);
    const items: MenuItem[] = [{
        id: isUrl ? "copy-href" : "copy-path",
        label: isUrl ? t("menus.copyHref") : t("menus.copyPath"),
        icon: CopyIcon.createElement(),
        onClick: () => toClipboard(item.href),
    }];

    if (policy.canCopy) {
        const isRoot = false;
        if (!isRoot && policy.canCut) items.push({
            startGroup: true,
            id: "cut",
            label: t("menus.cut"),
            icon: CutIcon.createElement(),
            onClick: () => actions.copyItems([item], true),
        });
        items.push(
            {
                startGroup: true,
                id: "copy",
                label: t("menus.copy"),
                icon: CopyIcon.createElement(),
                onClick: () => actions.copyItems([item], false),
            },
        );
        // Paste belongs with Cut/Copy, as it already does on a folder row. The background
        // handler that used to contribute it appends after every other layer, which stranded
        // it at the bottom of the menu next to Inspect.
        if (policy.canPaste) items.push({
            id: "paste",
            label: t("menus.paste"),
            icon: PasteIcon.createElement(),
            onClick: () => actions.paste(directory),
        });
    }

    if (policy.canDownload) items.push({
        startGroup: true,
        id: "download-to",
        label: t("menus.downloadTo"),
        icon: DownloadIcon.createElement(),
        onClick: () => actions.downloadItems([item]),
    });

    pushEditGroup(items, { provider, item, directory, actions, allowRenameDelete: true });
    return items;
}

export interface FolderMenuOptions {
    provider: ITreeProvider;
    item: ITreeProviderItem;
    /** Provider list/create path for this folder, which differs from href for archive trees. */
    directory: string;
    isRoot?: boolean;
    onOpen?: () => void;
    actions: ItemMenuActions;
}

export function getFolderMenuItems(options: FolderMenuOptions): MenuItem[] {
    const { provider, item, directory, isRoot = false, onOpen, actions } = options;
    const items: MenuItem[] = [];

    if (onOpen) {
        items.push({ id: "open", label: t("common.open"), icon: FolderOpenIcon.createElement(), onClick: onOpen });
    }

    const policy = treeActionPolicy(provider);
    const isUrl = !policy.localFilesystem || isUrlOrCurl(item.href);
    if (!(!policy.localFilesystem && isRoot && !isUrl)) items.push({
        startGroup: items.length > 0,
        id: isUrl ? "copy-href" : "copy-path",
        label: isUrl ? t("menus.copyHref") : t("menus.copyPath"),
        icon: CopyIcon.createElement(),
        onClick: () => toClipboard(item.href),
    });

    if (policy.canCopy) {
        if (!isRoot && policy.canCut) {
            items.push({
                startGroup: true,
                id: "cut",
                label: t("menus.cut"),
                icon: CutIcon.createElement(),
                onClick: () => actions.copyItems([item], true),
            });
        }
        if (policy.canCopy && (!isRoot || policy.canCopyRoot)) items.push(
            {
                startGroup: isRoot,
                id: "copy",
                label: t("menus.copy"),
                icon: CopyIcon.createElement(),
                onClick: () => actions.copyItems([item], false),
            },
        );
        if (policy.canPaste) items.push(
            {
                startGroup: isRoot || !policy.canCut,
                id: "paste",
                label: t("menus.paste"),
                icon: PasteIcon.createElement(),
                onClick: () => actions.paste(directory),
            },
        );
    }

    if (!isRoot && policy.canDownload) items.push({
        startGroup: true,
        id: "download-to",
        label: t("menus.downloadTo"),
        icon: DownloadIcon.createElement(),
        onClick: () => actions.downloadItems([item]),
    });

    pushEditGroup(items, { provider, item, directory, actions, allowRenameDelete: !isRoot });

    if (policy.localFilesystem && getPlatformFeature("terminal.launch").available) {
        items.push({
            startGroup: true,
            id: "open-terminal-here",
            label: t("shell.openTerminalHere"),
            icon: TerminalIcon.createElement(),
            onClick: async () => {
                const { openTerminalAt } = await import("../../api/terminal");
                openTerminalAt(item.href);
            },
        });
    }
    return items;
}

export function getBackgroundMenuItems(
    provider: ITreeProvider,
    directory: string,
    actions: Pick<ItemMenuActions, "createFile" | "createFolder" | "paste">,
): MenuItem[] {
    const policy = treeActionPolicy(provider);
    const items: MenuItem[] = [];
    if (policy.canCreateFile || policy.canCreateFolder) {
        if (policy.canCreateFile) items.push({
            id: "new-file", label: t("menus.newFileAction"), icon: NewFileIcon.createElement(),
            onClick: () => actions.createFile(directory),
        });
        if (policy.canCreateFolder) items.push({
            id: "new-folder", label: t("menus.newFolderAction"), icon: NewFolderIcon.createElement(),
            onClick: () => actions.createFolder(directory),
        });
    }
    if (policy.canPaste) {
        items.push({
            startGroup: items.length > 0,
            id: "paste",
            label: t("menus.paste"),
            icon: PasteIcon.createElement(),
            onClick: () => actions.paste(directory),
        });
    }
    return items;
}
