import { applyRestProps, clearRestListeners, createRestPropsState, cssLength, setOrRemoveAttr, splitProps, type CompleteKeys, NativeHTMLAttributes, RestPropsState } from "../shared/dom-props";


import { IconButtonView } from "../IconButton/IconButtonView";
import { createIconElement, createIconPlaceholderElement, isIconName, type IconRef } from "../shared/slots";
import { fillSlot } from "../shared/fill-slot";
import type { SlotContent } from "../shared/fill-slot";
import { SubtreeSwap } from "../shared/subtree-swap";
import { VanillaView } from "../shared/vanilla-view";
import { uikitText } from "../shared/uikit-text";

export interface DialogContentOwnProps {
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances of this primitive in DOM inspector output. Never used for styling. */
    name?: string;
    /** Title text. */
    title?: string;
    /** Optional leading icon in the header. */
    icon?: IconRef;
    /** Close-X button click. When unset, the X is hidden. */
    onClose?: () => void;
    /** Inline buttons rendered between the title and the close X. */
    headerButtons?: SlotContent;
    /** Sizing — pass through to the root element. Numbers → px. */
    width?: number | string;
    height?: number | string;
    minWidth?: number | string;
    maxWidth?: number | string;
    minHeight?: number | string;
    maxHeight?: number | string;
    children?: SlotContent;
}



// --- Types ---

export interface DialogContentProps
    extends Omit<NativeHTMLAttributes<HTMLDivElement>, "style" | "className" | "title" | "children"> , DialogContentOwnProps{
}

const SIZING = [
    ["width", "width"],
    ["height", "height"],
    ["minWidth", "min-width"],
    ["maxWidth", "max-width"],
    ["minHeight", "min-height"],
    ["maxHeight", "max-height"],
] as const;

function hasSlot(value: SlotContent): boolean {
    return value !== undefined && value !== null && value !== false;
}

const DIALOG_OWN_KEYS = ["name", "title", "icon", "onClose", "headerButtons", "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "children"] as const satisfies readonly (keyof DialogContentOwnProps)[];
const checkedOwnKeys: CompleteKeys<DialogContentOwnProps, typeof DIALOG_OWN_KEYS> = DIALOG_OWN_KEYS;
const DIALOG_LEGACY_KEYS = [] as const satisfies readonly (keyof DialogContentProps)[];



/** The part of a dialog that scrolls when the dialog is taller than the window. */
export function createDialogScrollBody(nodes: Node[]): HTMLDivElement {
    const body = document.createElement("div");
    body.dataset.part = "scroll-body";
    body.append(...nodes);
    return body;
}

export class DialogContentView extends VanillaView<DialogContentProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private header: HTMLDivElement | undefined;
    private titleBox: HTMLSpanElement | undefined;
    private iconHost: HTMLSpanElement | undefined;
    private headerButtonsHost: HTMLSpanElement | undefined;
    private bodyHost: HTMLDivElement | undefined;
    private iconCleanup: (() => void) | undefined;
    private headerButtonsCleanup: (() => void) | undefined;
    private childrenCleanup: (() => void) | undefined;
    private closeSwap: SubtreeSwap<"close"> | undefined;
    private closeSwapParent: HTMLElement | undefined;
    private closeView: IconButtonView | undefined;

    public constructor(props: DialogContentProps) {
        super(props, document.createElement("div"));
        this.root.classList.add("dialog-content-shell");
    }

    public setTitle(title: string | undefined): void {
        if (this.titleBox) this.titleBox.textContent = title ?? "";
    }

    protected onMount(): void {
        this.bodyHost = document.createElement("div");
        this.bodyHost.dataset.part = "body";
        this.bodyHost.style.display = "contents";
        this.root.append(this.bodyHost);

        this.applyProps(this.props);
        this.applyConstructionRestProps(this.props);
        this.syncStructure(this.props);
        this.childrenCleanup = fillSlot(this.bodyHost, this.props.children);

        this.own(() => this.childrenCleanup?.());
        this.own(() => this.clearHeaderSlots());
        this.own(() => this.closeSwap?.dispose());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    protected onUpdate(props: DialogContentProps): void {
        this.applyProps(props);
        this.syncStructure(props);
        if (this.bodyHost) this.childrenCleanup = fillSlot(this.bodyHost, props.children);
    }

    protected onDispose(): void {
        this.clearHeaderSlots();
    }

    private applyProps(props: DialogContentProps): void {
        const {
            name,
            title: _title,
            icon: _icon,
            onClose: _onClose,
            headerButtons: _headerButtons,
            width: _width,
            height: _height,
            minWidth: _minWidth,
            maxWidth: _maxWidth,
            minHeight: _minHeight,
            maxHeight: _maxHeight,
            children: _children,
            ..._rest
        } = props;

        const hasHeader = props.title !== undefined
            || props.icon !== undefined
            || props.onClose !== undefined
            || props.headerButtons !== undefined;

        this.root.dataset.type = "dialog-content";
        setOrRemoveAttr(this.root, "data-name", name);
        if (hasHeader) this.root.dataset.hasHeader = "true";
        else delete this.root.dataset.hasHeader;
        this.writeSizing(props);
        this.root.classList.add("dialog-content-shell");
    }

    private applyConstructionRestProps(props: DialogContentProps): void {
        const rest = splitProps(props, [...checkedOwnKeys, ...DIALOG_LEGACY_KEYS] as const);
        applyRestProps(this.root, rest as Record<string, unknown>, this.restPropsState);
    }

    private writeSizing(props: DialogContentProps): void {
        for (const [prop, cssProperty] of SIZING) {
            const value = props[prop];
            if (value === undefined) this.root.style.removeProperty(cssProperty);
            // An inline minimum wins over the window; clamp it, so a narrow window keeps the whole dialog.
            else this.root.style.setProperty(cssProperty,
                prop === "minWidth" ? `min(${cssLength(value)}, calc(100% - 2px))` : cssLength(value));
        }
    }

    private syncStructure(props: DialogContentProps): void {
        const hasHeader = props.title !== undefined
            || props.icon !== undefined
            || props.onClose !== undefined
            || props.headerButtons !== undefined;

        if (!hasHeader) {
            this.clearHeader();
            return;
        }

        if (!this.header || !this.titleBox || !this.closeSwap || !this.bodyHost) {
            this.createHeader();
        }
        this.ensureCloseSwap();

        const header = this.header;
        const titleBox = this.titleBox;
        const bodyHost = this.bodyHost;
        if (!header || !titleBox || !bodyHost) return;
        titleBox.textContent = props.title ?? "";

        this.syncIcon(props.icon);
        this.syncHeaderButtons(props.headerButtons);
        this.syncClose(props.onClose);
        // Keep the body after the header if the header was added during an update.
        if (bodyHost.previousSibling !== header) {
            this.root.insertBefore(header, bodyHost);
        }
    }

    private createHeader(): void {
        const header = document.createElement("div");
        header.dataset.part = "header";
        const titleBox = document.createElement("span");
        titleBox.dataset.part = "title";

        // The icon and the header buttons get their place when a dialog has them: syncIcon, syncHeaderButtons.
        header.append(titleBox);
        this.root.insertBefore(header, this.bodyHost ?? null);
        this.header = header;
        this.titleBox = titleBox;
    }

    private syncIcon(icon: IconRef | undefined): void {
        if (!hasSlot(icon)) {
            this.iconCleanup?.();
            this.iconCleanup = undefined;
            this.iconHost?.remove();
            this.iconHost = undefined;
            return;
        }

        if (!this.iconHost) {
            const header = this.header;
            const titleBox = this.titleBox;
            if (!header || !titleBox) return;
            this.iconHost = document.createElement("span");
            this.iconHost.dataset.part = "icon";
            this.iconHost.style.display = "contents";
            header.insertBefore(this.iconHost, titleBox);
        }

        const content = typeof icon === "string"
            ? (isIconName(icon) ? createIconElement(icon) : createIconPlaceholderElement())
            : icon;
        this.iconCleanup = fillSlot(this.iconHost, content);
    }

    private syncHeaderButtons(buttons: SlotContent): void {
        if (!hasSlot(buttons)) {
            this.headerButtonsCleanup?.();
            this.headerButtonsCleanup = undefined;
            this.headerButtonsHost?.remove();
            this.headerButtonsHost = undefined;
            return;
        }

        if (!this.headerButtonsHost) {
            const header = this.header;
            if (!header) return;
            this.headerButtonsHost = document.createElement("span");
            this.headerButtonsHost.dataset.part = "header-buttons";
            this.headerButtonsHost.style.display = "contents";
            const before = this.closeView?.root ?? null;
            header.insertBefore(this.headerButtonsHost, before);
        }
        this.headerButtonsCleanup = fillSlot(this.headerButtonsHost, buttons);
    }

    private syncClose(onClose: (() => void) | undefined): void {
        if (!this.closeSwap) return;
        if (!onClose) {
            this.closeView = undefined;
            this.closeSwap.clear();
            return;
        }

        const closeProps = {
            size: "small" as const,
            icon: "close" as const,
            onClick: onClose,
            "aria-label": uikitText("close"),
        };
        if (this.closeView) {
            this.closeView.update(closeProps);
            return;
        }

        let created: IconButtonView | undefined;
        this.closeSwap.set("close", () => {
            created = new IconButtonView(closeProps);
            return created;
        });
        if (created) {
            this.closeView = created;
            created.mount();
        }
    }

    private clearHeader(): void {
        this.closeView = undefined;
        this.closeSwap?.clear();
        this.clearHeaderSlots();
        this.header?.remove();
        this.header = undefined;
        this.titleBox = undefined;
    }

    private ensureCloseSwap(): void {
        const parent = this.header ?? this.root;
        if (this.closeSwap && this.closeSwapParent === parent) return;
        this.closeSwap?.dispose();
        this.closeSwap = new SubtreeSwap(parent);
        this.closeSwapParent = parent;
    }

    private clearHeaderSlots(): void {
        this.iconCleanup?.();
        this.iconCleanup = undefined;
        this.headerButtonsCleanup?.();
        this.headerButtonsCleanup = undefined;
        this.iconHost?.remove();
        this.iconHost = undefined;
        this.headerButtonsHost?.remove();
        this.headerButtonsHost = undefined;
    }

}
