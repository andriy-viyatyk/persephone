import { applyRestProps, clearRestListeners, createRestPropsState, splitProps, type CompleteKeys, NativeButtonHTMLAttributes, RestPropsState } from "../shared/dom-props";

import { attachTooltip, type TooltipAttachment } from "../Tooltip/attach-tooltip";
import { createIconElement, createIconPlaceholderElement, isIconName } from "../shared/slots";
import { fillSlot } from "../shared/fill-slot";
import { VanillaView } from "../shared/vanilla-view";
import type { IconRef } from "../shared/slots";
import { setData } from "../shared/set-data";

export interface IconButtonOwnProps {
    name?: string;
    title?: string;
    onClick?: (event: MouseEvent) => void;
    disabled?: boolean;
    // DOM Node icons support registry-excluded language icons.
    icon: IconRef;
    size?: "small";
    /** `danger` turns red under the mouse. */
    variant?: "danger";
    /** For a button that switches something on and off: whether it is on. */
    pressed?: boolean;
    /** The icon shows a state, such as a bookmark that is set. */
    tone?: "accent" | "success" | "warning" | "danger" | "info";
    hideUntilParentHover?: boolean;
}



export interface IconButtonProps extends Pick<NativeButtonHTMLAttributes<HTMLButtonElement>, "autoFocus" | "type" | "hidden" | "role" | "tabIndex" | "children" | `aria-${string}` | `data-${string}`> , IconButtonOwnProps{
}

export type IconButtonViewProps = IconButtonProps;

const ICONBUTTON_OWN_KEYS = ["name", "title", "onClick", "disabled", "icon", "size", "variant", "pressed", "tone", "hideUntilParentHover"] as const satisfies readonly (keyof IconButtonOwnProps)[];
const checkedOwnKeys: CompleteKeys<IconButtonOwnProps, typeof ICONBUTTON_OWN_KEYS> = ICONBUTTON_OWN_KEYS;
const ICONBUTTON_LEGACY_KEYS = ["hidden", "children"] as const satisfies readonly (keyof IconButtonProps)[];



export class IconButtonView extends VanillaView<IconButtonViewProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private readonly iconHost = document.createElement("span");
    private iconCleanup: (() => void) | undefined;
    /**
     * The last icon *name* written to the host. A composed parent pushes props on every update —
     * `Select`'s chevron once per keystroke — and `createIconElement` would rebuild the `svg`
     * each time.
     */
    private appliedIconName: string | undefined;
    private appliedIconNode: Node | undefined;
    private tooltip: TooltipAttachment | undefined;

    public constructor(props: IconButtonViewProps) {
        super(props, document.createElement("button"));
        this.root.classList.add("pk-icon-button");
        this.iconHost.dataset.part = "icon";
        this.iconHost.style.display = "contents";
    }

    protected onMount(): void {
        this.applyProps(this.props);
        this.root.append(this.iconHost);
        this.updateIcon(this.props.icon);
        this.listen(this.root, "click", this.handleClick);
        this.tooltip = attachTooltip(this.root, { content: this.props.title ?? null });
        this.own(() => this.tooltip?.dispose());
        this.own(() => this.clearIcon());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    protected onUpdate(props: IconButtonViewProps): void {
        this.applyProps(props);
        this.updateIcon(props.icon);
        this.tooltip?.update({ content: props.title ?? null });
    }

    private applyProps(props: IconButtonViewProps): void {
        const { name, size, variant, pressed, tone, disabled, hidden, hideUntilParentHover } = props;
        const rest = splitProps(props, [...checkedOwnKeys, ...ICONBUTTON_LEGACY_KEYS] as const);
        if (rest["aria-label"] == null && props.title != null) rest["aria-label"] = props.title;
        if (pressed !== undefined) rest["aria-pressed"] = String(pressed);
        applyRestProps(this.root, rest as Record<string, unknown>, this.restPropsState);

        const button = this.root as HTMLButtonElement;
        button.type = props.type ?? "button";
        button.disabled = Boolean(disabled);
        // `hidden` is applied here, not left to the construction-time rest props: a caller that
        // toggles visibility does so on `update()`, and the rest-prop path runs only once.
        button.hidden = Boolean(hidden);
        const { dataset } = button;
        dataset.type = "icon-button";
        setData(dataset, "name", name);
        setData(dataset, "size", size);
        setData(dataset, "variant", variant);
        setData(dataset, "tone", tone);
        setData(dataset, "disabled", disabled ? "" : undefined);
        setData(dataset, "visibility", hideUntilParentHover ? "parent-hover" : undefined);
    }

    /**
     * `fillSlot` owns the transition between icon arms — it must not be
     * pre-cleared, or the cached slot state is discarded and the
     * next call builds a second root on the same element.
     */
    private updateIcon(icon: IconRef): void {
        if (typeof icon === "string") {
            if (this.appliedIconName === icon) return;
            this.appliedIconName = icon;
            this.appliedIconNode = undefined;
            this.iconCleanup = fillSlot(
                this.iconHost,
                isIconName(icon) ? createIconElement(icon) : createIconPlaceholderElement(),
            );
            return;
        }
        if (icon instanceof Node) {
            if (this.appliedIconNode === icon) return;
            this.appliedIconName = undefined;
            this.appliedIconNode = icon;
            this.iconCleanup = fillSlot(this.iconHost, icon);
            return;
        }
    }

    private clearIcon(): void {
        this.iconCleanup?.();
        this.iconCleanup = undefined;
        this.appliedIconName = undefined;
        this.appliedIconNode = undefined;
    }

    private readonly handleClick = (event: MouseEvent): void => {
        this.props.onClick?.(event);
    };
}
