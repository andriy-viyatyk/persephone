import type { ILink } from "../../api/types/io.tree";
import type { LinkCollection } from "./link-collection";

// Ensure link traits are registered at startup
import "../../api/core-bootstrap";

// =============================================================================
// Link Item
// =============================================================================

/** Link item with required id — used in .link.json collections. */
export interface LinkItem extends ILink {
    id: string;
}

// =============================================================================
// View Modes
// =============================================================================

export type LinkViewMode =
    | "list"
    | "tiles-landscape"
    | "tiles-landscape-big"
    | "tiles-portrait"
    | "tiles-portrait-big";

// =============================================================================
// Link Editor Data (root structure)
// =============================================================================

/** Root data structure for .link.json file */
export interface LinkEditorData {
    links: LinkItem[];
    state: {
        /** View mode per category path (empty string = root/all) */
        categoryViewMode?: Record<string, LinkViewMode>;
        /** View mode per tag (empty string = all) */
        tagViewMode?: Record<string, LinkViewMode>;
        /** View mode per hostname (empty string = all) */
        hostnameViewMode?: Record<string, LinkViewMode>;
        /** Ordered array of pinned link IDs */
        pinnedLinks?: string[];
        /** Width of the pinned links panel */
        pinnedPanelWidth?: number;
    };
}


/**
 * Slice of state read by LinkTreeProvider. `LinkEditor` satisfies this
 * shape — its full state type is wider, but only these fields are consumed
 * by the provider.
 */
export interface ILinkSourceSnapshot {
    data: LinkEditorData;
    categories: string[];
    categoriesSize: Record<string, number>;
    tags: string[];
    tagsSize: Record<string, number>;
    hostnames: string[];
    hostnamesSize: Record<string, number>;
}

export interface ILinkSource {
    readonly state: {
        get(): ILinkSourceSnapshot;
        subscribe(listener: () => void): () => void;
        subscribe<R>(listener: (value: R) => void, selector: (state: ILinkSourceSnapshot) => R): () => void;
    };
    readonly collection: LinkCollection;
    /** The identity a drag from this collection carries. */
    readonly dragSourceId: string;
    addLink(link?: Partial<LinkItem>): LinkItem;
    importLinks(
        items: ILink[],
        opts?: { moveExistingToCategory?: string },
    ): Promise<void>;
    getLinkById(id: string): LinkItem | undefined;
    updateLink(id: string, updates: Partial<Omit<LinkItem, "id">>): void;
    deleteLink(id: string, skipConfirm?: boolean): Promise<void>;
    moveLinkToCategory(linkId: string, category: string): void;
    /** Asks first, then moves the category with its subcategories into `to`. */
    moveCategory(from: string, to: string): Promise<void>;
    pinLink(id: string): void;
    unpinLink(id: string): void;
    getPinnedLinks(): LinkItem[];
}

export type LinkSource = import("./LinkEditor").LinkEditor;
