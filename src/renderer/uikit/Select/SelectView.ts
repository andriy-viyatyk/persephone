import { applyRestProps, clearRestListeners, createRestPropsState, splitProps, type CompleteKeys, RestPropsState } from "../shared/dom-props";

import { createComponentModelDriver, type ComponentModelDriver } from "../../core/state/model";
import { nextElementId } from "../shared/element-id";
import { VanillaView } from "../shared/vanilla-view";
import { applyDropdownRoot, DropdownFieldView, type DropdownFieldProps } from "../shared/dropdown-field";
import { uikitText } from "../shared/uikit-text";
import { ListBoxView } from "../ListBox/ListBoxView";
import { listRowId } from "../ListBox/ListBoxModel";
import { canChooseRow } from "../shared/list-navigation";
import type { IListBoxItem, ListBoxProps } from "../ListBox/types";
import { defaultSelectState, SelectModel, type SelectProps } from "./SelectModel";
import type { SelectOwnProps } from "./SelectProps";
import "./Select.css";

export type SelectViewProps<T = IListBoxItem> = SelectProps<T>;

const SELECT_OWN_KEYS = ["name", "items", "value", "onChange", "onItemsLoadError", "placeholder", "disabled", "readOnly", "size", "filterMode", "filter", "emptyMessage", "onEscape", "maxVisibleItems", "rowHeight", "width", "minWidth", "maxWidth"] as const satisfies readonly (keyof SelectOwnProps)[];
const checkedOwnKeys: CompleteKeys<SelectOwnProps, typeof SELECT_OWN_KEYS> = SELECT_OWN_KEYS;
const SELECT_LEGACY_KEYS = [] as const satisfies readonly (keyof SelectViewProps)[];



/**
 * The single-select dropdown: a typed field (`DropdownFieldView`) whose popover hosts a `ListBox`.
 *
 * - **The popover is not an update channel.** This view pushes the `ListBox`'s props itself, from `syncChildren()`:
 *   the list depends on `items`, `emptyMessage`, `rowHeight`, `maxVisibleItems`, `filter` and `filterMode`, which can
 *   all change with no state write.
 * - **The `ListBoxView` is owned by the floating branch**, not by this view: it keeps a bare reference to push props
 *   and never disposes it.
 * - **One compound `bind` feeds one `syncChildren()`**, so the rows and the highlight reach the list in one push.
 * - **`applyRoot` stays off the state path.** It runs `applyRestProps`, which removes and re-adds every `on*` listener
 *   per call, and rest props cannot have changed on a state write.
 */
export class SelectView<T = IListBoxItem> extends VanillaView<SelectViewProps<T>> {
    private readonly driver: ComponentModelDriver<
        typeof defaultSelectState,
        SelectProps<T>,
        SelectModel<T>
    >;

    private readonly restPropsState: RestPropsState = createRestPropsState();

    private field: DropdownFieldView | undefined;

    /**
     * The list inside the open dropdown, or undefined while closed. Owned by the floating branch —
     * created by the `contentView` factory on open and disposed with the branch on close.
     */
    private listView: ListBoxView<IListBoxItem> | undefined;


    public constructor(props: SelectViewProps<T>) {
        super(props, document.createElement("div"));
        this.root.dataset.type = "select";

        this.driver = createComponentModelDriver(
            this.modelProps(props),
            SelectModel as unknown as SelectModel<T>,
            defaultSelectState,
        );
        this.model.setElementId(nextElementId("select"));

        // Registration order is load-bearing: disposal runs children first, then these FIFO, so both
        // composed views are already inert when the driver reports its unmount.
        this.own(() => this.driver.dispose());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    /** The live model, for the story and for tests. */
    public get model(): SelectModel<T> {
        return this.driver.model;
    }

    protected onMount(): void {
        this.field = this.child(new DropdownFieldView(this.fieldProps(), this.root));
        this.field.mount();
        this.model.setInputRef(this.field.inputElement);

        this.applyRoot(this.props);
        applyRestProps(this.root, this.restProps(this.props), this.restPropsState);
        this.driver.mount();

        // Applies once immediately, which seeds the first sync; then fires on every state write.
        this.bind(
            this.model.state,
            (state) => ({
                open: state.open,
                searchText: state.searchText,
                activeIndex: state.activeIndex,
                loadedItems: state.loadedItems,
                itemsLoading: state.itemsLoading,
            }),
            () => this.syncChildren(),
        );
    }

    protected onUpdate(props: SelectViewProps<T>): void {
        this.driver.update(this.modelProps(props));
        this.applyRoot(props);
        this.syncChildren();
    }

    // -----------------------------------------------------------------------
    // Root
    // -----------------------------------------------------------------------

    private applyRoot(props: SelectViewProps<T>): void {
        applyDropdownRoot(this.root, this.model.selectId, props);
    }

    // -----------------------------------------------------------------------
    // Children
    // -----------------------------------------------------------------------

    /** The single consequence of both the prop pump and a state write. */
    private syncChildren(): void {
        const field = this.field;
        if (!field) return;
        field.update(this.fieldProps());
        // One push carries the row set and the highlight, so a changed list uses scrollToRowAfterPaint. A closed
        // list's reference must not survive into a re-open; the content factory assigns it there.
        if (this.model.state.get().open) this.listView?.update(this.listProps());
        else this.listView = undefined;
    }

    private fieldProps(): DropdownFieldProps {
        const props = this.props;
        const { open, activeIndex } = this.model.state.get();
        const active = open && activeIndex != null ? this.model.filtered.filteredItems[activeIndex] : undefined;
        return {
            open,
            blocked: !!(props.disabled || props.readOnly),
            typeable: true,
            input: {
                size: props.size === "sm" ? "small" : undefined,
                clearable: false,
                value: this.model.displayText,
                onChange: this.model.onInputChange,
                placeholder: props.placeholder,
                disabled: props.disabled,
                readOnly: props.readOnly,
                "aria-haspopup": "listbox",
                "aria-controls": this.model.listboxId,
                "aria-activedescendant": canChooseRow(active)
                    ? listRowId(this.model.listboxId, active?.value)
                    : undefined,
                "aria-label": props["aria-label"],
                "aria-labelledby": props["aria-labelledby"],
            },
            popup: { matchAnchorWidth: true, scroll: true },
            content: this.createList,
            onOpen: this.model.openList,
            onClose: this.model.closeList,
            onEscape: props.onEscape,
            onListKey: this.model.onListKey,
        };
    }

    private readonly createList = (host: HTMLElement): ListBoxView<IListBoxItem> => {
        // `PopoverFloatingView` never appends what the factory returns. Omit this append and the dropdown renders empty.
        const list = new ListBoxView<IListBoxItem>(this.listProps());
        host.append(list.root);
        this.listView = list;
        return list;
    };

    private listProps(): ListBoxProps<IListBoxItem> {
        const props = this.props;
        const { activeIndex, itemsLoading, searchText } = this.model.state.get();
        return {
            id: this.model.listboxId,
            items: this.model.filtered.filteredItems,
            value: this.model.selectedResolved ?? null,
            activeIndex,
            onActiveChange: this.model.onActiveIndexChange,
            onChange: this.model.onListChange,
            searchText,
            rowHeight: this.model.rowHeight,
            growToHeight: this.model.maxVisibleItems * this.model.rowHeight,
            loading: itemsLoading,
            emptyMessage: props.emptyMessage ?? uikitText("noResults"),
        };
    }

    // -----------------------------------------------------------------------

    public get inputElement(): HTMLInputElement | null {
        return this.field?.inputElement ?? null;
    }

    private modelProps(props: SelectViewProps<T>): SelectProps<T> {
        return props;
    }

    private restProps(props: SelectViewProps<T>): Record<string, unknown> {
        const rest = splitProps(props, [...checkedOwnKeys, ...SELECT_LEGACY_KEYS] as const);
        return rest as Record<string, unknown>;
    }
}
