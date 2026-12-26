import { TOneState } from "../../core/state/state";
import { isWithinReach } from "./annotation-canvas";
import { readAnnotationPreferences, rememberAnnotationPreferences } from "./annotation-preferences";
import { ANNOTATION_COLORS, ANNOTATION_WIDTHS, markStrokeWidth, type AnnotationColorName, type AnnotationTool, type AnnotationWidth } from "./annotation-palette";

export interface ImagePoint { x: number; y: number }
export interface ImageAnnotationMark {
    tool: AnnotationTool;
    color: string;
    width: number;
    points: ImagePoint[];
}
export interface ImageSize { width: number; height: number }

export interface ImageAnnotationState {
    /** Natural size of the image in pixels; `undefined` until known, and then there is no drawing. */
    size: ImageSize | undefined;
    marks: ImageAnnotationMark[];
    draft: ImageAnnotationMark | undefined;
    tool: AnnotationTool;
    color: AnnotationColorName;
    width: AnnotationWidth;
    held: boolean;
    pinned: boolean;
    active: boolean;
}
export interface StoredImageAnnotations {
    version: 1;
    width: number;
    height: number;
    marks: ImageAnnotationMark[];
}

const VALID_TOOLS: readonly AnnotationTool[] = ["pencil", "line", "arrow", "rectangle", "highlighter"];
const COLORS: readonly string[] = Object.values(ANNOTATION_COLORS);

export class ImageAnnotationModel {
    readonly state = new TOneState<ImageAnnotationState>({
        size: undefined, marks: [], draft: undefined,
        // A new image starts with the tool, ink and width last picked in any image.
        ...readAnnotationPreferences(),
        held: false, pinned: false, active: false,
    });

    get drawingMode(): boolean {
        const state = this.state.get();
        return !!state.size && state.active && (state.pinned || state.held);
    }

    get size(): ImageSize | undefined { return this.state.get().size; }
    setSize(size: ImageSize): void { this.state.update((state) => { state.size = size; }); }

    get markCount(): number { return this.state.get().marks.length; }
    /** Stroke width in image pixels for a new mark with the current tool and width. */
    get strokeWidth(): number {
        const state = this.state.get();
        return markStrokeWidth(state.tool, state.width);
    }

    setHeld(held: boolean): void { this.state.update((state) => { state.held = held; }); }
    setPinned(pinned: boolean): void { this.state.update((state) => { state.pinned = pinned; }); }
    setActive(active: boolean): void { this.state.update((state) => { state.active = active; }); }
    setTool(tool: AnnotationTool): void {
        if (!VALID_TOOLS.includes(tool)) throw new Error("Invalid image annotation tool");
        this.cancelDraft();
        this.state.update((state) => { state.tool = tool; });
        this.rememberChoices();
    }
    setColor(color: AnnotationColorName): void {
        if (!Object.prototype.hasOwnProperty.call(ANNOTATION_COLORS, color)) throw new Error("Invalid image annotation color");
        this.state.update((state) => { state.color = color; });
        this.rememberChoices();
    }
    setWidth(width: number): void {
        if (!ANNOTATION_WIDTHS.includes(width as AnnotationWidth)) throw new Error("Invalid image annotation width");
        this.state.update((state) => { state.width = width as AnnotationWidth; });
        this.rememberChoices();
    }

    private rememberChoices(): void {
        const { tool, color, width } = this.state.get();
        rememberAnnotationPreferences({ tool, color, width });
    }

    begin(point: ImagePoint): void {
        if (!this.drawingMode) return;
        const state = this.state.get();
        const mark: ImageAnnotationMark = { tool: state.tool, color: ANNOTATION_COLORS[state.color], width: this.strokeWidth, points: [point] };
        this.state.update((draft) => { draft.draft = mark; });
    }
    move(point: ImagePoint): void {
        const draft = this.state.get().draft;
        if (!draft) return;
        if (draft.tool === "line" || draft.tool === "arrow" || draft.tool === "rectangle") {
            this.state.update((state) => { if (state.draft) state.draft.points = [state.draft.points[0], point]; });
        } else {
            const previous = draft.points[draft.points.length - 1];
            if (!previous || Math.hypot(previous.x - point.x, previous.y - point.y) >= 1) {
                this.state.update((state) => { state.draft?.points.push(point); });
            }
        }
    }
    commit(): void {
        const draft = this.state.get().draft;
        if (!draft) return;
        const points = draft.points.length > 1 ? draft.points : [...draft.points, draft.points[0]];
        this.state.update((state) => { state.marks.push({ ...draft, points }); state.draft = undefined; });
    }
    cancelDraft(): void { if (this.state.get().draft) this.state.update((state) => { state.draft = undefined; }); }
    undo(): void { this.state.update((state) => { state.marks.pop(); state.draft = undefined; }); }
    clear(): void { this.state.update((state) => { state.marks = []; state.draft = undefined; }); }

    serialize(width: number, height: number): string {
        const value: StoredImageAnnotations = { version: 1, width, height, marks: this.state.get().marks };
        return JSON.stringify(value);
    }
    restore(serialized: string, width: number, height: number): boolean {
        let raw: unknown;
        try { raw = JSON.parse(serialized) as unknown; } catch { return false; }
        const data = raw as Partial<StoredImageAnnotations> | null;
        if (!data || data.version !== 1 || data.width !== width || data.height !== height || !Array.isArray(data.marks)) return false;
        const marks: ImageAnnotationMark[] = [];
        for (const item of data.marks) {
            if (!item || typeof item !== "object") return false;
            const mark = item as ImageAnnotationMark;
            if (!VALID_TOOLS.includes(mark.tool) || !COLORS.includes(mark.color) || !ANNOTATION_WIDTHS.some((width) => markStrokeWidth(mark.tool, width) === mark.width)
                || !Array.isArray(mark.points) || mark.points.length === 0
                || !mark.points.every((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y) && isWithinReach(point, width, height))) return false;
            marks.push({ tool: mark.tool, color: mark.color, width: mark.width, points: mark.points.map((point) => ({ x: point.x, y: point.y })) });
        }
        this.state.update((state) => { state.marks = marks; state.draft = undefined; });
        return true;
    }
}
