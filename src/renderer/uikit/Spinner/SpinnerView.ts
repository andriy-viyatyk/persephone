import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { uikitText } from "../shared/uikit-text";
import { VanillaView } from "../shared/vanilla-view";

export interface SpinnerProps {
    name?: string;
    /** In the middle of an empty page. Otherwise it is as large as an icon. */
    size?: "large";
    /** Default: the colour of the text around it. */
    color?: string;
}

/** The kit's spinner, which is a class on an empty element, as a view. */
export class SpinnerView extends VanillaView<SpinnerProps> {
    public constructor(props: SpinnerProps) {
        super(props, document.createElement("span"));
        this.root.className = "pk-spinner";
        this.root.setAttribute("role", "status");
        this.root.setAttribute("aria-label", uikitText("loading"));
    }

    protected onMount(): void {
        this.applyProps();
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, size, color } = this.props;
        nameElement(this, "spinner", name);
        setData(this.root.dataset, "size", size);
        this.root.style.color = color ?? "";
    }
}
