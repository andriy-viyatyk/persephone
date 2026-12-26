import { TComponentModel } from "../../core/state/model";
import type { PopoverPosition } from "../Popover/PopoverModel";
import type { MenuItem } from "./types";
import { nextActiveIndex } from "../shared/list-navigation";

// =============================================================================
// Constants
// =============================================================================

export const SEARCH_THRESHOLD = 20;
export const ROW_HEIGHT = 26;
export const SUB_MENU_DELAY_MS = 400;
/**
 * Height cap for a menu popover. Only long menus reach it — the language menu's 96 items would
 * otherwise fill the whole window. The value was always intended; it was simply inert until
 * `PopoverModel`'s size middleware started taking the minimum of the available space and a
 * requested `maxHeight`. Short menus are unaffected.
 */
export const MAX_HEIGHT = 500;

// =============================================================================
// Props
// =============================================================================

export interface MenuProps extends PopoverPosition {
    /** Optional debug label emitted as `data-name` on the menu's floating root.
     *  Use to disambiguate multiple instances in DOM inspector output. Never used for styling. */
    name?: string;
    items: MenuItem[];
    open: boolean;
    /** The button that opened the menu, when `elementRef` is a point beside it. */
    anchor?: Element;
    /** Highlight the first enabled row on opening (a submenu opened by key). */
    highlightFirst?: boolean;
    /** Arrow Left: close this submenu and return to the parent row. */
    onBack?: () => void;
    /** Called after the user clicks a leaf item OR after Escape / click-outside.
     *  itemClicked=true when a leaf item was activated (so callers can cascade close). */
    onClose: (itemClicked: boolean) => void;
}

// =============================================================================
// Derived row record
// =============================================================================

export interface PreparedItem {
    item: MenuItem;
    id: string;
    startGroup: boolean;
}

export function idOf(item: MenuItem, index: number): string {
    return item.id ?? `${index}:${item.label}`;
}

/** In the search field the arrows belong to the text, unless the caret cannot move that way. */
function caretAtEdge(target: EventTarget | null, edge: "start" | "end"): boolean {
    if (!(target instanceof HTMLInputElement)) return true;
    const position = edge === "start" ? 0 : target.value.length;
    return target.selectionStart === position && target.selectionEnd === position;
}

// =============================================================================
// State
// =============================================================================

export interface MenuState {
    search: string;
    hoveredId: string | null;
    subMenuItem: MenuItem | null;
    subMenuAnchor: Element | null;
    subMenuByKey: boolean;
}

export const defaultMenuState: MenuState = {
    search: "",
    hoveredId: null,
    subMenuItem: null,
    subMenuAnchor: null,
    subMenuByKey: false,
};

// =============================================================================
// Model
// =============================================================================

export class MenuModel extends TComponentModel<MenuState, MenuProps> {
    // --- refs (DOM) ---
    listRef: HTMLDivElement | null = null;
    searchInputRef: HTMLInputElement | null = null;

    setListRef = (el: HTMLDivElement | null) => {
        this.listRef = el;
    };
    setSearchInputRef = (el: HTMLInputElement | null) => {
        this.searchInputRef = el;
    };
    private rowLocator: ((id: string) => HTMLElement | undefined) | undefined;
    setRowLocator = (locator: ((id: string) => HTMLElement | undefined) | undefined) => {
        this.rowLocator = locator;
    };

    // --- internal timer (not state — flipping it must not re-render) ---
    private subTimerId: number | null = null;
    private previousOpen: boolean | undefined;
    private previousItems: MenuItem[] | undefined;

    /** Prop-driven state transitions are applied in `setProps`. */
    setProps = (): void => {
        const props = this.props;
        const previousOpen = this.previousOpen;
        const previousItems = this.previousItems;
        const opening = props.open && previousOpen !== true;
        const closing = !props.open && previousOpen === true;
        const itemsChanged = previousItems !== props.items;
        const reset = closing || (!props.open && (previousOpen === undefined || itemsChanged));
        const nextSearch = reset || opening ? "" : this.state.get().search;

        this.previousOpen = props.open;
        this.previousItems = props.items;

        if (itemsChanged || !this.hasAppliedDerived) {
            this.hasAnyIcon = props.items.some((item) => Boolean(item.icon));
        }
        if (reset || (props.open && (opening || itemsChanged)) || !this.hasAppliedDerived) {
            this.prepared = this.derivePrepared(nextSearch);
        }
        this.hasAppliedDerived = true;

        if (reset) {
            this.state.set({ ...defaultMenuState });
            this.clearSubTimer();
        } else if (props.open && (opening || itemsChanged)) {
            const initial = props.items.find((item) => item.selected && !item.invisible);
            this.state.update((state) => {
                if (opening) {
                    state.search = "";
                    state.subMenuItem = null;
                    state.subMenuAnchor = null;
                    state.subMenuByKey = false;
                }
                if (initial) {
                    state.hoveredId = idOf(initial, props.items.indexOf(initial));
                }
                if (opening && props.highlightFirst) {
                    state.hoveredId = this.prepared.find((row) => !row.item.disabled)?.id ?? null;
                }
            });
        }
    };

    // --- computed ---

    get showSearch(): boolean {
        return this.props.items.length > SEARCH_THRESHOLD;
    }

    hasAnyIcon = false;
    private hasAppliedDerived = false;

    /** Filter + group-fixup (legacy parity: when an invisible item carried startGroup,
     *  transfer it to the next visible sibling). */
    prepared: PreparedItem[] = [];

    private derivePrepared(search: string): PreparedItem[] {
        const items = this.props.items;
        const showSearch = items.length > SEARCH_THRESHOLD;
        const q = search.toLocaleLowerCase();
        const out: PreparedItem[] = [];
        let pendingStartGroup = false;
        items.forEach((item, idx) => {
            if (item.invisible) {
                if (item.startGroup) pendingStartGroup = true;
                return;
            }
            const matchesSearch = !showSearch || !q || item.label.toLocaleLowerCase().includes(q);
            if (!matchesSearch) {
                if (item.startGroup) pendingStartGroup = true;
                return;
            }
            out.push({
                item,
                id: idOf(item, idx),
                startGroup: (item.startGroup || pendingStartGroup) && out.length > 0,
            });
            pendingStartGroup = false;
        });
        return out;
    }

    // --- timer helpers ---

    private clearSubTimer = () => {
        if (this.subTimerId !== null) {
            window.clearTimeout(this.subTimerId);
            this.subTimerId = null;
        }
    };

    private scheduleSubMenu = (item: MenuItem, anchor: Element) => {
        this.clearSubTimer();
        if (!item.items?.length) return;
        this.subTimerId = window.setTimeout(() => {
            this.subTimerId = null;
            this.openSubMenu(item, anchor, false);
        }, SUB_MENU_DELAY_MS);
    };

    private openSubMenu(item: MenuItem, anchor: Element, byKey: boolean): void {
        this.state.update((s) => {
            s.subMenuItem = item;
            s.subMenuAnchor = anchor;
            s.subMenuByKey = byKey;
        });
    }

    /** Open the submenu of the highlighted row, with the keyboard in it. */
    private openSubMenuByKey(row: PreparedItem): void {
        const anchor = this.rowLocator?.(row.id);
        if (!anchor) return;
        this.clearSubTimer();
        this.onSubMenuClose(false); // one already open (by the pointer) mounts again, highlighted
        this.openSubMenu(row.item, anchor, true);
    }

    // --- handlers ---

    private activate = (item: MenuItem, anchor: Element) => {
        if (item.disabled) return;
        if (item.items?.length) {
            // Click-to-open sub-menu (no delay).
            this.clearSubTimer();
            this.openSubMenu(item, anchor, false);
            return;
        }
        item.onClick?.();
        this.props.onClose(true);
    };

    onSubMenuClose = (itemClicked: boolean) => {
        this.clearSubTimer();
        this.state.update((s) => {
            s.subMenuItem = null;
            s.subMenuAnchor = null;
        });
        if (itemClicked) this.props.onClose(true);
    };

    onSubMenuBack = () => {
        this.onSubMenuClose(false);
    };

    onSearchChange = (v: string) => {
        this.prepared = this.derivePrepared(v);
        this.state.update((s) => {
            s.search = v;
        });
    };

    onPopoverClose = () => {
        this.props.onClose(false);
    };

    onRowMouseEnter = (anchor: Element, id: string, item: MenuItem): void => {
        if (item.disabled) return;
        this.state.update((s) => {
            s.hoveredId = id;
            if (s.subMenuItem !== item) {
                s.subMenuItem = null;
                s.subMenuAnchor = null;
            }
        });
        this.scheduleSubMenu(item, anchor);
    };

    onRowMouseLeave = () => {
        this.clearSubTimer();
    };

    onRowClick = (anchor: Element, item: MenuItem): void => {
        this.activate(item, anchor);
    };

    onKeyDown = (e: KeyboardEvent): void => {
        const prepared = this.prepared;
        const hoveredId = this.state.get().hoveredId;
        const idx = prepared.findIndex((p) => p.id === hoveredId);
        const visibleRows = Math.max(
            1,
            Math.floor((this.listRef?.clientHeight ?? MAX_HEIGHT) / ROW_HEIGHT),
        );
        const move = (key: "ArrowDown" | "ArrowUp" | "PageDown" | "PageUp") => {
            const next = nextActiveIndex(key, idx, prepared.length, {
                wrap: false,
                page: visibleRows,
                pageStart: "before-first",
                pageFallback: "none",
            });
            if (next === undefined) return;
            this.state.update((s) => {
                s.hoveredId = prepared[next].id;
            });
        };
        if (e.key === "ArrowDown") {
            e.preventDefault();
            move("ArrowDown");
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            move("ArrowUp");
        } else if (e.key === "PageDown") {
            e.preventDefault();
            move("PageDown");
        } else if (e.key === "PageUp") {
            e.preventDefault();
            move("PageUp");
        } else if (e.key === "ArrowRight") {
            const row = prepared[idx];
            if (!row?.item.items?.length || row.item.disabled || !caretAtEdge(e.target, "end")) return;
            e.preventDefault();
            this.openSubMenuByKey(row);
        } else if (e.key === "ArrowLeft") {
            if (!this.props.onBack || !caretAtEdge(e.target, "start")) return;
            e.preventDefault();
            this.props.onBack();
        } else if (e.key === "Enter") {
            const row = idx >= 0 ? prepared[idx] : prepared.length === 1 ? prepared[0] : undefined;
            if (!row || row.item.disabled) return;
            e.preventDefault();
            if (row.item.items?.length) this.openSubMenuByKey(row);
            else this.activate(row.item, this.listRef ?? document.body);
        } else if (e.key === "Escape") {
            e.preventDefault();
            if (this.state.get().subMenuItem) this.onSubMenuClose(false);
            else this.props.onClose(false);
        }
    };

    dispose() {
        this.clearSubTimer();
    }
}
