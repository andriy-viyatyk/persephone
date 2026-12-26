import { TComponentModel } from "../../core/state/model";
import { isTraited, resolveTraited, resolveTraitedOne } from "../../core/traits/traits";
import { IListBoxItem, LIST_ITEM_KEY } from "../ListBox/types";
import type { InputProps } from "../Input/InputView";
import type { NativeHTMLAttributes } from "../shared/dom-props";
import type { ItemsLike, SelectOwnProps } from "./SelectProps";
import { filterParallel, matchLabel } from "../shared/list-filter";
import { canChooseRow, highlightAfterQuery, nextActiveIndex } from "../shared/list-navigation";

const SELECT_NAVIGATION_OPTIONS = { wrap: false, page: 9, pageStart: "before-first", pageFallback: "none" } as const;

// =============================================================================
// Public types
// =============================================================================

export interface SelectProps<T = IListBoxItem>
    extends Omit<NativeHTMLAttributes<HTMLDivElement>, "style" | "className" | "onChange">, SelectOwnProps<T> {
    "aria-label"?: string;
    "aria-labelledby"?: string;
}

// =============================================================================
// Helpers
// =============================================================================

interface ResolvedItems {
    items: IListBoxItem[];
    sources: unknown[];
}

function toResolvedItems(input: ItemsLike<unknown>): ResolvedItems {
    if (isTraited<unknown[]>(input)) {
        return {
            items: resolveTraited<IListBoxItem>(input, LIST_ITEM_KEY),
            sources: input.target as unknown[],
        };
    }
    const arr = input as unknown[];
    return {
        items: arr as unknown as IListBoxItem[],
        sources: arr,
    };
}

function isThenable(v: unknown): v is Promise<unknown> {
    return v != null && typeof (v as { then?: unknown }).then === "function";
}

/** Sync forms resolve immediately; every other form is deferred to the first open. */
function isSyncSource(source: unknown): boolean {
    return Array.isArray(source) || isTraited<unknown[]>(source);
}

/**
 * Sentinel for "no `items` reference has been applied yet", so the first prop pump counts as a
 * change. `undefined` cannot serve: it is a legal (if useless) `items` value, and the first prop
 * pump always runs once.
 */
const NO_SOURCE = Symbol("select-no-items-source");

// =============================================================================
// State
// =============================================================================

export interface SelectState {
    open: boolean;
    searchText: string;
    activeIndex: number | null;
    // Current item-source state:
    loadedItems: IListBoxItem[];
    loadedSources: unknown[];
    itemsLoading: boolean;
    itemsLoaded: boolean;
    /**
     * The last load error is reported through `props.onItemsLoadError` at the rejection site and
     * is not rendered. If the view displays it later, add it to `SelectView`'s bind selector so the
     * view updates when the error changes.
     */
    itemsError: unknown;
}

export const defaultSelectState: SelectState = {
    open: false,
    searchText: "",
    activeIndex: null,
    loadedItems: [],
    loadedSources: [],
    itemsLoading: false,
    itemsLoaded: false,
    itemsError: null,
};

// =============================================================================
// Model
// =============================================================================

const defaultRowHeight = 24;
const defaultMaxVisibleItems = 10;

export class SelectModel<T = IListBoxItem> extends TComponentModel<SelectState, SelectProps<T>> {
    // --- refs (DOM) ---
    inputRef: HTMLInputElement | null = null;

    setInputRef = (el: HTMLInputElement | null) => {
        this.inputRef = el;
    };

    // --- ids ---
    /**
     * The value is opaque and generated; the
     * *relationship* it encodes is the contract — `listboxId` is the `Input`'s `aria-controls` and
     * the list's `id`, which `aria-activedescendant` is derived from.
     */
    private _elementId = "";
    setElementId = (elementId: string) => {
        this._elementId = elementId;
    };
    get selectId(): string {
        return this._elementId;
    }
    get listboxId(): string {
        return `${this.selectId}-listbox`;
    }

    // --- in-flight load token (not state — invalidates async work without re-rendering) ---
    private _loadId = 0;

    /**
     * The `items` reference the load cache currently reflects. Owned by the loader rather than
     * derived from a previous-props snapshot, which cannot tell "never pumped" from "pumped
     * undefined". See `setProps`.
     */
    private appliedItemsSource: unknown = NO_SOURCE;
    private appliedValue: SelectProps<T>["value"] | undefined = undefined;
    private appliedFilterMode: SelectProps<T>["filterMode"] | undefined = undefined;
    private appliedFilter: SelectProps<T>["filter"] | undefined = undefined;
    private hasAppliedProps = false;

    // --- derived ---

    selectedResolved: IListBoxItem | null = null;

    /** Filter loaded items by the active search text. Build parallel filteredItems +
     *  filteredSources arrays so onListChange can map IListBoxItem → source T. */
    filtered: { filteredItems: IListBoxItem[]; filteredSources: T[] } = {
        filteredItems: [],
        filteredSources: [],
    };

    private deriveFiltered(
        loadedItems: IListBoxItem[],
        loadedSources: unknown[],
        open: boolean,
        searchText: string,
    ): { filteredItems: IListBoxItem[]; filteredSources: T[] } {
        const filterMode = this.props.filterMode ?? "contains";
        const customFilter = this.props.filter;
        const skipFilter = !open || filterMode === "off";
        const filtered = filterParallel(loadedItems, loadedSources as T[], (item) =>
            skipFilter || (customFilter
                ? customFilter(item, searchText)
                : matchLabel(item, searchText, filterMode)),
        );
        return { filteredItems: filtered.items, filteredSources: filtered.sources };
    }

    private deriveDisplayText(open: boolean, searchText: string): string {
        if (open) return searchText;
        const sel = this.selectedResolved;
        if (sel == null) return "";
        return typeof sel.label === "string" ? sel.label : "";
    }

    private deriveForState(
        open: boolean,
        searchText: string,
        loadedItems = this.state.get().loadedItems,
        loadedSources = this.state.get().loadedSources,
    ): void {
        this.filtered = this.deriveFiltered(loadedItems, loadedSources, open, searchText);
        this.displayText = this.deriveDisplayText(open, searchText);
    }

    /**
     * Trigger label when closed; live query when open.
     *
     * **Invariant: while `open`, this returns `searchText` verbatim.** It is the `Input`'s `value`,
     * and `InputView.applyProps` writes `field.value` only when the pushed string differs from the
     * DOM. Because the echo happens synchronously inside the `input` event dispatch, an unmodified
     * query means no write at all — no caret move, no collapsed selection. The moment anything
     * normalises the query here (`trim()`, case folding, a length cap) that guard starts failing and
     * the caret jumps to the end whenever the user edits mid-string. If a transform ever becomes
     * necessary, the selection has to be preserved in `InputView`, not worked around here.
     */
    displayText = "";

    // --- open/close transitions ---

    openList = (): void => {
        if (this.props.disabled || this.props.readOnly || this.state.get().open) return;
        this.deriveForState(true, "");
        const activeIndex = this.selectedIndex();
        this.state.update((s) => {
            s.open = true;
            s.activeIndex = activeIndex;
        });
        this.startLoadIfNeeded();
    };

    /** A close is the only thing that resets the query. */
    closeList = (): void => {
        if (!this.state.get().open) return;
        this.deriveForState(false, "");
        this.state.update((s) => {
            s.open = false;
            s.searchText = "";
            s.activeIndex = null;
        });
    };

    // --- highlight (indexes of the filtered rows, which are what the `ListBox` receives) ---

    private canChooseAt = (index: number): boolean => canChooseRow(this.filtered.filteredItems[index]);

    private isSelectedAt = (index: number): boolean => this.selectedResolved != null
        && this.filtered.filteredItems[index]?.value === this.selectedResolved.value;

    /** The selected row, when it is listed and can be chosen. */
    private selectedIndex(): number | null {
        const index = this.filtered.filteredItems.findIndex((_, at) => this.isSelectedAt(at) && this.canChooseAt(at));
        return index < 0 ? null : index;
    }

    private highlightForQuery(): number | null {
        return highlightAfterQuery(this.filtered.filteredItems.length, this.isSelectedAt, this.canChooseAt);
    }

    // --- handlers ---

    onInputChange: InputProps["onChange"] = (val: string) => {
        if (this.props.disabled || this.props.readOnly) return;
        const wasOpen = this.state.get().open;
        this.deriveForState(true, val);
        const activeIndex = this.highlightForQuery();
        this.state.update((s) => {
            s.open = true;
            s.searchText = val;
            s.activeIndex = activeIndex;
        });
        if (!wasOpen) this.startLoadIfNeeded();
    };

    onActiveIndexChange = (i: number) => {
        this.state.update((s) => {
            s.activeIndex = i;
        });
    };

    private commitSelection = (idx: number) => {
        const source = this.filtered.filteredSources[idx];
        if (source === undefined || !this.canChooseAt(idx)) return;
        this.props.onChange?.(source);
        this.closeList();
        this.inputRef?.focus();
    };

    onListChange = (item: IListBoxItem) => {
        const idx = this.filtered.filteredItems.indexOf(item);
        if (idx < 0) return;
        this.commitSelection(idx);
    };

    /** Keys while the list is open, except Escape. */
    onListKey = (e: KeyboardEvent): void => {
        const { activeIndex } = this.state.get();
        const { filteredItems } = this.filtered;
        switch (e.key) {
            case "ArrowDown":
            case "PageDown":
            case "ArrowUp":
            case "PageUp":
            case "Home":
            case "End": {
                const caretKey = e.key === "Home" || e.key === "End";
                if (caretKey && filteredItems.length === 0) return;
                e.preventDefault();
                const next = nextActiveIndex(e.key, activeIndex, filteredItems.length, {
                    ...SELECT_NAVIGATION_OPTIONS,
                    isEnabled: this.canChooseAt,
                });
                if (next !== undefined) this.onActiveIndexChange(next);
                break;
            }
            case "Enter":
                if (activeIndex != null && this.canChooseAt(activeIndex)) {
                    e.preventDefault();
                    this.commitSelection(activeIndex);
                }
                break;
        }
    };

    // --- items loading ---

    private startLoad() {
        const source = this.props.items;
        // Sync forms — set immediately, no async at all.
        if (isSyncSource(source)) {
            const r = toResolvedItems(source as ItemsLike<unknown>);
            this.commitLoaded(r);
            return;
        }
        // Async forms — start a Promise and tag it with a load id so a stale resolution
        // can detect it has been superseded.
        this._loadId += 1;
        const myLoadId = this._loadId;
        this.state.update((s) => {
            s.itemsLoading = true;
            s.itemsError = null;
        });
        const invoked: ItemsLike<unknown> | Promise<ItemsLike<unknown>> =
            typeof source === "function"
                ? (source as () => ItemsLike<unknown> | Promise<ItemsLike<unknown>>)()
                : (source as Promise<ItemsLike<unknown>>);

        if (isThenable(invoked)) {
            (invoked as Promise<ItemsLike<unknown>>)
                .then((res) => {
                    if (!this.isLive || myLoadId !== this._loadId) return;
                    this.commitLoaded(toResolvedItems(res));
                })
                .catch((e) => {
                    if (!this.isLive || myLoadId !== this._loadId) return;
                    this.state.update((s) => {
                        s.itemsError = e;
                        s.itemsLoading = false;
                    });
                    this.props.onItemsLoadError?.(e);
                });
        } else {
            this.commitLoaded(toResolvedItems(invoked as ItemsLike<unknown>));
        }
    }

    /**
     * The only place `itemsLoaded` becomes true. The highlight goes into the **same** `state.update` as the row set:
     * one write gives `ListBoxView` both in one push, so it chooses `scrollToRowAfterPaint`.
     *
     * The highlight is kept by value: callers may rebuild their `items` array on every update.
     */
    private commitLoaded(r: ResolvedItems): void {
        const current = this.state.get();
        const kept = current.open && current.activeIndex != null
            ? this.filtered.filteredItems[current.activeIndex]?.value
            : undefined;
        this.deriveForState(current.open, current.searchText, r.items, r.sources);
        let activeIndex: number | null = null;
        if (current.open) {
            const at = kept === undefined ? -1 : this.filtered.filteredItems.findIndex((item) => item.value === kept);
            if (at >= 0 && this.canChooseAt(at)) activeIndex = at;
            else activeIndex = current.searchText ? this.highlightForQuery() : this.selectedIndex();
        }
        this.state.update((s) => {
            s.loadedItems = r.items;
            s.loadedSources = r.sources;
            s.itemsLoaded = true;
            s.itemsLoading = false;
            s.itemsError = null;
            s.activeIndex = activeIndex;
        });
    }

    // --- forwarded API for the View — convenience getters ---
    get rowHeight(): number {
        return this.props.rowHeight ?? defaultRowHeight;
    }
    get maxVisibleItems(): number {
        return this.props.maxVisibleItems ?? defaultMaxVisibleItems;
    }

    // --- lifecycle ---

    /*
     * `createComponentModelDriver` owns prop updates. `setProps` resets item state when the source
     * identity changes; sync items load during that reset, while async items load on open. State is
     * written at the site of each change.
     */

    /**
     * Runs on every prop pump — including the first, which happens inside
     * `createComponentModelDriver(...)`, i.e. inside the view's constructor. That is safe by
     * construction rather than by discipline: `open` is state and defaults to false, so the async arm
     * cannot fire before mount and no promise is ever started from a constructor. The sync arm writes
     * state that has no subscribers yet, and the view's `bind` applies immediately at `onMount`, so
     * the first render already has its items.
     */
    setProps = (): void => {
        const itemsChanged = !Object.is(this.props.items, this.appliedItemsSource);
        const valueChanged = !this.hasAppliedProps || this.appliedValue !== this.props.value;
        const filterChanged = !this.hasAppliedProps
            || this.appliedFilterMode !== this.props.filterMode
            || this.appliedFilter !== this.props.filter;

        if (valueChanged) this.selectedResolved = this.props.value == null
            ? null
            : resolveTraitedOne<IListBoxItem>(this.props.value, LIST_ITEM_KEY);
        if (valueChanged || filterChanged || itemsChanged) {
            const state = this.state.get();
            this.deriveForState(state.open, state.searchText);
        }

        this.appliedValue = this.props.value;
        this.appliedFilterMode = this.props.filterMode;
        this.appliedFilter = this.props.filter;
        this.hasAppliedProps = true;
        if (itemsChanged) {
            this.appliedItemsSource = this.props.items;
            this.resetItemsCache();
        }
    };

    /**
     * Invalidate the cache for a new `items` reference, and load immediately if the new source can.
     *
     * `_loadId` is bumped **before** any state write, so a listener running inside the dispatch
     * cannot observe a stale token and an in-flight promise from the previous source is already
     * superseded when it settles.
     *
     * For a sync source this is **one** write: `commitLoaded`
     * already writes all five fields, so a separate clear is redundant. That matters —
     * callers can rebuild their `items` array on every render, so this path runs on every pump. It
     * cannot loop: a state write does not pump
     * props in a vanilla driver, so reset -> load -> bind -> sync never re-enters `setProps`.
     */
    private resetItemsCache(): void {
        this._loadId += 1;
        if (isSyncSource(this.props.items)) {
            this.startLoad();
            return;
        }
        const current = this.state.get();
        this.deriveForState(current.open, current.searchText, [], []);
        this.state.update((s) => {
            s.loadedItems = [];
            s.loadedSources = [];
            s.itemsLoaded = false;
            s.itemsError = null;
            s.activeIndex = null;
        });
        if (this.state.get().open) this.startLoad();
    }

    /**
     * The async arm's trigger, called from the two open transitions. Sync sources never reach it:
     * `resetItemsCache` has already loaded them, and only an `items` change can un-load them.
     *
     * Deliberately **not** guarded on `itemsLoading`. Today's effect re-invoked the loader on every
     * open while `itemsLoaded` was false, and `_loadId` invalidation dropped the superseded result;
     * guarding here would silently change that to once-per-source. Defensible for a loader doing
     * HTTP, but it is a semantic change and belongs in its own task.
     */
    private startLoadIfNeeded(): void {
        if (this.state.get().itemsLoaded) return;
        if (isSyncSource(this.props.items)) return;
        this.startLoad();
    }

    dispose() {
        // Invalidate any in-flight Promise so its resolution is dropped.
        this._loadId += 1;
    }
}
