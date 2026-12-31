import { applyRestProps, clearRestListeners, createRestPropsState, setRestProp, splitProps, type CompleteKeys, NativeButtonHTMLAttributes, RestPropsState } from "../shared/dom-props";

import { attachTooltip, type TooltipAttachment } from "../Tooltip/attach-tooltip";
import { createIconElement, createIconPlaceholderElement, isIconName } from "../shared/slots";
import { fillSlot } from "../shared/fill-slot";
import { VanillaView } from "../shared/vanilla-view";
import { setData } from "../shared/set-data";
import type { IconRef } from "../shared/slots";
import type { SlotContent } from "../shared/fill-slot";

export interface ButtonOwnProps {
    /** Optional debug label emitted as `data-name` on the root element. Use to disambiguate
     *  multiple instances of this primitive in DOM inspector output. Never used for styling. */
    name?: string;
    title?: string;
    onKeyDown?: (event: KeyboardEvent) => void;
    disabled?: boolean;
    /** Without one it is a normal button. `quiet` has no ground until the mouse is over it. */
    variant?: "primary" | "quiet" | "danger";
    size?: "small" | "large";
    icon?: IconRef;
    block?: boolean;
    hideUntilParentHover?: boolean;
    children?: SlotContent;
}

export interface ButtonProps extends Pick<NativeButtonHTMLAttributes<HTMLButtonElement>, "autoFocus" | "type" | "onClick" | "role" | "tabIndex" | "hidden" | `aria-${string}` | `data-${string}`> , ButtonOwnProps{
}

export type ButtonViewProps = ButtonProps;

const BUTTON_OWN_KEYS = ["name", "title", "onKeyDown", "disabled", "variant", "size", "icon", "block", "hideUntilParentHover", "children"] as const satisfies readonly (keyof ButtonOwnProps)[];
const checkedOwnKeys: CompleteKeys<ButtonOwnProps, typeof BUTTON_OWN_KEYS> = BUTTON_OWN_KEYS;

/** The kit's button, which is a class on a native button, as a view with an icon, a tooltip and a name. */
export class ButtonView extends VanillaView<ButtonViewProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    /** Not a box of its own, so the gap of the button is between icon and text. */
    private readonly label = document.createElement("span");
    private labelCleanup: (() => void) | undefined;
    private icon: IconRef | undefined;
    private iconNode: Node | undefined;
    private tooltip: TooltipAttachment | undefined;

    public constructor(props: ButtonViewProps) {
        super(props, document.createElement("button"));
        this.root.classList.add("pk-button");
        this.label.style.display = "contents";
    }

    protected onMount(): void {
        applyRestProps(this.root, splitProps(this.props, checkedOwnKeys) as Record<string, unknown>, this.restPropsState);
        this.root.append(this.label);
        this.applyProps(this.props);
        this.listen(this.root, "keydown", this.handleKeyDown);
        this.tooltip = attachTooltip(this.root, {
            content: this.props.title ?? null,
        });
        this.own(() => this.tooltip?.dispose());
        this.own(() => this.labelCleanup?.());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    protected onUpdate(props: ButtonViewProps): void {
        this.applyProps(props);
        this.updateTargetedRestProps(props);
        this.tooltip?.update({ content: props.title ?? null });
    }

    private applyProps(props: ButtonViewProps): void {
        const button = this.root as HTMLButtonElement;
        button.type = props.type ?? "button";
        button.disabled = Boolean(props.disabled);
        const { dataset } = button;
        dataset.type = "button";
        setData(dataset, "name", props.name);
        setData(dataset, "variant", props.variant);
        setData(dataset, "size", props.size);
        setData(dataset, "block", props.block ? "" : undefined);
        setData(dataset, "disabled", props.disabled ? "" : undefined);
        setData(dataset, "visibility", props.hideUntilParentHover ? "parent-hover" : undefined);
        this.updateIcon(props.icon);
        // `fillSlot` owns the transition between contents: it must not be cleared before.
        this.labelCleanup = fillSlot(this.label, props.children);
    }

    /** The icon is a direct child of the button, because the kit draws it by that. */
    private updateIcon(icon: IconRef | undefined): void {
        if (icon === this.icon && this.iconNode?.parentNode === this.root) return;
        if (this.iconNode?.parentNode === this.root) this.root.removeChild(this.iconNode);
        this.icon = icon;
        this.iconNode = typeof icon === "string"
            ? (isIconName(icon) ? createIconElement(icon) : createIconPlaceholderElement())
            : icon;
        if (this.iconNode) this.root.insertBefore(this.iconNode, this.label);
    }

    private updateTargetedRestProps(props: ButtonViewProps): void {
        const rest = props as Record<string, unknown>;
        setRestProp(this.root, "onClick", rest.onClick, this.restPropsState);
        setRestProp(this.root, "role", rest.role, this.restPropsState);
        setRestProp(this.root, "aria-checked", rest["aria-checked"], this.restPropsState);
        setRestProp(this.root, "aria-expanded", rest["aria-expanded"], this.restPropsState);
        setRestProp(this.root, "tabIndex", rest.tabIndex, this.restPropsState);
    }

    private readonly handleKeyDown = (event: KeyboardEvent): void => {
        this.props.onKeyDown?.(event);
    };
}
