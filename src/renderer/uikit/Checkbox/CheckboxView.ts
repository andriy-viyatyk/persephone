import { fillSlot, type SlotContent } from "../shared/fill-slot";
import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { VanillaView } from "../shared/vanilla-view";

export interface CheckboxProps {
    name?: string;
    checked: boolean;
    /** The box shows the new value only when the owner gives it back by `update`. */
    onChange: (checked: boolean) => void;
    disabled?: boolean;
    /** The text beside the box. */
    children?: SlotContent;
    /** The name, when there is no text. */
    "aria-label"?: string;
}

/** The kit's checkbox, which is a class on a native one, with its text. */
export class CheckboxView extends VanillaView<CheckboxProps> {
    private readonly input = document.createElement("input");
    private readonly text = document.createElement("span");
    private textCleanup: (() => void) | undefined;

    public constructor(props: CheckboxProps) {
        super(props, document.createElement("label"));
        this.root.className = "pk-choice";
        this.input.type = "checkbox";
        this.input.className = "pk-checkbox";
    }

    /** The element that takes the focus. */
    public get inputElement(): HTMLInputElement {
        return this.input;
    }

    protected onMount(): void {
        this.root.append(this.input, this.text);
        this.applyProps();
        this.listen(this.input, "change", this.handleChange);
        this.own(() => this.textCleanup?.());
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, checked, disabled, children } = this.props;
        nameElement(this, "checkbox", name);
        setData(this.root.dataset, "disabled", disabled ? "" : undefined);
        this.input.checked = checked;
        this.input.disabled = Boolean(disabled);
        if (this.props["aria-label"]) this.input.setAttribute("aria-label", this.props["aria-label"]);
        this.text.hidden = children === undefined || children === "";
        this.textCleanup = fillSlot(this.text, children);
    }

    private readonly handleChange = (): void => {
        this.props.onChange(this.input.checked);
        this.input.checked = this.props.checked;
    };
}
