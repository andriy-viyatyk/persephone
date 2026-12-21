import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { ImageAnnotationMark, ImageAnnotationModel } from "./ImageAnnotationModel";
import { renderAnnotationSvg } from "./annotation-render";
import { ANNOTATION_CANVAS_COLOR, annotationCanvasBounds, clampToReach, isCanvasExtended } from "./annotation-canvas";
import { t } from "../../../shared/i18n/t";
import "./ImageAnnotation.css";

export interface ImageAnnotationViewProps {
    model: ImageAnnotationModel;
    width: number;
    height: number;
    /** The viewer element that receives pointer input, so a mark can start or run outside the image.
     *  Read once when the overlay mounts. */
    surface: () => HTMLElement;
    onCommit: () => void;
}

export class ImageAnnotationView extends VanillaView<ImageAnnotationViewProps> {
    private svg: SVGSVGElement | undefined;
    private paper: HTMLDivElement | undefined;
    private surface: HTMLElement | undefined;
    private pointerId: number | undefined;

    public constructor(props: ImageAnnotationViewProps) {
        super(props, document.createElement("div"));
    }

    protected onMount(): void {
        this.root.dataset.type = "image-annotation-overlay";
        this.root.dataset.name = "image-annotation-overlay";
        this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        this.svg.setAttribute("preserveAspectRatio", "none");
        this.svg.setAttribute("aria-label", t("editors.imageAnnotationOverlay"));
        // White paper behind the image, shown when marks reach past the image edges.
        this.paper = document.createElement("div");
        this.paper.dataset.part = "canvas-extension";
        this.paper.style.background = ANNOTATION_CANVAS_COLOR;
        this.root.append(this.paper, this.svg);
        const surface = this.props.surface();
        this.surface = surface;
        this.listen(surface, "pointerdown", this.onPointerDown);
        this.listen(surface, "pointermove", this.onPointerMove);
        this.listen(surface, "pointerup", this.onPointerUp);
        this.listen(surface, "pointercancel", this.onPointerCancel);
        this.listen(surface, "lostpointercapture", this.onLostCapture);
        this.render();
        this.bind(this.props.model.state, (state) => ({ state, width: this.props.width, height: this.props.height }), () => this.render());
    }

    protected onUpdate(): void { this.render(); }

    private readonly onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0 || !this.props.model.drawingMode || !this.startsOnCanvas(event.target)) return;
        event.preventDefault(); event.stopPropagation();
        this.pointerId = event.pointerId;
        this.surface?.setPointerCapture(event.pointerId);
        this.props.model.begin(this.toImagePoint(event));
        this.render();
    };
    private readonly onPointerMove = (event: PointerEvent): void => {
        if (event.pointerId !== this.pointerId) return;
        event.preventDefault(); event.stopPropagation();
        this.props.model.move(this.toImagePoint(event)); this.render();
    };
    private readonly onPointerUp = (event: PointerEvent): void => {
        if (event.pointerId !== this.pointerId) return;
        event.preventDefault(); event.stopPropagation();
        this.props.model.move(this.toImagePoint(event));
        this.pointerId = undefined;
        this.props.model.commit(); this.props.onCommit(); this.render();
    };
    private readonly onPointerCancel = (event: PointerEvent): void => { if (event.pointerId === this.pointerId) this.cancel(); };
    private readonly onLostCapture = (): void => { if (this.pointerId !== undefined) this.cancel(); };

    /** A mark starts on the image or on the empty viewer around it, never on the tool panel or other viewer controls. */
    private startsOnCanvas(target: EventTarget | null): boolean {
        if (!(target instanceof Node)) return false;
        return target === this.surface || (this.root.parentElement?.contains(target) ?? false);
    }

    private cancel(): void { this.pointerId = undefined; this.props.model.cancelDraft(); this.render(); }
    private toImagePoint(event: PointerEvent): { x: number; y: number } {
        const bounds = this.root.getBoundingClientRect();
        const width = Math.max(1, this.props.width); const height = Math.max(1, this.props.height);
        return clampToReach({
            x: (event.clientX - bounds.left) * width / Math.max(1, bounds.width),
            y: (event.clientY - bounds.top) * height / Math.max(1, bounds.height),
        }, width, height);
    }
    private render(): void {
        const { width, height, model } = this.props;
        // Crosshair only while drawing; otherwise the viewer's grab/grabbing cursor shows through.
        this.root.toggleAttribute("data-drawing", model.drawingMode);
        if (!this.svg) return;
        this.svg.setAttribute("viewBox", `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`);
        const state = model.state.get();
        const marks = state.draft ? [...state.marks, state.draft] : state.marks;
        renderAnnotationSvg(this.svg, marks);
        this.renderPaper(marks);
    }

    private renderPaper(marks: readonly ImageAnnotationMark[]): void {
        if (!this.paper) return;
        const width = Math.max(1, this.props.width); const height = Math.max(1, this.props.height);
        const bounds = annotationCanvasBounds(marks, width, height);
        const extended = isCanvasExtended(bounds, width, height);
        this.paper.hidden = !extended;
        if (!extended) return;
        // Percentages of the image box, so the paper follows zoom with the image.
        this.paper.style.left = `${bounds.left / width * 100}%`;
        this.paper.style.top = `${bounds.top / height * 100}%`;
        this.paper.style.width = `${(bounds.right - bounds.left) / width * 100}%`;
        this.paper.style.height = `${(bounds.bottom - bounds.top) / height * 100}%`;
    }
}
