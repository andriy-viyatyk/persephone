import { nameElement } from "../view/name-element";
import { setData } from "../view/set-data";
import { controlText } from "./control-text";
import { cssLength } from "../view/dom-props";
import { VanillaView } from "../view/vanilla-view";

export interface ProgressBarProps {
    name?: string;
    /** Without it nobody knows how much is left, and a part of the bar moves. */
    value?: number;
    /** Default: 100. */
    max?: number;
    tone?: "success" | "warning" | "danger" | "info";
    /** Default: as wide as its container. */
    width?: number | string;
    /** What is going on, for screen readers and agents. */
    "aria-label"?: string;
}

/** The kit's progress bar, which is a class on the native `<progress>`, as a view. */
export class ProgressBarView extends VanillaView<ProgressBarProps> {
    public constructor(props: ProgressBarProps) {
        super(props, document.createElement("progress"));
        this.root.className = "pk-progress";
    }

    protected onMount(): void {
        this.applyProps();
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, value, max, tone, width } = this.props;
        const bar = this.root as HTMLProgressElement;
        nameElement(this, "progress-bar", name);
        setData(bar.dataset, "tone", tone);
        bar.max = max !== undefined && max > 0 ? max : 100;
        if (value === undefined) bar.removeAttribute("value");
        else bar.value = Number.isFinite(value) ? value : 0;
        bar.style.width = cssLength(width);
        bar.setAttribute("aria-label", this.props["aria-label"] ?? controlText("progress"));
    }
}
