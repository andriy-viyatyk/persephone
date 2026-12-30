import type { ProviderTreeLinkKind } from "../../../ipc/module-service-channels";
import type { TrashOutcome } from "../../../ipc/contracts/files";
import type { ILink, ITreeProvider, ITreeProviderItem, ITreeStat } from "../../api/types/io.tree";
import { POSIX_PATH_SEMANTICS, type TreePathSemantics } from "./tree-path-semantics";

export type TransferNodeKind = ProviderTreeLinkKind;
export type TreeDeletionMode = "recursive" | "empty-only";

export interface TransferEntry {
    link: ILink;
    path: string;
    name: string;
    kind: TransferNodeKind;
    size?: number;
}

/** Explicit, strict operations required by safe cross-tree transfers. */
export interface TreeTransferCapability {
    sourceKind: "local" | "board";
    sourceIdentity: string;
    backingStoreKey: string;
    /** Recheck the provider's current owner and service before an operation. */
    assertAvailable(): Promise<void>;
    /** Create a page-independent source for a clipboard snapshot. */
    createClipboardSource?(): ITreeProvider;
    pathForLink(link: ILink): string;
    joinChild(folderPath: string, name: string): string;
    validateName(name: string): void;
    listChildren(folderPath: string): Promise<TransferEntry[]>;
    stat(path: string): Promise<{ stat: ITreeStat; kind: TransferNodeKind }>;
    resolveContentHref(path: string): Promise<string>;
    isInside(parentPath: string, childPath: string): boolean | undefined;
    deletionMode(entry: TransferEntry): TreeDeletionMode | undefined;
    deleteEntry(entry: TransferEntry): Promise<void>;
}

export function treeTransferCapability(provider: ITreeProvider): TreeTransferCapability | undefined {
    const candidate = provider as ITreeProvider & { transfer?: TreeTransferCapability };
    return candidate.transfer;
}

/** Copying or moving `item` into `folderPath` of `target` would write it onto itself: same storage, same path. */
export function isTransferOntoItself(source: ITreeProvider, item: ILink, target: ITreeProvider, folderPath: string): boolean {
    const from = treeTransferCapability(source);
    const to = treeTransferCapability(target);
    if (!from || !to || from.backingStoreKey !== to.backingStoreKey) return false;
    try {
        return treePathSemantics(target).same(from.pathForLink(item), to.joinChild(folderPath, item.title));
    } catch {
        return false; // an item or a name the provider refuses is reported by the transfer itself
    }
}

/** A tree whose items can go to the Recycle Bin / Trash. `deleteItem` of the same tree still removes now. */
export interface TreeTrashCapability {
    moveToTrash(href: string): Promise<TrashOutcome>;
}

export function treeTrashCapability(provider: ITreeProvider): TreeTrashCapability | undefined {
    return (provider as ITreeProvider & { trash?: TreeTrashCapability }).trash;
}

/** Cheap metadata for one file, requested on hover; undefined means unavailable. */
export interface TreeFileDetailsCapability {
    read(href: string): Promise<{ size: number; mtime: Date } | undefined>;
}

export function treeFileDetailsCapability(provider: ITreeProvider): TreeFileDetailsCapability | undefined {
    return (provider as ITreeProvider & { fileDetails?: TreeFileDetailsCapability }).fileDetails;
}

/** A tree whose items are links, not files: operations take the item, because two links can share an href. */
export interface TreeLinkCapability {
    deleteLink(item: ILink): Promise<void>;
    moveLinks(items: ILink[], category: string): Promise<void>;
}

export function treeLinkCapability(provider: ITreeProvider): TreeLinkCapability | undefined {
    return (provider as ITreeProvider & { links?: TreeLinkCapability }).links;
}

/** What a drag from this tree carries. Ask at drag and drop time: a collection's file can change. */
export function treeDragSourceId(provider: ITreeProvider): string {
    return (provider as ITreeProvider & { dragSourceId?: string }).dragSourceId ?? provider.sourceUrl;
}

export type ClassifiedTreeWatchBatch =
    | { relist: Array<{ href: string; changedPaths?: string[] }> }
    | { rebuild: true };

/** A provider that signals changes and optionally supplies a classified watch batch. */
export interface WatchableTreeProvider extends ITreeProvider {
    watch(callback: (batch?: ClassifiedTreeWatchBatch) => void): () => void;
}

/** A provider that can list one directory strictly for incremental watch updates. */
export interface IncrementalTreeProvider extends ITreeProvider {
    listIncremental(dirPath: string): Promise<ITreeProviderItem[]>;
}

/** A tree provider with independent subscriptions for listed directory folders. */
export interface FolderWatchableTreeProvider extends ITreeProvider {
    watchFolder(href: string, path: string, callback: (batch: ClassifiedTreeWatchBatch) => void): () => void;
}

export function isFolderWatchable(provider: ITreeProvider): provider is FolderWatchableTreeProvider {
    return "watchFolder" in provider && typeof provider.watchFolder === "function";
}

export function isWatchable(provider: ITreeProvider): provider is WatchableTreeProvider {
    return "watch" in provider && typeof provider.watch === "function";
}

/** Subscribe to changes of one folder. A per-folder watch wins over a whole-tree watch so a provider that offers both is
 *  never subscribed twice; `path` doubles as the batch's href key (only the Explorer tree interprets batches). */
export function watchTreeFolder(provider: ITreeProvider, path: string, callback: () => void): (() => void) | undefined {
    if (isFolderWatchable(provider)) return provider.watchFolder(path, path, callback);
    if (isWatchable(provider)) return provider.watch(callback);
    return undefined;
}

export function isIncremental(provider: ITreeProvider): provider is IncrementalTreeProvider {
    return "listIncremental" in provider && typeof provider.listIncremental === "function";
}

/** Path semantics a provider declares (`pathSemantics`); providers without one use `/` paths and opaque hrefs. */
export function treePathSemantics(provider: ITreeProvider): TreePathSemantics {
    return (provider as ITreeProvider & { pathSemantics?: TreePathSemantics }).pathSemantics ?? POSIX_PATH_SEMANTICS;
}

/** Every "can this tree copy / cut / paste / delete / ...?" answer, computed from the provider's declared members. */
export interface TreeActionPolicy {
    readonly pathSemantics: TreePathSemantics;
    /** Hrefs are absolute OS paths: OS clipboard / drag-out / local fast paths / search / open-with / terminal. */
    readonly localFilesystem: boolean;
    readonly clipboard: "os-paths" | "snapshot" | "none";
    readonly canCopy: boolean;
    /** A snapshot clipboard refuses the root. */
    readonly canCopyRoot: boolean;
    /** Non-root cut; never offered on the root. */
    readonly canCut: boolean;
    readonly canPaste: boolean;
    /** The provider supplies a live clipboard source (`transfer.createClipboardSource`). */
    readonly canDownload: boolean;
    readonly canDelete: boolean;
    /** Delete is offered for this item: a link tree deletes links, never a category. */
    canDeleteItem(item: Pick<ILink, "isDirectory">): boolean;
    /** What the Delete action does: move to the Recycle Bin / Trash, or remove through `deleteItem`. */
    readonly deleteMode: "trash" | "direct";
    readonly canRename: boolean;
    readonly canCreateFile: boolean;
    readonly canCreateFolder: boolean;
    /** The `desktop.fileDragOut` platform feature stays at the call site. */
    readonly osDrag: boolean;
    readonly multiSelect: boolean;
    readonly acceptsFileDrop: boolean;
    readonly acceptsFolderPageDrop: boolean;
    readonly reveal: "by-path" | "loaded-only";
}

/**
 * Computed per call, never cached: `writable` and `transfer` are dynamic on board providers.
 * Callers compute it once at the top of one user action and use the local value.
 */
export function treeActionPolicy(provider: ITreeProvider): TreeActionPolicy {
    const pathSemantics = treePathSemantics(provider);
    const transfer = treeTransferCapability(provider);
    const localFilesystem = pathSemantics.kind === "local";
    const clipboard: TreeActionPolicy["clipboard"] = localFilesystem
        ? "os-paths"
        : transfer?.createClipboardSource ? "snapshot" : "none";
    const writable = !!provider.writable;
    const canDelete = writable && !!provider.deleteItem;
    const links = treeLinkCapability(provider);
    return {
        pathSemantics,
        localFilesystem,
        clipboard,
        canCopy: clipboard !== "none",
        canCopyRoot: localFilesystem,
        canCut: localFilesystem || (clipboard === "snapshot" && canDelete),
        canPaste: localFilesystem || (clipboard === "snapshot" && writable),
        canDownload: !!transfer?.createClipboardSource,
        canDelete,
        canDeleteItem: (item) => canDelete && !(links && item.isDirectory),
        deleteMode: treeTrashCapability(provider) ? "trash" : "direct",
        canRename: writable && !!provider.rename,
        canCreateFile: writable && !!provider.addItem && !links,
        canCreateFolder: writable && !!provider.mkdir,
        osDrag: localFilesystem,
        multiSelect: clipboard !== "none",
        acceptsFileDrop: writable && (!!provider.importFiles || !!transfer),
        acceptsFolderPageDrop: writable && (localFilesystem || !!transfer),
        reveal: localFilesystem ? "by-path" : "loaded-only",
    };
}
