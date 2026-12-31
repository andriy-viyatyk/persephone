import { applyRestProps, clearRestListeners, createRestPropsState, setRestProp, cssLength, setOrRemoveAttr, toggleAttr, splitProps, type CompleteKeys, NativeInputHTMLAttributes, RestPropsState } from "../shared/dom-props";

import { fillSlot, type SlotContent } from "../shared/fill-slot";
import { nameElement } from "../shared/name-element";
import { VanillaView } from "../shared/vanilla-view";
import "./Input.css";

export interface InputOwnProps {
    name?: string;
    onChange?: (value: string) => void;
    onKeyDown?: (event: KeyboardEvent) => void;
    size?: "small";
    /** `accent` for a search text that is in effect. */
    tone?: "accent";
    /** Stands in the input, before the text. */
    startSlot?: SlotContent;
    /** Stands in the input, after the text. */
    endSlot?: SlotContent;
    /**
     * A formatted, read-only rendering of the value, drawn over the text while the field does not
     * have focus (the browser URL bar emphasises the host this way). It ignores the mouse: the field
     * keeps its size and the real value, so clicks, focus, selection, copy and automation reach it.
     */
    display?: SlotContent;
    /** The value is wrong or missing. */
    invalid?: boolean;
    /** `false`: no x to empty it when the mouse is on it. */
    clearable?: boolean;
    /** Default: as wide as its container. */
    width?: number | string;
    minWidth?: number | string;
    maxWidth?: number | string;
}

export interface InputProps
    extends Pick<NativeInputHTMLAttributes<HTMLInputElement>,
        | "autoFocus"
        | "checked"
        | "defaultValue"
        | "disabled"
        | "readOnly"
        | "type"
        | "value"
        | "min"
        | "max"
        | "step"
        | "placeholder"
        | "autoComplete"
        | "onClick"
        | "onFocus"
        | "onBlur"
        | "onContextMenu"
        | `aria-${string}`
        | `data-${string}`
    > , InputOwnProps{
}

type SlotKind = "start" | "end" | "display";
const SLOT_PARTS: Record<SlotKind, string> = { start: "start-slot", end: "end-slot", display: "display" };

function hasSlot(value: SlotContent): boolean {
    return value !== undefined && value !== null && value !== false;
}

const INPUT_OWN_KEYS = ["name", "onChange", "onKeyDown", "size", "tone", "startSlot", "endSlot", "display", "invalid", "clearable", "width", "minWidth", "maxWidth"] as const satisfies readonly (keyof InputOwnProps)[];
const checkedOwnKeys: CompleteKeys<InputOwnProps, typeof INPUT_OWN_KEYS> = INPUT_OWN_KEYS;
const INPUT_LEGACY_KEYS = ["disabled", "readOnly", "value", "defaultValue", "checked", "autoFocus"] as const satisfies readonly (keyof InputProps)[];



/** The kit's input, which is a class on a box around a native one, with a name, slots and a formatted rendering. */
export class InputView extends VanillaView<InputProps> {
    private readonly field: HTMLInputElement;
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private readonly slotHosts = new Map<SlotKind, HTMLDivElement>();
    private readonly slotCleanups = new Map<SlotKind, () => void>();
    /**
     * The last value handed to `fillSlot` per slot. `updateSlot` is called on every update, so this
     * gate avoids a new fill generation for an unchanged value. It is also useful for text and
     * fragment values, which `fillSlot` deliberately does not compare by content.
     *
     * Safe for both arms. The same `Node` means the same content, and an inline subtree value is
     * always new, so a genuinely changed subtree has a new identity.
     */
    private readonly appliedSlots = new Map<SlotKind, SlotContent>();
    private previousAutoFocus = false;

    public constructor(props: InputProps) {
        super(props, document.createElement("div"));
        this.root.className = "pk-input";
        this.field = document.createElement("input");
    }

    public get inputElement(): HTMLInputElement {
        return this.field;
    }

    protected onMount(): void {
        this.root.append(this.field);
        this.applyConstructionRestProps(this.props);
        this.applyProps(this.props);
        this.updateSlots(this.props);
        this.listen(this.field, "input", this.handleInput);
        this.listen(this.field, "keydown", this.handleKeyDown);

        this.own(() => this.clearSlots());
        this.own(() => clearRestListeners(this.field, this.restPropsState));
    }

    protected onUpdate(props: InputProps): void {
        this.applyProps(props);
        this.updateTargetedRestProps(props);
        this.updateSlots(props);
    }

    protected onDispose(): void {
        this.clearSlots();
        clearRestListeners(this.field, this.restPropsState);
    }

    private applyProps(props: InputProps): void {
        const {
            name,
            size,
            tone,
            disabled,
            readOnly,
            invalid,
            clearable,
            width,
            minWidth,
            maxWidth,
            value,
            defaultValue,
            checked,
            autoFocus,
        } = props;

        nameElement(this, "input", name);
        setOrRemoveAttr(this.root, "data-size", size);
        setOrRemoveAttr(this.root, "data-tone", tone);
        toggleAttr(this.root, "data-disabled", Boolean(disabled));
        toggleAttr(this.root, "data-readonly", Boolean(readOnly));
        toggleAttr(this.root, "data-has-display", hasSlot(props.display));

        setOrRemoveAttr(this.field, "aria-invalid", invalid ? "true" : undefined);
        setOrRemoveAttr(this.field, "data-clearable", clearable === false ? "false" : undefined);
        this.field.disabled = Boolean(disabled);
        this.field.readOnly = Boolean(readOnly);

        if (value !== undefined && String(value) !== this.field.value) {
            this.field.value = String(value);
        }
        if (defaultValue !== undefined && this.field.defaultValue !== String(defaultValue)) {
            this.field.defaultValue = String(defaultValue);
        }
        if (checked !== undefined && this.field.checked !== Boolean(checked)) {
            this.field.checked = Boolean(checked);
        }

        const { style } = this.root;
        style.width = cssLength(width) ?? "";
        style.minWidth = cssLength(minWidth) ?? "";
        style.maxWidth = cssLength(maxWidth) ?? "";

        if (autoFocus && !this.previousAutoFocus) {
            this.field.focus();
        }
        this.previousAutoFocus = Boolean(autoFocus);
    }

    private applyConstructionRestProps(props: InputProps): void {
        const rest = splitProps(props, [...checkedOwnKeys, ...INPUT_LEGACY_KEYS] as const);
        applyRestProps(this.field, rest as Record<string, unknown>, this.restPropsState);
    }

    private updateTargetedRestProps(props: InputProps): void {
        const rest = props as Record<string, unknown>;
        setRestProp(this.field, "placeholder", rest.placeholder, this.restPropsState);
        setRestProp(this.field, "autoComplete", rest.autoComplete, this.restPropsState);
        setRestProp(this.field, "aria-label", rest["aria-label"], this.restPropsState);
        setRestProp(this.field, "aria-labelledby", rest["aria-labelledby"], this.restPropsState);
        setRestProp(this.field, "aria-haspopup", rest["aria-haspopup"], this.restPropsState);
        setRestProp(this.field, "aria-expanded", rest["aria-expanded"], this.restPropsState);
        setRestProp(this.field, "aria-autocomplete", rest["aria-autocomplete"], this.restPropsState);
        setRestProp(this.field, "aria-controls", rest["aria-controls"], this.restPropsState);
        setRestProp(this.field, "aria-activedescendant", rest["aria-activedescendant"], this.restPropsState);
        setRestProp(this.field, "onClick", rest.onClick, this.restPropsState);
        setRestProp(this.field, "onFocus", rest.onFocus, this.restPropsState);
        setRestProp(this.field, "onBlur", rest.onBlur, this.restPropsState);
        setRestProp(this.field, "onContextMenu", rest.onContextMenu, this.restPropsState);
    }

    private updateSlots(props: InputProps): void {
        this.updateSlot("start", props.startSlot);
        this.updateSlot("end", props.endSlot);
        this.updateSlot("display", props.display);
    }

    private updateSlot(kind: SlotKind, value: SlotContent): void {
        const present = hasSlot(value);
        const host = this.slotHosts.get(kind);

        if (!present) {
            this.slotCleanups.get(kind)?.();
            this.slotCleanups.delete(kind);
            this.appliedSlots.delete(kind);
            host?.remove();
            this.slotHosts.delete(kind);
            return;
        }

        // `host` is undefined on the first application, which must always run.
        if (host && this.appliedSlots.get(kind) === value) return;
        const nextHost = host ?? this.createSlotHost(kind);
        this.appliedSlots.set(kind, value);
        this.slotCleanups.set(kind, fillSlot(nextHost, value));
    }

    private createSlotHost(kind: SlotKind): HTMLDivElement {
        const host = document.createElement("div");
        host.dataset.part = SLOT_PARTS[kind];
        if (kind === "start") this.root.insertBefore(host, this.field);
        else if (kind === "display") {
            // A visual copy of the value: assistive tech and snapshots read the field itself.
            host.setAttribute("aria-hidden", "true");
            this.field.after(host);
        }
        else this.root.append(host);
        this.slotHosts.set(kind, host);
        return host;
    }

    private clearSlots(): void {
        for (const cleanup of this.slotCleanups.values()) cleanup();
        this.slotCleanups.clear();
        this.appliedSlots.clear();
        for (const host of this.slotHosts.values()) host.remove();
        this.slotHosts.clear();
    }

    private readonly handleInput = (event: Event): void => {
        this.props.onChange?.((event.currentTarget as HTMLInputElement).value);
    };

    private readonly handleKeyDown = (event: KeyboardEvent): void => {
        this.props.onKeyDown?.(event);
    };
}
