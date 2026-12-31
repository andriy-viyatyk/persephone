import { IconButtonView, type IconButtonProps } from "../IconButton/IconButtonView";
import { InputView, type InputProps } from "../Input/InputView";
import { PopoverView, type PopoverViewProps } from "../Popover/PopoverView";
import { cssLength, setOrRemoveAttr, toggleAttr } from "./dom-props";
import { VanillaView, type IMountableView } from "./vanilla-view";

const OPEN_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Enter", " "]);

export interface DropdownFieldProps {
    open: boolean;
    /** No click, key or chevron can open or use the list. */
    blocked: boolean;
    /** The field is typed into: the first edit of a closed field replaces the shown label. */
    typeable: boolean;
    /** value, size, placeholder, disabled, readOnly, onChange and aria-* of the field. The helper adds
     *  onClick, aria-expanded and endSlot (the chevron). */
    input: InputProps;
    popup: { name?: string; matchAnchorWidth: boolean; scroll: boolean };
    content: (host: HTMLElement) => IMountableView;
    onOpen(): void;
    onClose(): void;
    /** Escape on an open list, after onClose. */
    onEscape?(): void;
    /** Keys while the list is open, except Escape. */
    onListKey?(event: KeyboardEvent): void;
}

/**
 * The field of a dropdown: an input with a chevron button, the popover of its list, and the one rule for what opens it.
 * A click, the chevron or a key opens it; focus never does.
 *
 * It adopts the composing view's root, so the input and the popover are direct children of the `select` / `multiselect`
 * element.
 */
export class DropdownFieldView extends VanillaView<DropdownFieldProps> {
    private readonly chevron: IconButtonView;
    private readonly input: InputView;
    private readonly popover: PopoverView;
    /** The open list's root in the overlay layer, or null while closed. */
    private listRoot: HTMLDivElement | null = null;

    public constructor(props: DropdownFieldProps, host: HTMLElement) {
        super(props, host);
        this.chevron = this.child(new IconButtonView(this.chevronProps()));
        this.input = this.child(new InputView(this.inputProps()));
        this.popover = this.child(new PopoverView(this.popoverProps()));
    }

    public get inputElement(): HTMLInputElement {
        return this.input.inputElement;
    }

    protected onMount(): void {
        this.listen(document, "focusin", this.handleDocumentFocusIn, { capture: true });
        // The chevron is mounted first: its root is the input's `endSlot`.
        this.chevron.mount();
        this.listen(this.chevron.root, "mousedown", this.keepFocus);
        this.root.append(this.input.root);
        this.input.mount();
        const field = this.input.inputElement;
        this.listen(field, "keydown", this.handleKeyDown);
        this.listen(field, "paste", this.selectLabel);
        this.listen(field, "contextmenu", this.selectLabel);
        this.root.append(this.popover.root);
        this.popover.mount();
        this.sync();
    }

    protected onUpdate(): void {
        this.sync();
    }

    private sync(): void {
        this.root.dataset.state = this.props.open ? "open" : "closed";
        this.input.update(this.inputProps());
        this.chevron.update(this.chevronProps());
        this.popover.update(this.popoverProps());
    }

    private inputProps(): InputProps {
        return {
            ...this.props.input,
            onClick: this.handleClick,
            "aria-expanded": this.props.open,
            endSlot: this.chevron.root,
        };
    }

    private chevronProps(): IconButtonProps {
        return {
            icon: this.props.open ? "chevron-up" : "chevron-down",
            size: "small",
            tabIndex: -1,
            disabled: this.props.blocked,
            onClick: this.handleChevronClick,
        };
    }

    /** Exactly the props `PopoverView` names, never the composing view's rest props. */
    private popoverProps(): PopoverViewProps {
        const { open, popup, typeable, content } = this.props;
        return {
            ...popup,
            open,
            onClose: this.handleClose,
            elementRef: this.root,
            placement: "bottom-start",
            offset: [0, 2],
            // A press on a row or the scrollbar of a typed field leaves the focus in the input.
            onMouseDown: typeable ? this.keepFocus : undefined,
            onFloatingRoot: this.setListRoot,
            contentView: content,
        };
    }

    private readonly setListRoot = (root: HTMLDivElement | null): void => {
        this.listRoot = root;
    };

    private readonly keepFocus = (event: MouseEvent): void => {
        event.preventDefault();
    };

    private readonly handleClose = (): void => {
        this.props.onClose();
    };

    private readonly handleClick = (): void => {
        if (!this.props.open && !this.props.blocked) this.props.onOpen();
    };

    private readonly handleChevronClick = (): void => {
        const { open, blocked } = this.props;
        if (blocked) return;
        // Before opening, so the popover saves this field as the place to give the focus back to.
        this.inputElement.focus();
        if (open) this.props.onClose();
        else this.props.onOpen();
    };

    private readonly handleDocumentFocusIn = (event: FocusEvent): void => {
        if (!this.props.open) return;
        const target = event.target;
        if (target instanceof Node && !this.root.contains(target) && !this.listRoot?.contains(target)) {
            this.props.onClose();
        }
    };

    /** The shown label is not editable text: an edit of a closed field replaces all of it. */
    private readonly selectLabel = (): void => {
        const { open, blocked, typeable } = this.props;
        if (!open && !blocked && typeable) this.inputElement.select();
    };

    private readonly handleKeyDown = (event: KeyboardEvent): void => {
        const { open, blocked } = this.props;
        if (!open) {
            if (blocked) return;
            if (isEditKey(event)) this.selectLabel();
            if (OPEN_KEYS.has(event.key) && !event.ctrlKey && !event.metaKey && !event.isComposing) {
                event.preventDefault();
                this.props.onOpen();
            }
            return;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            this.props.onClose();
            this.props.onEscape?.();
            return;
        }
        this.props.onListKey?.(event);
    };
}

/** A key after which the field's text changes: typing, deleting, a dead key or the start of an IME composition. */
function isEditKey(event: KeyboardEvent): boolean {
    if (event.isComposing) return false;
    if (event.key === "Dead" || event.key === "Process" || event.keyCode === 229) return true;
    if (event.defaultPrevented) return false;
    const typed = (event.key.length === 1 && event.key !== " ") || event.key === "Backspace" || event.key === "Delete";
    return typed && (event.getModifierState("AltGraph") || !(event.ctrlKey || event.altKey || event.metaKey));
}

/** `data-name`, `data-id`, `data-disabled`, `data-readonly` and the three widths of a dropdown root. */
export function applyDropdownRoot(root: HTMLElement, id: string, props: {
    name?: string;
    disabled?: boolean;
    readOnly?: boolean;
    width?: number | string;
    minWidth?: number | string;
    maxWidth?: number | string;
}): void {
    setOrRemoveAttr(root, "data-name", props.name);
    root.setAttribute("data-id", id);
    toggleAttr(root, "data-disabled", !!props.disabled);
    toggleAttr(root, "data-readonly", !!props.readOnly);
    // An unset width leaves the stylesheet's `width: 100%` in charge.
    root.style.width = props.width === undefined ? "" : cssLength(props.width);
    root.style.minWidth = props.minWidth === undefined ? "" : cssLength(props.minWidth);
    root.style.maxWidth = props.maxWidth === undefined ? "" : cssLength(props.maxWidth);
}
