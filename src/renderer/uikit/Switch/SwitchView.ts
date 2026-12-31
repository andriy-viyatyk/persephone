import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { VanillaView } from "../shared/vanilla-view";

export interface SwitchProps {
    name?: string;
    /** What it switches, for screen readers and agents. */
    label: string;
    checked: boolean;
    /** The switch shows the new value only when the owner gives it back by `update`. */
    onChange: (checked: boolean) => void;
    disabled?: boolean;
}

/** The kit's switch, which is a class on a native checkbox. */
export class SwitchView extends VanillaView<SwitchProps> {
    public constructor(props: SwitchProps) {
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "pk-switch";
        input.setAttribute("role", "switch");
        super(props, input);
    }

    protected onMount(): void {
        this.applyProps();
        this.listen(this.root, "change", this.handleChange);
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, label, checked, disabled } = this.props;
        const input = this.root as HTMLInputElement;
        nameElement(this, "switch", name);
        setData(input.dataset, "disabled", disabled ? "" : undefined);
        input.setAttribute("aria-label", label);
        input.checked = checked;
        input.disabled = Boolean(disabled);
    }

    private readonly handleChange = (): void => {
        const input = this.root as HTMLInputElement;
        this.props.onChange(input.checked);
        input.checked = this.props.checked;
    };
}
