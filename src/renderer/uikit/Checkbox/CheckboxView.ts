import { applyRestProps, clearRestListeners, createRestPropsState, splitProps, type CompleteKeys, NativeLabelHTMLAttributes, RestPropsState } from "../shared/dom-props";

import { fillSlot, type SlotContent } from "../shared/fill-slot";
import { createIconElement } from "../shared/slots";
import { VanillaView } from "../shared/vanilla-view";

export interface CheckboxOwnProps {
    /** Optional debug label emitted as `data-name` on the root element. */
    name?: string;
    /** Checked state (controlled). */
    checked: boolean;
    /** Change handler — receives the new boolean value. */
    onChange: (checked: boolean) => void;
    /** Disables interaction. */
    disabled?: boolean;
    children?: SlotContent;
}



export interface CheckboxProps
    extends Pick<NativeLabelHTMLAttributes<HTMLLabelElement>, "onClick" | `aria-${string}` | `data-${string}`> , CheckboxOwnProps{
}

const CHECKBOX_OWN_KEYS = ["name", "checked", "onChange", "disabled", "children"] as const satisfies readonly (keyof CheckboxOwnProps)[];
const checkedOwnKeys: CompleteKeys<CheckboxOwnProps, typeof CHECKBOX_OWN_KEYS> = CHECKBOX_OWN_KEYS;
const CHECKBOX_LEGACY_KEYS = [] as const satisfies readonly (keyof CheckboxProps)[];



export class CheckboxView extends VanillaView<CheckboxProps> {
    private readonly restPropsState: RestPropsState = createRestPropsState();
    private readonly iconHost: HTMLSpanElement;
    private readonly childrenHost: HTMLSpanElement;
    private childrenCleanup: (() => void) | undefined;
    private icon: SVGElement | undefined;

    public constructor(props: CheckboxProps) {
        super(props, document.createElement("label"));
        this.iconHost = document.createElement("span");
        this.iconHost.dataset.part = "icon";
        this.iconHost.setAttribute("aria-hidden", "true");
        this.childrenHost = document.createElement("span");
        this.childrenHost.dataset.part = "children";
        this.childrenHost.style.display = "contents";
    }

    protected onMount(): void {
        this.root.append(this.iconHost, this.childrenHost);
        this.applyConstructionRestProps(this.props);
        this.applyProps(this.props);
        this.updateIcon(this.props.checked);
        this.updateChildren(this.props.children);
        this.listen(this.root, "click", this.handleClick);
        this.listen(this.root, "keydown", this.handleKeyDown);
        this.own(() => this.clearContent());
        this.own(() => clearRestListeners(this.root, this.restPropsState));
    }

    protected onUpdate(props: CheckboxProps): void {
        this.applyProps(props);
        this.updateIcon(props.checked);
        this.updateChildren(props.children);
    }

    protected onDispose(): void {
        this.clearContent();
        clearRestListeners(this.root, this.restPropsState);
    }

    private applyProps(props: CheckboxProps): void {
        const { name, checked, onChange: _onChange, disabled, children: _children, ..._rest } = props;
        this.root.dataset.type = "checkbox";
        if (name === undefined) delete this.root.dataset.name;
        else this.root.dataset.name = name;
        this.root.dataset.checked = String(checked);
        if (disabled) this.root.dataset.disabled = "";
        else delete this.root.dataset.disabled;
        this.root.setAttribute("role", "checkbox");
        this.root.setAttribute("aria-checked", String(checked));
        if (disabled) this.root.setAttribute("aria-disabled", "true");
        else this.root.removeAttribute("aria-disabled");
        // A disabled box keeps a tabindex, so it does not drop the focus it holds while work runs.
        this.root.tabIndex = disabled ? -1 : 0;
    }

    private applyConstructionRestProps(props: CheckboxProps): void {
        const rest = splitProps(props, [...checkedOwnKeys, ...CHECKBOX_LEGACY_KEYS] as const);
        applyRestProps(this.root, rest as Record<string, unknown>, this.restPropsState);
    }

    private updateIcon(checked: boolean): void {
        const next = createIconElement(checked ? "checked" : "unchecked");
        if (this.icon) this.iconHost.replaceChild(next, this.icon);
        else this.iconHost.append(next);
        this.icon = next;
    }

    private updateChildren(children: SlotContent): void {
        this.childrenCleanup = fillSlot(this.childrenHost, children);
    }

    private readonly handleClick = (event: MouseEvent): void => {
        // A caller's onClick replaces the default toggle handler. Keep that contract.
        if (typeof this.props.onClick === "function" || this.props.disabled) return;
        event.preventDefault();
        this.props.onChange(!this.props.checked);
    };

    /** Space goes through the click path, so `disabled` and a caller `onClick` behave as for the mouse. */
    private readonly handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== " " || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault(); // no page scroll, also while the key repeats
        if (!event.repeat) this.root.click();
    };

    private clearContent(): void {
        this.childrenCleanup?.();
        this.childrenCleanup = undefined;
        this.iconHost.replaceChildren();
        this.childrenHost.replaceChildren();
        this.icon = undefined;
    }
}
