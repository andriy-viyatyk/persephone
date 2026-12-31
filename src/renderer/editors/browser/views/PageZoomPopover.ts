import { PAGE_ZOOM_MIN, PAGE_ZOOM_MAX, PAGE_ZOOM_STEP, clampPageZoom } from "../../../../shared/browser-zoom";
import { t } from "../../../../shared/i18n/t";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { nameElement } from "../../../uikit/shared/name-element";

export interface BrowserZoomContentProps {
    value: number;
    onChange: (value: number) => void;
}

const PAGE_ZOOM_PRESETS = [200, 150, 100, 75, 50];

/** Adopts the popover shell: do not assign its data-type, className, or replace its children. */
export class BrowserZoomContentView extends VanillaView<BrowserZoomContentProps> {
    private readonly slider = document.createElement("input");
    private readonly presets: ButtonView[];

    public constructor(props: BrowserZoomContentProps, host: HTMLElement) {
        super(props, host);
        const controls = document.createElement("div");
        controls.dataset.type = "browser-zoom-controls";
        const { slider } = this;
        slider.type = "range";
        slider.className = "pk-slider";
        slider.dataset.orientation = "vertical";
        slider.min = String(PAGE_ZOOM_MIN);
        slider.max = String(PAGE_ZOOM_MAX);
        slider.step = String(PAGE_ZOOM_STEP);
        slider.setAttribute("aria-label", t("browser.pageZoom"));
        nameElement({ root: slider }, "slider", "zoom-slider");
        this.showValue(props.value);
        // The presets stand beside the slider at their own values, like a scale.
        const buttons = document.createElement("div");
        buttons.className = "pk-slider-marks";
        buttons.dataset.orientation = "vertical";
        buttons.dataset.part = "presets";
        this.presets = PAGE_ZOOM_PRESETS.map((value) => {
            const button = this.child(new ButtonView({ name: `zoom-preset-${value}`, size: "small", variant: "quiet", children: `${value}%`, title: t("browser.pageZoomPreset", { percent: value }), "aria-label": t("browser.pageZoomPreset", { percent: value }), onClick: () => this.props.onChange(value) }));
            button.root.style.setProperty("--at", String((value - PAGE_ZOOM_MIN) / (PAGE_ZOOM_MAX - PAGE_ZOOM_MIN)));
            buttons.append(button.root);
            return button;
        });
        controls.append(slider, buttons);
        host.append(controls);
    }

    protected onMount(): void {
        this.listen(this.slider, "input", () => this.props.onChange(this.slider.valueAsNumber));
        this.presets.forEach((button) => button.mount());
        // Wheel anywhere over the popover moves the slider one step (up = zoom in). Not passive,
        // so it can stop the page underneath from scrolling.
        this.listen(this.root, "wheel", this.handleWheel, { passive: false });
    }
    protected onUpdate(props: BrowserZoomContentProps): void { this.showValue(props.value); }
    private readonly handleWheel = (event: WheelEvent): void => {
        event.preventDefault();
        if (event.deltaY === 0) return;
        const next = clampPageZoom(this.props.value + (event.deltaY < 0 ? PAGE_ZOOM_STEP : -PAGE_ZOOM_STEP));
        if (next !== this.props.value) this.props.onChange(next);
    };
    private showValue(value: number): void {
        this.slider.value = String(value);
        this.slider.setAttribute("aria-valuetext", `${value}%`);
    }
}

