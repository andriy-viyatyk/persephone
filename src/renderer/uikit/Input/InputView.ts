import { cssLength, NativeProps, type NativeInputAttributes } from "../shared/dom-props";
import { fillSlot, type SlotContent } from "../shared/fill-slot";
import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { VanillaView } from "../shared/vanilla-view";
import "./Input.css";

interface InputOwnProps {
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
}

export interface InputProps extends NativeInputAttributes, InputOwnProps {}

type SlotKind = "start" | "end" | "display";
const SLOT_PARTS: Record<SlotKind, string> = { start: "start-slot", end: "end-slot", display: "display" };

function hasSlot(value: SlotContent): boolean {
    return value !== undefined && value !== null && value !== false;
}

const OWN: Record<keyof InputOwnProps | "disabled" | "readOnly" | "value" | "defaultValue" | "checked" | "autoFocus", true> = {
    name: true, onChange: true, onKeyDown: true, size: true, tone: true, startSlot: true, endSlot: true, display: true, invalid: true, clearable: true,
    width: true, disabled: true, readOnly: true, value: true, defaultValue: true, checked: true, autoFocus: true,
};

/** The kit's input, which is a class on a box around a native one, with a name, slots and a formatted rendering. */
export class InputView extends VanillaView<InputProps> {
    private readonly field: HTMLInputElement;
    private readonly native: NativeProps;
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
        this.native = new NativeProps(this.field, OWN);
    }

    public get inputElement(): HTMLInputElement {
        return this.field;
    }

    protected onMount(): void {
        this.root.append(this.field);
        this.applyProps(this.props);
        this.updateSlots(this.props);
        this.listen(this.field, "input", this.handleInput);
        this.listen(this.field, "keydown", this.handleKeyDown);

        this.own(() => this.clearSlots());
        this.own(() => this.native.clear());
    }

    protected onUpdate(props: InputProps): void {
        this.applyProps(props);
        this.updateSlots(props);
    }

    protected onDispose(): void {
        this.clearSlots();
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
            value,
            defaultValue,
            checked,
            autoFocus,
        } = props;

        this.native.apply({ ...props, "aria-invalid": invalid || undefined });
        nameElement(this, "input", name);
        setData(this.root.dataset, "size", size);
        setData(this.root.dataset, "tone", tone);
        this.root.toggleAttribute("data-disabled", Boolean(disabled));
        this.root.toggleAttribute("data-readonly", Boolean(readOnly));
        this.root.toggleAttribute("data-has-display", hasSlot(props.display));

        setData(this.field.dataset, "clearable", clearable === false ? "false" : undefined);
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

        this.root.style.width = cssLength(width);

        if (autoFocus && !this.previousAutoFocus) {
            this.field.focus();
        }
        this.previousAutoFocus = Boolean(autoFocus);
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
