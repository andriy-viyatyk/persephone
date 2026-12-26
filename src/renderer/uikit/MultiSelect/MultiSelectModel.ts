import type { NativeHTMLAttributes } from "../shared/dom-props";
import { TComponentModel } from "../../core/state/model";
import { Traited } from "../../core/traits/traits";
import type { IListBoxItem } from "../ListBox/types";
import type { SlotText } from "../shared/slots";

export interface MultiSelectOwnProps<T = IListBoxItem> {
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances of this primitive in DOM inspector output. Never used for styling. */
    name?: string;
    /** Items to display in the dropdown. Plain `T[]` when `T = IListBoxItem`, or
     *  `Traited<unknown[]>` to drive a custom source shape (Rule 3). */
    items: T[] | Traited<unknown[]>;
    /** Currently-selected source items. Empty array when nothing is selected. */
    value: T[];
    /** Called whenever the selection changes — caller replaces its `value` with the array. */
    onChange: (value: T[]) => void;
    /** Placeholder shown in the trigger when `value` is empty and no `formatSelection` is set. */
    placeholder?: string;
    /** Disabled state — trigger is not focusable and the popover cannot open. */
    disabled?: boolean;
    /** Read-only state — popover may still open but rows cannot be toggled. */
    readOnly?: boolean;
    /** Control size for the trigger Input. Default: "md". */
    size?: "sm" | "md";
    // ── Forwarded to the inner MultiListBox ────────────────────────────────────

    /** Search filter mode for the in-dropdown search. Default: "contains". */
    filterMode?: "contains" | "startsWith" | "off";
    /** Pixel height of each list row. Default: 24. */
    rowHeight?: number;
    /** Maximum visible list rows before the dropdown scrolls. Default: 10. */
    maxVisibleItems?: number;
    /** Show a tri-state "Select all" row at the top of the dropdown. Default: false. */
    selectAll?: boolean;
    /** Label rendered next to the select-all checkbox. Default: "Select all". */
    selectAllLabel?: string;
    /** Empty-state body shown when no rows match the dropdown filter. Default: "no rows". */
    emptyMessage?: SlotText;
    // ── Dropdown chrome ────────────────────────────────────────────────────────

    /** Match the popover width to the trigger width. Default: true. */
    matchAnchorWidth?: boolean;
    // ── Trigger appearance ────────────────────────────────────────────────────

    /**
     * Formats the trigger label from the current `value` array. Default behaviour:
     *   • empty → returns "" (placeholder shows instead)
     *   • non-empty → "(n) selected"
     */
    formatSelection?: (value: T[]) => string;
    // ── Width ─────────────────────────────────────────────────────────────────

    width?: number | string;
    minWidth?: number | string;
    maxWidth?: number | string;
}



// =============================================================================
// Public types
// =============================================================================

export interface MultiSelectProps<T = IListBoxItem>
    extends Omit<NativeHTMLAttributes<HTMLDivElement>, "style" | "className" | "onChange"> , MultiSelectOwnProps<T>{

    "aria-label"?: string;
    "aria-labelledby"?: string;
}

// =============================================================================
// State
// =============================================================================

export interface MultiSelectState {
    open: boolean;
}

export const defaultMultiSelectState: MultiSelectState = {
    open: false,
};

// =============================================================================
// Model
// =============================================================================

export class MultiSelectModel<T = IListBoxItem> extends TComponentModel<
    MultiSelectState,
    MultiSelectProps<T>
> {
    // --- ids ---
    private _elementId = "";
    /** Fed by the view from `nextElementId("multiselect")` — provides stable IDs for accessibility references. */
    setElementId = (elementId: string) => {
        this._elementId = elementId;
    };
    get multiSelectId(): string {
        return this._elementId;
    }
    get popoverId(): string {
        return `${this.multiSelectId}-popover`;
    }

    // --- derived ---

    /** Formatted text shown in the trigger Input. */
    displayText = "";
    private appliedValue: MultiSelectProps<T>["value"] | undefined;
    private appliedFormatSelection: MultiSelectProps<T>["formatSelection"] | undefined;
    private hasAppliedProps = false;

    setProps = (): void => {
        if (!this.hasAppliedProps
            || this.appliedValue !== this.props.value
            || this.appliedFormatSelection !== this.props.formatSelection) {
            const value = this.props.value;
            const fmt = this.props.formatSelection;
            this.displayText = fmt
                ? fmt(value)
                : value.length === 0
                    ? ""
                    : `(${value.length}) selected`;
        }
        this.appliedValue = this.props.value;
        this.appliedFormatSelection = this.props.formatSelection;
        this.hasAppliedProps = true;
    };

    // --- open / close ---

    openList = (): void => {
        if (this.props.disabled || this.state.get().open) return;
        this.state.update((s) => { s.open = true; });
    };

    closeList = (): void => {
        if (!this.state.get().open) return;
        this.state.update((s) => { s.open = false; });
    };
}
