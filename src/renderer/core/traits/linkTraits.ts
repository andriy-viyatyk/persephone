import type { ILink } from "../../api/types/io.tree";
import { TraitKey } from "./traits";

/** The icon of a saved link to a folder. In a link tree only a category is a directory. */
export const FOLDER_LINK_ICON = "folder";

/** The target of the item is a folder: a directory, or a saved link to one. */
export function pointsToFolder(item: Pick<ILink, "isDirectory" | "icon">): boolean {
    return item.isDirectory || item.icon === FOLDER_LINK_ICON;
}

// ── Trait interface ──────────────────────────────────────────────────────────

/** Trait for data that can be represented as ILink items. */
export interface LinkTrait {
    /** Get the draggable ILink items from the source data. */
    getItems(data: unknown): ILink[];
    /** Optional source identifier for same-source detection. */
    getSourceId?(data: unknown): string | undefined;
    /** Optional opaque, in-document token for resolving a live source provider. */
    getTreeDragToken?(data: unknown): string | undefined;
}

/** Trait key for link data. */
export const LINK = new TraitKey<LinkTrait>("Link");

/** Data shape for ILink drag payload. */
export interface LinkDragData {
    items: ILink[];
    sourceId?: string;
    treeDragToken?: string;
}
