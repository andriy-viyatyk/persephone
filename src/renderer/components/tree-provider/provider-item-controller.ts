import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { app } from "../../api/app";
import { ContextMenuEvent } from "../../api/events/events";
import { api } from "../../../ipc/renderer/api";
import { getPlatformFeature } from "../../../shared/platform-features";
import { treeActionPolicy, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { schemeOf } from "../../content/scheme-registry";
import type { MenuItem } from "../../core/events/context-menu";
import { copyPathsToOsClipboard } from "./os-clipboard";
import {
    createNewFile,
    createNewFolder,
    pasteIntoDir,
    renameItem,
    type ItemCrudContext,
} from "./item-crud-actions";
import {
    getBackgroundMenuItems,
    getFileMenuItems,
    getFolderMenuItems,
    type ItemMenuActions,
} from "./item-menus";
import { hrefKey, sameHref } from "./href-utils";
import { buildMultiItemMenuItems, pruneProviderItems } from "./plural-actions";
import { deleteItemAction, deleteItemsBatch } from "./delete-actions";
import { writeBoardTreeClipboard } from "./tree-clipboard";
import { downloadBoardTreeItems } from "./tree-download-actions";
import { errMessage } from "../../../shared/utils";
import type { TraitDragPayload } from "../../core/traits";
import {
    executeTraitDropAction,
    resolveTraitDrop,
    type TraitDropRequest,
    type TreeDropTarget,
} from "./drop-dispatch";
import { treeDropMode } from "./tree-drop-mode";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";

export interface ProviderItemControllerOptions {
    provider(): ITreeProvider;
    getItemPath(item: ITreeProviderItem): string;
    refresh(): Promise<void>;
    getSelectedItems(): ITreeProviderItem[];
    isMultiSelect(): boolean;
    setOutsideRightClickSelection(item: ITreeProviderItem): void;
    clearSelection(): void;
    resolvePasteTarget(item?: ITreeProviderItem): string;
    resolveFileDirectory(item: ITreeProviderItem): string;
    resolveFolderDirectory(item: ITreeProviderItem): string;
    isRoot(item: ITreeProviderItem): boolean;
    onOpenFolder?(item: ITreeProviderItem): void;
    onContextMenu?(
        event: ContextMenuEvent<ITreeProviderItem>,
        selection: ITreeProviderItem[],
    ): void;
    canStartOsDrag(item: ITreeProviderItem): boolean;
    excludeRootFromDrag: boolean;
    /** Where a drop on `item` lands (the host's target rule). */
    resolveDropTarget(item: ITreeProviderItem | null): TreeDropTarget;
    allowLinkImport: boolean;
}

/** Composes provider-item actions while leaving selection and targeting policy to each host. */
export class ProviderItemController {
    constructor(private readonly options: ProviderItemControllerOptions) {}

    static isEditableTarget(event: KeyboardEvent): boolean {
        const target = event.target as HTMLElement | null;
        return !!target && (
            target.tagName === "INPUT"
            || target.tagName === "TEXTAREA"
            || target.isContentEditable
        );
    }

    private get crudContext(): ItemCrudContext {
        return {
            provider: this.options.provider(),
            getItemPath: this.options.getItemPath,
            refresh: this.options.refresh,
        };
    }

    private readonly menuActions: ItemMenuActions = {
        createFile: (directory) => { void createNewFile(this.crudContext, directory); },
        createFolder: (directory) => { void createNewFolder(this.crudContext, directory); },
        paste: (directory) => { void this.paste(directory); },
        copyItems: (items, cut) => { void this.copyItemsToClipboard(items, cut); },
        downloadItems: (items) => { void downloadBoardTreeItems(this.options.provider(), items); },
        rename: (item) => { void this.renameItem(item); },
        deleteItem: (item) => { void this.deleteItem(item); },
    };

    paste = async (directory = this.options.resolvePasteTarget()): Promise<void> => {
        if (!treeActionPolicy(this.options.provider()).canPaste) return;
        await pasteIntoDir(this.crudContext, directory);
    };

    renameItem = (item: ITreeProviderItem): Promise<void> =>
        renameItem(this.crudContext, item);

    deleteItem = (item: ITreeProviderItem): Promise<void> =>
        deleteItemAction(this.crudContext, item);

    deleteItems = async (items: ITreeProviderItem[]): Promise<void> => {
        const outcome = await deleteItemsBatch(
            this.options.provider(),
            items,
            this.deleteItem,
        );
        if (outcome !== "batch") return;
        this.options.clearSelection();
        await this.options.refresh();
    };

    copyItemsToClipboard = async (items: ITreeProviderItem[], cut: boolean): Promise<void> => {
        const provider = this.options.provider();
        let targets: ITreeProviderItem[];
        try {
            targets = pruneProviderItems(provider, items);
        } catch (error: unknown) {
            ui.notify(errMessage(error, t("menus.treeClipboardSourceUnavailable")), "warning");
            return;
        }
        const hasRoot = targets.some((item) => sameHref(item.href, provider.rootPath));
        if (cut && hasRoot) return;
        const policy = treeActionPolicy(provider);
        if (policy.clipboard === "os-paths") {
            await copyPathsToOsClipboard(targets.map((item) => item.href), cut);
            return;
        }
        if (policy.clipboard !== "snapshot") return;
        if (hasRoot) {
            ui.notify(t("menus.treeClipboardRootUnsupported"), "warning");
            return;
        }
        if (cut && !policy.canCut) {
            ui.notify(t("menus.treeClipboardCutUnavailable"), "warning");
            return;
        }
        try {
            await writeBoardTreeClipboard(provider, targets, cut, this);
        } catch (error: unknown) {
            ui.notify(errMessage(error, cut ? t("menus.treeClipboardCutUnavailable") : t("menus.failedPutManyOnClipboard")), "warning");
        }
    };

    refreshClipboardSource = async (identity: string): Promise<void> => {
        const provider = this.options.provider();
        if (treeTransferCapability(provider)?.sourceIdentity !== identity) return;
        await this.options.refresh();
    };

    /** The root row's href is the provider's bare `rootPath`. For a non-local tree (board, Mneme)
     *  that path would look like a disk path to link-menu handlers, which then offer OS actions
     *  (Show in File Explorer, Open in New Tab). Hand them the tree's own scheme-qualified identity. */
    private linkMenuTarget(item: ITreeProviderItem): ITreeProviderItem {
        const provider = this.options.provider();
        if (!this.options.isRoot(item) || treeActionPolicy(provider).localFilesystem) return item;
        const scheme = schemeOf(provider.sourceUrl);
        return scheme && scheme.length > 1 ? { ...item, href: provider.sourceUrl } : item;
    }

    onItemContextMenu = (item: ITreeProviderItem, event: MouseEvent): void => {
        this.options.setOutsideRightClickSelection(item);
        const contextEvent = ContextMenuEvent.fromNativeEvent(
            event,
            "tree-provider-item",
        ) as ContextMenuEvent<ITreeProviderItem>;
        contextEvent.target = this.linkMenuTarget(item);

        const multi = this.multiTargets(item);
        contextEvent.items.push(...(multi
            ? this.multiMenuItems(multi)
            : item.isDirectory
                ? getFolderMenuItems({
                    provider: this.options.provider(),
                    item,
                    directory: this.options.resolveFolderDirectory(item),
                    isRoot: this.options.isRoot(item),
                    onOpen: this.options.onOpenFolder ? () => this.options.onOpenFolder?.(item) : undefined,
                    actions: this.menuActions,
                })
                : getFileMenuItems(
                    this.options.provider(),
                    item,
                    this.menuActions,
                    this.options.resolveFileDirectory(item),
                )));

        event.contextMenuPromise = (async () => {
            const result = await app.events.linkContextMenu.sendAsync(contextEvent);
            this.options.onContextMenu?.(contextEvent, multi ?? [item]);
            return result;
        })();
    };

    onBackgroundContextMenu = (event: MouseEvent): void => {
        if (event.contextMenuEvent?.target) return;
        const items = getBackgroundMenuItems(
            this.options.provider(),
            this.options.resolvePasteTarget(),
            this.menuActions,
        );
        if (!items.length) return;
        const contextEvent = ContextMenuEvent.fromNativeEvent(event, "tree-provider-background");
        contextEvent.items.push(...items);
    };

    dragItemsFor = (item: ITreeProviderItem): ITreeProviderItem[] => {
        const selected = this.options.getSelectedItems();
        const isSelected = selected.some((selectedItem) => hrefKey(selectedItem.href) === hrefKey(item.href));
        const items = this.options.isMultiSelect() && selected.length > 1 && isSelected
            ? selected
            : [item];
        const targets = this.prunedOrAll(items);
        return this.options.excludeRootFromDrag
            ? targets.filter((target) => !sameHref(target.href, this.options.provider().rootPath))
            : targets;
    };

    handleOsDragStart = (item: ITreeProviderItem, event: DragEvent): boolean => {
        // A drag something else already cancelled must not become an OS drag. Automation cancels
        // the drag it causes in the app window, because the OS drag loop would block the main
        // process until a real mouse button is released (see guardNativeDragStart in automation/mouse.ts).
        if (event.defaultPrevented) return false;
        const provider = this.options.provider();
        if (!getPlatformFeature("desktop.fileDragOut").available ||
            !treeActionPolicy(provider).osDrag || !this.options.canStartOsDrag(item)) return false;
        const paths = this.dragItemsFor(item).map((target) => target.href);
        if (!paths.length) return false;
        event.preventDefault();
        void api.startOsFileDrag(paths);
        return true;
    };

    private dropRequest(target: TreeDropTarget): TraitDropRequest {
        return {
            targetHref: target.guardHref,
            targetListPath: target.target.path,
            allowLinkImport: this.options.allowLinkImport,
        };
    }

    canDrop = (item: ITreeProviderItem | null, payload: TraitDragPayload): boolean => {
        const provider = this.options.provider();
        if (!provider.writable) return false;
        const { move, copy } = resolveTraitDrop(provider, payload, this.dropRequest(this.options.resolveDropTarget(item)));
        return !!move || !!copy;
    };

    drop = async (item: ITreeProviderItem | null, payload: TraitDragPayload, event: DragEvent): Promise<void> => {
        const provider = this.options.provider();
        const target = this.options.resolveDropTarget(item);
        const resolution = resolveTraitDrop(provider, payload, this.dropRequest(target));
        const mode = treeDropMode(resolution.sameSource, event);
        const action = mode === "copy" ? resolution.copy : resolution.move;
        if (!action) return;
        // One rule for both hosts: an executed action always re-lists, whatever it returned or
        // threw (a cancelled or partly failed transfer may already have changed the target).
        try {
            await executeTraitDropAction(action, { provider, target, mode });
        } finally {
            if (action.kind !== "transfer-source-unavailable") await this.options.refresh();
        }
    };

    /** A menu or a drag keeps the whole set when containment is unknown. */
    private prunedOrAll(items: ITreeProviderItem[]): ITreeProviderItem[] {
        try {
            return pruneProviderItems(this.options.provider(), items);
        } catch {
            return items;
        }
    }

    private multiTargets(item: ITreeProviderItem): ITreeProviderItem[] | null {
        if (!this.options.isMultiSelect()) return null;
        const selected = this.options.getSelectedItems();
        if (selected.length < 2) return null;
        if (!selected.some((selectedItem) => hrefKey(selectedItem.href) === hrefKey(item.href))) return null;
        const targets = this.prunedOrAll(selected);
        return targets.length > 1 ? targets : null;
    }

    private multiMenuItems(items: ITreeProviderItem[]): MenuItem[] {
        return buildMultiItemMenuItems(
            this.options.provider(),
            items,
            () => this.deleteItems(items),
            (selected, cut) => { void this.copyItemsToClipboard(selected as ITreeProviderItem[], cut); },
            (selected) => { void downloadBoardTreeItems(this.options.provider(), selected as ITreeProviderItem[]); },
        );
    }
}
