import { nameElement } from "../view/name-element";
import { setData } from "../view/set-data";
import { VanillaView } from "../view/vanilla-view";

export type DotTone = "success" | "warning" | "danger" | "info";

export interface DotProps {
    name?: string;
    /** Without one it is grey: off, unknown, not connected. */
    tone?: DotTone;
    /** A colour that the user has chosen, instead of a tone. */
    color?: string;
    size?: "large";
    title?: string;
}

/** The kit's dot, which is a class on an empty element, as a view. */
export class DotView extends VanillaView<DotProps> {
    public constructor(props: DotProps) {
        super(props, document.createElement("span"));
        this.root.className = "pk-dot";
    }

    protected onMount(): void {
        this.applyProps();
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, tone, color, size, title } = this.props;
        nameElement(this, "dot", name);
        setData(this.root.dataset, "tone", tone);
        setData(this.root.dataset, "size", size);
        if (color) this.root.style.setProperty("--pk-tone", color);
        else this.root.style.removeProperty("--pk-tone");
        this.root.title = title ?? "";
    }
}
