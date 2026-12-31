import { NativeProps, type NativeButtonAttributes } from "../view/dom-props";
import { fillSlot, type SlotContent } from "../view/fill-slot";
import { nameElement } from "../view/name-element";
import { setData } from "../view/set-data";
import { iconElementOf, type IconRef } from "../view/slots";
import { VanillaView } from "../view/vanilla-view";

interface ButtonOwnProps {
    name?: string;
    title?: string;
    disabled?: boolean;
    /** Without one it is a normal button. `quiet` has no ground until the mouse is over it. */
    variant?: "primary" | "quiet" | "danger";
    size?: "small" | "large";
    icon?: IconRef;
    children?: SlotContent;
}

export interface ButtonProps extends NativeButtonAttributes, ButtonOwnProps {}

const OWN: Record<keyof ButtonOwnProps | "type", true> = {
    name: true, title: true, disabled: true, variant: true, size: true, icon: true, children: true, type: true,
};

/** The kit's button, which is a class on a native button, as a view with an icon, a tooltip and a name. */
export class ButtonView extends VanillaView<ButtonProps> {
    private readonly native = new NativeProps(this.root, OWN);
    private readonly label = document.createElement("span");
    private labelCleanup: (() => void) | undefined;
    private icon: IconRef | undefined;
    private iconElement: Element | undefined;
    /** While the mouse is on the button, the kit has the title. */
    private title = "";

    public constructor(props: ButtonProps) {
        super(props, document.createElement("button"));
        this.root.classList.add("pk-button");
    }

    protected onMount(): void {
        this.root.append(this.label);
        this.applyProps(this.props);
        this.own(() => this.labelCleanup?.());
        this.own(() => this.native.clear());
    }

    protected onUpdate(props: ButtonProps): void {
        this.applyProps(props);
    }

    private applyProps(props: ButtonProps): void {
        const button = this.root as HTMLButtonElement;
        this.native.apply(props);
        button.type = props.type ?? "button";
        button.disabled = Boolean(props.disabled);
        if ((props.title ?? "") !== this.title) button.title = this.title = props.title ?? "";
        nameElement(this, "button", props.name);
        setData(button.dataset, "variant", props.variant);
        setData(button.dataset, "size", props.size);
        setData(button.dataset, "disabled", props.disabled ? "" : undefined);
        this.showIcon(props.icon);
        // A text has a box, by which an agent can click it: `text="Save"` finds this element. Anything else lies in the button itself.
        this.label.style.display = typeof props.children === "string" && props.children ? "" : "contents";
        // `fillSlot` owns the transition between contents: it must not be cleared before.
        this.labelCleanup = fillSlot(this.label, props.children);
    }

    /** The icon is a direct child of the button, because the kit draws it by that. */
    private showIcon(icon: IconRef | undefined): void {
        if (icon === this.icon && this.iconElement?.parentNode === this.root) return;
        if (this.iconElement?.parentNode === this.root) this.iconElement.remove();
        this.icon = icon;
        this.iconElement = iconElementOf(icon);
        if (this.iconElement) this.label.before(this.iconElement);
    }
}
