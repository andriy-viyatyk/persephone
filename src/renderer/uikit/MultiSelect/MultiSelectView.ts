import { applyRestProps, clearRestListeners, createRestPropsState, splitProps, type CompleteKeys, RestPropsState } from "../shared/dom-props";

import { createComponentModelDriver, type ComponentModelDriver } from "../../core/state/model";
import { nextElementId } from "../shared/element-id";
import { VanillaView } from "../shared/vanilla-view";
import { applyDropdownRoot, DropdownFieldView, type DropdownFieldProps } from "../shared/dropdown-field";
import { MultiListBoxView } from "../MultiListBox/MultiListBoxView";
import type { IListBoxItem } from "../ListBox/types";
import type { MultiListBoxProps } from "../MultiListBox/MultiListBoxView";
import { defaultMultiSelectState, MultiSelectModel, type MultiSelectProps, type MultiSelectOwnProps } from "./MultiSelectModel";
import "./MultiSelect.css";

export type MultiSelectViewProps<T = IListBoxItem> = MultiSelectProps<T>;

const MULTISELECT_OWN_KEYS = ["name", "items", "value", "onChange", "placeholder", "disabled", "readOnly", "size", "filterMode", "rowHeight", "maxVisibleItems", "selectAll", "selectAllLabel", "emptyMessage", "matchAnchorWidth", "formatSelection", "width", "minWidth", "maxWidth"] as const satisfies readonly (keyof MultiSelectOwnProps)[];
const checkedOwnKeys: CompleteKeys<MultiSelectOwnProps, typeof MULTISELECT_OWN_KEYS> = MULTISELECT_OWN_KEYS;
const MULTISELECT_LEGACY_KEYS = [] as const satisfies readonly (keyof MultiSelectViewProps)[];



/**
 * The multi-select dropdown: a read-only field (`DropdownFieldView`) whose popover hosts a `MultiListBox`.
 *
 * - **The trigger is `readOnly` unconditionally.** There is no typing in it; the search box lives inside the
 *   `MultiListBox`. `props.readOnly` therefore reaches only the root's `data-readonly` and the list.
 * - **`disabled` and `readOnly` are not equivalent here.** A read-only `MultiSelect` still opens (rows are
 *   inspectable, not toggleable); `Select` refuses both.
 * - **The list carries `id = model.popoverId`**, which the trigger's `aria-controls` names.
 *
 * `applyRoot` stays off the state path: it runs `applyRestProps`, which removes and re-adds every `on*` listener per
 * call, and rest props cannot have changed on a state write.
 */
export class MultiSelectView<T = IListBoxItem> extends VanillaView<MultiSelectViewProps<T>> {
    private readonly driver: ComponentModelDriver<
        typeof defaultMultiSelectState,
        MultiSelectProps<T>,
        MultiSelectModel<T>
    >;

    private readonly restPropsState: RestPropsState = createRestPropsState();

    private field: DropdownFieldView | undefined;

    /**
     * The list inside the open dropdown, or undefined while closed. Owned by the floating branch —
     * created by the `contentView` factory on open and disposed with the branch on close.
     */
    private listView: MultiListBoxView<T> | undefined;


    public constructor(props: MultiSelectViewProps<T>) {
        super(props, document.createElement("div"));
        this.root.dataset.type = "multiselect";

        this.driver = createComponentModelDriver(
            this.modelProps(props),
            MultiSelectModel as unknown as MultiSelectModel<T>,
            defaultMultiSelectState,
        );
        this.model.setElementId(nextElementId("multiselect"));

        // Registration order is load-bearing: disposal runs children first, then these FIFO, so both
        // composed views are already inert when the driver reports its unmount.
        this.own(() => this.driver.dispose());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    /** The live model, for the story and for tests. */
    public get model(): MultiSelectModel<T> {
        return this.driver.model;
    }

    protected onMount(): void {
        this.field = this.child(new DropdownFieldView(this.fieldProps(), this.root));
        this.field.mount();

        this.applyRoot(this.props);
        applyRestProps(this.root, this.restProps(this.props), this.restPropsState);
        this.driver.mount();

        // Applies once immediately, which seeds the first sync; then fires on every state write.
        this.bind(
            this.model.state,
            (state) => state.open,
            () => this.syncChildren(),
        );
    }

    protected onUpdate(props: MultiSelectViewProps<T>): void {
        this.driver.update(this.modelProps(props));
        this.applyRoot(props);
        this.syncChildren();
    }

    // -----------------------------------------------------------------------
    // Root
    // -----------------------------------------------------------------------

    private applyRoot(props: MultiSelectViewProps<T>): void {
        applyDropdownRoot(this.root, this.model.multiSelectId, props);
    }

    // -----------------------------------------------------------------------
    // Children
    // -----------------------------------------------------------------------

    /** The single consequence of both the prop pump and a state write. */
    private syncChildren(): void {
        const field = this.field;
        if (!field) return;
        field.update(this.fieldProps());
        // The reference must not survive into a re-open; the content factory assigns it there.
        if (this.model.state.get().open) this.listView?.update(this.listProps());
        else this.listView = undefined;
    }

    private fieldProps(): DropdownFieldProps {
        const props = this.props;
        return {
            open: this.model.state.get().open,
            blocked: !!props.disabled,
            typeable: false,
            input: {
                size: props.size === "sm" ? "small" : undefined,
                clearable: false,
                value: this.model.displayText,
                placeholder: props.placeholder,
                disabled: props.disabled,
                // Always read-only: the trigger displays a formatted selection and is never typed into.
                readOnly: true,
                "aria-haspopup": "listbox",
                "aria-controls": this.model.popoverId,
                "aria-label": props["aria-label"],
                "aria-labelledby": props["aria-labelledby"],
            },
            popup: {
                name: "multiselect-popover",
                matchAnchorWidth: props.matchAnchorWidth ?? true,
                scroll: false,
            },
            content: this.createList,
            onOpen: this.model.openList,
            onClose: this.model.closeList,
        };
    }

    private readonly createList = (host: HTMLElement): MultiListBoxView<T> => {
        // `PopoverFloatingView` never appends what the factory returns. Omit this append and the dropdown renders empty.
        const list = new MultiListBoxView<T>(this.listProps());
        host.append(list.root);
        this.listView = list;
        return list;
    };

    private listProps(): MultiListBoxProps<T> {
        const props = this.props;
        return {
            // The element `aria-controls` points at.
            id: this.model.popoverId,
            items: props.items,
            value: props.value,
            onChange: props.onChange,
            disabled: props.disabled,
            readOnly: props.readOnly,
            filterMode: props.filterMode,
            rowHeight: props.rowHeight,
            maxVisibleItems: props.maxVisibleItems,
            selectAll: props.selectAll,
            selectAllLabel: props.selectAllLabel,
            emptyMessage: props.emptyMessage,
        };
    }

    // -----------------------------------------------------------------------

    public get inputElement(): HTMLInputElement | null {
        return this.field?.inputElement ?? null;
    }

    private modelProps(props: MultiSelectViewProps<T>): MultiSelectProps<T> {
        return props;
    }

    private restProps(props: MultiSelectViewProps<T>): Record<string, unknown> {
        const rest = splitProps(props, [...checkedOwnKeys, ...MULTISELECT_LEGACY_KEYS] as const);
        return rest as Record<string, unknown>;
    }
}
