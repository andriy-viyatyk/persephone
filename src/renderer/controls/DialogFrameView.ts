import { Dialog, hasLayerAbove, type DialogButton } from "@persephone-ui/core";
import { nameElement } from "../view/name-element";
import { createIconElement, isIconName, type IconRef } from "../view/slots";
import { VanillaView, type IMountableView } from "../view/vanilla-view";

export interface DialogFrameButton {
    id: string;
    label: string;
    onClick: () => void;
    name?: string;
    variant?: "primary" | "danger";
    icon?: IconRef;
    disabled?: boolean;
    hidden?: boolean;
    /** The safe answer: it has the focus when the dialog opens and there is no `initialFocus`. */
    cancel?: boolean;
    /** On the left, apart from the others. */
    side?: "start";
}

export interface DialogFrameProps {
    name: string;
    title: string;
    icon?: IconRef;
    body: Node | Node[];
    /** Views inside the body. The frame owns them and mounts them in this order. */
    views?: IMountableView[];
    buttons?: DialogFrameButton[];
    /** In pixels. Without them the dialog is as large as its content. */
    width?: number;
    height?: number;
    /** The body reaches the edges: an editor. */
    flush?: boolean;
    /** Escape and the x. The dialog stays until its model closes it. */
    onCancel: () => void;
    /**
     * Enter in an input with one line. Without it Enter does nothing there, so a dialog that sends something out has none:
     * the kit's dialog would press the main button.
     */
    onSubmit?: () => void;
    /** Gets the keys from the body before the dialog does; `preventDefault()` keeps them from it. */
    onKeyDown?: (event: KeyboardEvent) => void;
    /** Default: the `cancel` button, else the first field, else no button. */
    initialFocus?: () => HTMLElement | null | undefined;
    /** Select the text of the focused element. */
    selectInitial?: () => boolean | undefined;
}

/** By its name a button is found again, also by agents and tests. */
function nameOf({ id, name }: DialogFrameButton): string {
    return name ?? id;
}

const TEXT_INPUT_TYPES = new Set(["text", "password", "search", "url", "email", "tel", "number"]);

/** Enter submits a dialog only from an input with one line. */
function isSubmitKey(event: KeyboardEvent): boolean {
    return event.key === "Enter" && !event.repeat && !event.defaultPrevented && !event.isComposing
        && event.target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(event.target.type);
}

function iconElement(icon: IconRef | undefined): Element | undefined {
    if (typeof icon === "string") return isIconName(icon) ? createIconElement(icon) : undefined;
    return icon instanceof Element ? icon : undefined;
}

/**
 * A dialog of the kit for the dialog models of Persephone: it is open from mount to dispose, and only the model closes it.
 * The root is an empty place in the page; the dialog itself is `element`.
 */
export class DialogFrameView extends VanillaView<DialogFrameProps> {
    private readonly dialog: Dialog;
    private readonly body = document.createElement("div");
    private buttons: DialogFrameButton[];

    public constructor(props: DialogFrameProps) {
        super(props, document.createElement("span"));
        this.root.hidden = true;
        this.buttons = (props.buttons ?? []).filter((button) => !button.hidden);
        this.body.className = "dialog-body";
        this.body.toggleAttribute("data-flush", props.flush ?? false);
        this.body.append(...(Array.isArray(props.body) ? props.body : [props.body]));
        this.dialog = nameElement(new Dialog({
            title: props.title,
            icon: iconElement(props.icon),
            content: this.body,
            buttons: this.kitButtons(),
            width: props.width,
            height: props.height,
            onCancel: () => {
                props.onCancel();
                return false;
            },
        }), "dialog", props.name);
        this.child(this.dialog); // first child: disposed first, so the focus goes back while the content is whole
        props.views?.forEach((view) => this.child(view));
    }

    public get element(): HTMLElement {
        return this.dialog.root;
    }

    /** Something was opened above this dialog; it must not take the focus. */
    public get isCovered(): boolean {
        return hasLayerAbove(this.dialog);
    }

    /** The element of the first button with this id. */
    public button(id: string): HTMLElement | undefined {
        const button = this.buttons.find((one) => one.id === id);
        return button && (this.element.querySelector<HTMLElement>(`.pk-dialog-buttons > [data-name=${CSS.escape(nameOf(button))}]`) ?? undefined);
    }

    public setButtons(buttons: DialogFrameButton[]): void {
        this.buttons = buttons.filter((button) => !button.hidden);
        this.dialog.update({ buttons: this.kitButtons() });
    }

    public setTitle(title: string): void {
        this.dialog.update({ title });
    }

    protected onMount(): void {
        const { onKeyDown, onSubmit, views } = this.props;
        if (onKeyDown) this.listen(this.body, "keydown", onKeyDown);
        this.listen(this.body, "keydown", (event) => {
            if (!isSubmitKey(event)) return;
            event.preventDefault();
            onSubmit?.();
        });
        views?.forEach((view) => view.mount());
        this.dialog.open();
        this.takeFocus();
    }

    private takeFocus(): void {
        const { initialFocus, selectInitial } = this.props;
        const cancel = this.buttons.find((button) => button.cancel);
        const target = initialFocus ? initialFocus() ?? this.element : cancel && this.button(cancel.id);
        target?.focus();
        if (selectInitial?.() && target instanceof HTMLInputElement) target.select();
    }

    private kitButtons(): DialogButton[] {
        return this.buttons.map((button) => ({
            label: button.label,
            name: nameOf(button),
            variant: button.variant,
            icon: iconElement(button.icon),
            disabled: button.disabled,
            atStart: button.side === "start",
            onClick: () => {
                button.onClick();
                return false;
            },
        }));
    }
}
