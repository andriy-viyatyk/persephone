import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { VanillaView } from "../shared/vanilla-view";

export interface RadioItem {
    value: string;
    /** Default: the value. */
    label?: string;
    disabled?: boolean;
}

export interface RadioGroupProps {
    name?: string;
    items: RadioItem[];
    value: string;
    /** The group shows the new value only when the owner gives it back by `update`. */
    onChange: (value: string) => void;
    /** Beside each other instead of below. */
    layout?: "row";
    disabled?: boolean;
    "aria-label"?: string;
}

let lastId = 0;

/** The kit's radio buttons, which are a class on native ones. */
export class RadioGroupView extends VanillaView<RadioGroupProps> {
    /** Only radio buttons with the same name are a group, and no other group of the page may have it. */
    private readonly groupName = `radio-group-${++lastId}`;
    private radios: HTMLInputElement[] = [];
    private shownItems: RadioItem[] = [];

    public constructor(props: RadioGroupProps) {
        super(props);
        this.root.className = "pk-choices";
        this.root.setAttribute("role", "radiogroup");
    }

    protected onMount(): void {
        this.applyProps();
        this.listen(this.root, "change", this.handleChange);
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, items, disabled, layout } = this.props;
        nameElement(this, "radio-group", name);
        setData(this.root.dataset, "layout", layout);
        setData(this.root.dataset, "disabled", disabled ? "" : undefined);
        if (this.props["aria-label"]) this.root.setAttribute("aria-label", this.props["aria-label"]);
        if (!sameTexts(items, this.shownItems)) this.draw(items);
        this.radios.forEach((radio, index) => { radio.disabled = Boolean(disabled || items[index].disabled); });
        this.showValue();
    }

    private draw(items: RadioItem[]): void {
        this.shownItems = items;
        this.radios = [];
        this.root.replaceChildren(...items.map((item) => {
            const label = document.createElement("label");
            label.className = "pk-choice";
            label.dataset.type = "radio";
            const radio = document.createElement("input");
            radio.type = "radio";
            radio.className = "pk-radio";
            radio.name = this.groupName;
            radio.value = item.value;
            this.radios.push(radio);
            const text = document.createElement("span");
            text.textContent = item.label ?? item.value;
            label.append(radio, text);
            return label;
        }));
    }

    private showValue(): void {
        for (const radio of this.radios) radio.checked = radio.value === this.props.value;
    }

    private readonly handleChange = (event: Event): void => {
        this.props.onChange((event.target as HTMLInputElement).value);
        this.showValue();
    };
}

function sameTexts(a: RadioItem[], b: RadioItem[]): boolean {
    return a.length === b.length && a.every((item, index) => item.value === b[index].value && item.label === b[index].label);
}
