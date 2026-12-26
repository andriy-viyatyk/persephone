import { ButtonView, type ButtonViewProps } from "../Button/ButtonView";
import { createPanelElement } from "../Panel/panel-style";
import type { IconRef } from "../shared/slots";
import { VanillaView, type IMountableView } from "../shared/vanilla-view";
import { createDialogScrollBody, DialogContentView, type DialogContentProps } from "./DialogContentView";
import { DialogView } from "./DialogView";
import { isDialogSubmitKey } from "./dialog-keys";
import "../Button/Button.css";
import "./Dialog.css";

export interface DialogFrameButton {
    /** Identifies the button view across `setButtons` calls. Ids may repeat. */
    id: string;
    label: string;
    onClick: () => void;
    name?: string;
    variant?: ButtonViewProps["variant"];
    icon?: IconRef;
    disabled?: boolean;
    hidden?: boolean;
    /** The safe answer: it has focus when the dialog opens and no `initialFocus` is given. */
    cancel?: boolean;
    /** Left side of the footer. The footer gets its two groups from the buttons given at construction. */
    side?: "start";
}

export interface DialogFrameProps
    extends Pick<DialogContentProps, "width" | "height" | "minWidth" | "maxWidth" | "maxHeight"> {
    /** `data-name` of the dialog root. */
    name: string;
    title: string;
    icon?: IconRef;
    body: Node | Node[];
    /** Views inside the body. The frame owns them and mounts them in this order. */
    views?: IMountableView[];
    /** Footer buttons. Omit for a dialog whose buttons are part of its body. */
    buttons?: DialogFrameButton[];
    /** Escape and the header X. */
    onCancel: () => void;
    cancelOnBackdrop?: boolean;
    /** Enter in a single-line text input. */
    onSubmit?: () => void;
    /** Runs first for every key; `preventDefault()` stops the frame's Escape and Enter handling. */
    onKeyDown?: (event: KeyboardEvent) => void;
    /**
     * First focus: a button id, or a function that returns an element (nothing: no button). Default: the `cancel`
     * button, else no button. Every first focus goes through `DialogView`, so a covered dialog never takes it:
     * a body element has no `autoFocus` of its own.
     */
    initialFocus?: string | (() => HTMLElement | null | undefined);
    /** Select the text of the focused element. */
    selectInitial?: boolean | (() => boolean | undefined);
}

export class DialogFrameView extends VanillaView<DialogFrameProps> {
    private readonly dialog: DialogView;
    private readonly content: DialogContentView;
    private readonly startHost: HTMLDivElement | undefined;
    private readonly endHost: HTMLDivElement | undefined;
    private readonly buttonViews = new Map<string, ButtonView>();
    private buttons: DialogFrameButton[];
    private built = false;

    public constructor(props: DialogFrameProps) {
        const fragment = document.createDocumentFragment();
        fragment.append(createDialogScrollBody(Array.isArray(props.body) ? props.body : [props.body]));
        let startHost: HTMLDivElement | undefined;
        let endHost: HTMLDivElement | undefined;
        if (props.buttons) {
            if (props.buttons.some((button) => button.side === "start")) {
                startHost = createPanelElement({ direction: "row", gap: "sm" }, []);
                endHost = createPanelElement({ direction: "row", gap: "sm" }, []);
                fragment.append(createPanelElement(
                    { direction: "row", align: "center", justify: "between", padding: "md" },
                    [startHost, endHost],
                ));
            } else {
                endHost = createPanelElement({ direction: "row", justify: "end", gap: "sm", padding: "md" }, []);
                fragment.append(endHost);
            }
        }
        const content = new DialogContentView({
            title: props.title,
            icon: props.icon,
            onClose: props.onCancel,
            width: props.width,
            height: props.height,
            minWidth: props.minWidth,
            maxWidth: props.maxWidth,
            maxHeight: props.maxHeight,
            children: fragment,
        });
        // `this` does not exist before `super()`. A holder object passes `prefer-const` and `no-this-alias`.
        const holder: { frame?: DialogFrameView } = {};
        const dialog = new DialogView({
            name: props.name,
            onKeyDown: (event) => holder.frame?.handleKeyDown(event),
            onEscape: props.onCancel,
            onBackdropClick: props.cancelOnBackdrop ? props.onCancel : undefined,
            initialFocus: () => holder.frame?.focusTarget(),
            children: content.root,
        });

        super(props, dialog.root);
        holder.frame = this;
        this.startHost = startHost;
        this.endHost = endHost;
        this.buttons = props.buttons ?? [];
        this.dialog = this.child(dialog); // first child: disposed first, so focus is restored while content is whole
        this.content = this.child(content);
        props.views?.forEach((view) => this.child(view));
    }

    /** True when a dialog or menu was opened above this dialog; it must not take the focus. */
    public get isCovered(): boolean { return this.dialog.isCovered; }

    /** The element of the first button with this id. */
    public button(id: string): HTMLElement | undefined {
        return this.buttonViews.get(`${id}\u00000`)?.root;
    }

    public setButtons(buttons: DialogFrameButton[]): void {
        this.buttons = buttons;
        if (this.built) this.syncButtons();
    }

    public setTitle(title: string): void {
        this.content.setTitle(title);
    }

    protected onMount(): void {
        this.props.views?.forEach((view) => view.mount());
        this.built = true;
        this.syncButtons(); // before the dialog mounts, so the first focus finds its button
        this.content.mount();
        this.dialog.mount();
    }

    private syncButtons(): void {
        if (!this.endHost) return;
        const count = new Map<string, number>();
        const keyed = this.buttons.map((button) => {
            const index = count.get(button.id) ?? 0;
            count.set(button.id, index + 1);
            return { key: `${button.id}\u0000${index}`, button };
        });
        const live = new Set(keyed.map(({ key }) => key));
        const focused = document.activeElement;
        const focusedKey = [...this.buttonViews].find(([, view]) => view.root === focused)?.[0];
        for (const [key, view] of this.buttonViews) {
            if (live.has(key)) continue;
            this.buttonViews.delete(key);
            this.releaseChild(view);
        }
        let start = 0;
        let end = 0;
        for (const { key, button } of keyed) {
            const props: ButtonViewProps = {
                name: button.name,
                variant: button.variant,
                icon: button.icon,
                disabled: button.disabled,
                onClick: button.onClick,
                children: button.label,
            };
            let view = this.buttonViews.get(key);
            if (view) view.update(props);
            else {
                view = this.child(new ButtonView(props));
                view.mount();
                this.buttonViews.set(key, view);
            }
            view.root.hidden = Boolean(button.hidden);
            const inStart = button.side === "start" && this.startHost !== undefined;
            const host = inStart ? this.startHost! : this.endHost;
            const position = inStart ? start++ : end++;
            // Move only when needed: moving a focused button would blur it.
            if (host.children[position] !== view.root) host.insertBefore(view.root, host.children[position] ?? null);
        }
        // A pressed button that is now disabled or gone would leave the focus on <body>, where Escape does nothing.
        const kept = keyed.find(({ key }) => key === focusedKey)?.button;
        if (focusedKey !== undefined && (!kept || kept.disabled || kept.hidden)) this.root.focus();
    }

    private handleKeyDown(event: KeyboardEvent): void {
        this.props.onKeyDown?.(event);
        const submit = this.props.onSubmit;
        if (!submit || !isDialogSubmitKey(event)) return;
        // Before the call: submit may close the dialog, and Enter's default action would then press the control
        // that focus is restored to.
        event.preventDefault();
        submit();
    }

    /** Never an affirmative button by itself: the named element, else the cancel button, else the dialog. */
    private focusTarget(): HTMLElement {
        const { initialFocus, selectInitial } = this.props;
        let element: HTMLElement | null | undefined;
        if (typeof initialFocus === "function") element = initialFocus();
        else {
            const id = initialFocus || this.buttons.find((button) => button.cancel)?.id;
            element = id === undefined ? undefined : this.button(id);
        }
        const select = typeof selectInitial === "function" ? selectInitial() : selectInitial;
        if (element && select) {
            element.focus();
            (element as HTMLInputElement).select?.();
        }
        return element ?? this.root;
    }
}
