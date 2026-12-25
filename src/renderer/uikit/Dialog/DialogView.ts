import { fillSlot, type SlotContent } from "../shared/fill-slot";
import {
    applyRestProps,
    clearRestListeners,
    createRestPropsState,
    type NativeHTMLAttributes,
    type RestPropsState,
    setOrRemoveAttr,
    splitProps,
    type CompleteKeys,
} from "../shared/dom-props";
import { overlayRegistry } from "../shared/overlayRegistry";
import { captureFocus, type FocusHandle } from "../shared/focus-restore";
import { afterPaint } from "../../core/utils/scheduling";
import { VanillaView } from "../shared/vanilla-view";

// --- Types ---

export type DialogPosition = "center" | "right";

export interface DialogOwnProps {
    /**
     * Escape shorthand. DialogView calls onKeyDown first. If onKeyDown calls preventDefault(),
     * onEscape is not called. If both hooks are supplied, onKeyDown runs first for every key;
     * for an unhandled Escape, DialogView prevents default and then calls onEscape. Non-Escape
     * keys never call onEscape.
     */
    onEscape?: () => void;
    onKeyDown?: (event: KeyboardEvent) => void;
    onClick?: (event: MouseEvent) => void;
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances of this primitive in DOM inspector output. Never used for styling. */
    name?: string;
    /** Where to anchor the dialog body. Default: "center". */
    position?: DialogPosition;
    /** Click on the backdrop (outside the dialog body). */
    onBackdropClick?: () => void;
    /**
     * Element that gets the first focus, given after paint unless something inside the dialog already has focus or
     * another surface covers it. Default: the first focusable child outside the header. Return the dialog root to
     * focus no button.
     */
    initialFocus?: () => HTMLElement | null | undefined;
    children?: SlotContent;
}



export interface DialogProps
    extends Omit<
        NativeHTMLAttributes<HTMLDivElement>,
        "style" | "className" | "children" | "onKeyDown" | "onClick"
    > , DialogOwnProps{
}

const FOCUSABLE_SELECTOR = [
    "button:not([disabled])",
    "[href]",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[tabindex]:not([tabindex='-1'])",
    "[contenteditable='true']",
].join(",");

function getFocusable(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.offsetParent !== null || element === document.activeElement,
    );
}

function getNativeChildren(children: SlotContent): Node | undefined {
    if (children instanceof Node) return children;
    if (!Array.isArray(children) || !children.every((child) => child instanceof Node)) {
        return undefined;
    }
    const fragment = document.createDocumentFragment();
    children.forEach((child) => {
        if (child instanceof Node) fragment.append(child);
    });
    return fragment;
}

const DIALOG_OWN_KEYS = ["onEscape", "onKeyDown", "onClick", "name", "position", "onBackdropClick", "initialFocus", "children"] as const satisfies readonly (keyof DialogOwnProps)[];
const checkedOwnKeys: CompleteKeys<DialogOwnProps, typeof DIALOG_OWN_KEYS> = DIALOG_OWN_KEYS;
const DIALOG_LEGACY_KEYS = [] as const satisfies readonly (keyof DialogProps)[];

export class DialogView extends VanillaView<DialogProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private childrenHost: HTMLSpanElement | undefined;
    private childrenCleanup: (() => void) | undefined;
    private focusHandle: FocusHandle | undefined;

    public constructor(props: DialogProps) {
        super(props, document.createElement("div"));
        this.root.classList.add("dialog-shell");
    }

    /** True when a surface opened after this dialog is open; the dialog must not take the focus. */
    public get isCovered(): boolean {
        return this.focusHandle?.isCovered ?? false;
    }

    protected onMount(): void {
        // First: before the children can move focus, and first among the disposers so the content is still there.
        const focusHandle = captureFocus({
            root: this.root,
            focusFirst: () => this.focusInitial(),
            takesFocus: true,
            canClose: () => Boolean(this.props.onEscape),
        });
        this.focusHandle = focusHandle;
        this.own(() => focusHandle.release());

        this.applyProps(this.props);
        applyRestProps(this.root, this.getRestProps(this.props), this.restPropsState);
        // Restored after the rest pass for the same reason `position` is: `applyRestProps` writes
        // attributes wholesale, so a stray `class` in the rest bag would replace the structural
        // class rather than add to it. Losing `dialog-shell` costs the shell its
        // `position: absolute` overlay and drops the dialog into normal flow below the page.
        this.root.classList.add("dialog-shell");
        this.root.dataset.position = this.props.position ?? "center";
        this.listen(this.root, "click", this.onClick);
        this.listen(this.root, "keydown", this.onKeyDown);
        // A focused element that is removed or hidden leaves the keyboard on <body>, outside the root's listener.
        this.listen(document, "keydown", this.onStrayKeyDown);

        this.childrenHost = document.createElement("span");
        this.childrenHost.dataset.part = "children-slot";
        this.childrenHost.style.display = "contents";
        this.root.append(this.childrenHost);
        const children = this.props.children;
        const nativeChildren = getNativeChildren(children);
        this.childrenCleanup = fillSlot(this.childrenHost, nativeChildren);

        // A modal suppresses page tooltips for as long as it is open. `overlayRegistry`'s own
        // header names dialogs as one of the surfaces that should do this, but until now only
        // context menus and the data grid ever registered, so a tooltip could sit over an open
        // modal — and a tooltip whose show delay started before the modal opened still fired.
        // Registering the shell also opts *in* any tooltip inside the dialog, which is why the
        // shell is the right element rather than a global flag.
        overlayRegistry.register(this.root);
        this.own(() => overlayRegistry.unregister(this.root));
        this.own(() => this.childrenCleanup?.());
        this.own(() => clearRestListeners(this.root, this.restPropsState));

        this.listen(this.root, "keydown", this.onRepeatedActivation, { capture: true });
        this.own(afterPaint(this.settleFocus));
    }

    protected onUpdate(props: DialogProps): void {
        this.applyProps(props);
        if (this.childrenHost) {
            const children = props.children;
            const nativeChildren = getNativeChildren(children);
            this.childrenCleanup = fillSlot(this.childrenHost, nativeChildren);
        }
    }

    private applyProps(props: DialogProps): void {
        const {
            name,
            position = "center",
            onBackdropClick: _onBackdropClick,
            initialFocus: _initialFocus,
            children: _children,
            onEscape: _onEscape,
            onKeyDown: _onKeyDown,
            onClick: _onClick,
            ..._rest
        } = props;

        // Preserve the legacy rest-wins behavior for general attributes. Position is
        // intentionally restored afterward because it selects the component geometry.
        this.root.dataset.type = "dialog";
        setOrRemoveAttr(this.root, "data-name", name);
        this.root.dataset.position = position;
        this.root.tabIndex = -1;
        this.root.classList.add("dialog-shell");
    }

    private getRestProps(props: DialogProps): Record<string, unknown> {
        const rest = splitProps(props, [...checkedOwnKeys, ...DIALOG_LEGACY_KEYS] as const);
        return rest as Record<string, unknown>;
    }

    private readonly settleFocus = (): void => {
        this.focusHandle?.settle(); // before any focus of our own
        if (this.isCovered) return;
        if (this.root.contains(document.activeElement)) return; // a field already has it (user or the view itself)
        this.focusInitial();
    };

    private focusInitial(): void {
        const target = this.props.initialFocus?.()
            ?? getFocusable(this.root).find((element) => !element.closest('.dialog-content-shell > [data-part="header"]'));
        target?.focus();
        if (!this.root.contains(document.activeElement)) this.root.focus(); // no target, or disabled
    }

    /** A held Enter or Space must not press a button that just received focus. */
    private readonly onRepeatedActivation = (event: KeyboardEvent): void => {
        if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        // A surface above takes it, also one the focus never moved into.
        if (event.key === "Escape" && this.focusHandle?.isUnderClosable) return;
        this.props.onKeyDown?.(event);
        if (event.key === "Escape" && !event.defaultPrevented && this.props.onEscape) {
            event.preventDefault();
            this.props.onEscape();
            return;
        }
        if (event.defaultPrevented || event.key !== "Tab") return;

        const focusables = getFocusable(this.root);
        if (focusables.length === 0) {
            event.preventDefault();
            this.root.focus();
            return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (event.shiftKey) {
            if (active === first || active === this.root || !this.root.contains(active)) {
                event.preventDefault();
                last.focus();
            }
        } else if (active === last || !this.root.contains(active)) {
            event.preventDefault();
            first.focus();
        }
    };

    private readonly onStrayKeyDown = (event: KeyboardEvent): void => {
        if (event.target !== document.body || event.defaultPrevented || this.isCovered) return;
        this.onKeyDown(event);
    };

    private readonly onClick = (event: MouseEvent): void => {
        this.props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.target === this.root) this.props.onBackdropClick?.();
    };
}
