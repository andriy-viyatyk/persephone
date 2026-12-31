import { NativeProps, type NativeButtonAttributes } from "../shared/dom-props";
import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { iconElementOf, type IconRef } from "../shared/slots";
import { VanillaView } from "../shared/vanilla-view";

interface IconButtonOwnProps {
    name?: string;
    /** Also what the button is called, when there is no `aria-label`. */
    title?: string;
    disabled?: boolean;
    icon: IconRef;
    size?: "small";
    /** For a button that switches something on and off: whether it is on. */
    pressed?: boolean;
    /** The icon shows a state, such as a bookmark that is set. */
    tone?: "accent" | "success" | "warning" | "danger" | "info";
    /** Not seen until the mouse is over the panel with `revealChildrenOnHover`. */
    hideUntilParentHover?: boolean;
}

export interface IconButtonProps extends NativeButtonAttributes, IconButtonOwnProps {}

const OWN: Record<keyof IconButtonOwnProps | "type", true> = {
    name: true, title: true, disabled: true, icon: true, size: true, pressed: true, tone: true, hideUntilParentHover: true, type: true,
};

/** The kit's icon button, which is a class on a native button, as a view with an icon, a tooltip and a name. */
export class IconButtonView extends VanillaView<IconButtonProps> {
    private readonly native = new NativeProps(this.root, OWN);
    private icon: IconRef | undefined;
    private iconElement: Element | undefined;
    /** While the mouse is on the button, the kit has the title. */
    private title = "";

    public constructor(props: IconButtonProps) {
        super(props, document.createElement("button"));
        this.root.classList.add("pk-icon-button");
    }

    protected onMount(): void {
        this.applyProps(this.props);
        this.own(() => this.native.clear());
    }

    protected onUpdate(props: IconButtonProps): void {
        this.applyProps(props);
    }

    private applyProps(props: IconButtonProps): void {
        const { name, title, size, pressed, tone, disabled, hideUntilParentHover } = props;
        const button = this.root as HTMLButtonElement;
        this.native.apply({ "aria-pressed": pressed, ...props, "aria-label": props["aria-label"] ?? title });
        button.type = props.type ?? "button";
        button.disabled = Boolean(disabled);
        if ((title ?? "") !== this.title) button.title = this.title = title ?? "";
        nameElement(this, "icon-button", name);
        setData(button.dataset, "size", size);
        setData(button.dataset, "tone", tone);
        setData(button.dataset, "disabled", disabled ? "" : undefined);
        setData(button.dataset, "visibility", hideUntilParentHover ? "parent-hover" : undefined);
        this.showIcon(props.icon);
    }

    /** A parent hands its props down at every update, so an icon that is the same is not drawn again. */
    private showIcon(icon: IconRef): void {
        if (icon === this.icon && this.iconElement?.parentNode === this.root) return;
        if (this.iconElement?.parentNode === this.root) this.iconElement.remove();
        this.icon = icon;
        this.iconElement = iconElementOf(icon);
        if (this.iconElement) this.root.prepend(this.iconElement);
    }
}
