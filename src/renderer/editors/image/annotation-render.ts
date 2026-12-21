import { markOpacity } from "./annotation-palette";
import type { ImageAnnotationMark, ImagePoint } from "./ImageAnnotationModel";

function rectanglePoints(points: ImagePoint[]): [ImagePoint, ImagePoint] {
    const [first, last = first] = points;
    return [
        { x: Math.min(first.x, last.x), y: Math.min(first.y, last.y) },
        { x: Math.max(first.x, last.x), y: Math.max(first.y, last.y) },
    ];
}

/** The two wing tips of an arrow mark's head; the on-screen SVG, the PNG export and the canvas bounds share them. */
export function arrowHeadPoints(mark: ImageAnnotationMark): [ImagePoint, ImagePoint] {
    const start = mark.points[0];
    const end = mark.points.at(-1) ?? start;
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const length = Math.max(10, mark.width * 3);
    return [
        { x: end.x - length * Math.cos(angle - Math.PI / 6), y: end.y - length * Math.sin(angle - Math.PI / 6) },
        { x: end.x - length * Math.cos(angle + Math.PI / 6), y: end.y - length * Math.sin(angle + Math.PI / 6) },
    ];
}

function pathData(mark: ImageAnnotationMark): string {
    const [first, ...rest] = mark.points;
    if (mark.tool !== "pencil" && mark.tool !== "highlighter") return `M ${first.x} ${first.y} L ${rest.at(-1)?.x ?? first.x} ${rest.at(-1)?.y ?? first.y}`;
    return `M ${first.x} ${first.y} ${rest.map((point) => `L ${point.x} ${point.y}`).join(" ")}`;
}

export function renderAnnotationSvg(svg: SVGSVGElement, marks: readonly ImageAnnotationMark[]): void {
    const fragment = document.createDocumentFragment();
    for (const mark of marks) {
        if (!mark.points.length) continue;
        const common = { fill: "none", stroke: mark.color, "stroke-width": String(mark.width), "stroke-linecap": "round", "stroke-linejoin": "round", opacity: String(markOpacity(mark.tool)) };
        if (mark.tool === "rectangle") {
            const [topLeft, bottomRight] = rectanglePoints(mark.points);
            const element = document.createElementNS("http://www.w3.org/2000/svg", "rect");
            element.setAttribute("x", String(topLeft.x)); element.setAttribute("y", String(topLeft.y));
            element.setAttribute("width", String(bottomRight.x - topLeft.x)); element.setAttribute("height", String(bottomRight.y - topLeft.y));
            for (const [key, value] of Object.entries(common)) element.setAttribute(key, value);
            fragment.append(element);
        } else {
            const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
            path.setAttribute("d", pathData(mark));
            for (const [key, value] of Object.entries(common)) path.setAttribute(key, value);
            if (mark.tool === "arrow") {
                const end = mark.points.at(-1) ?? mark.points[0];
                const [left, right] = arrowHeadPoints(mark);
                path.setAttribute("d", `${pathData(mark)} M ${left.x} ${left.y} L ${end.x} ${end.y} L ${right.x} ${right.y}`);
            }
            fragment.append(path);
        }
    }
    svg.replaceChildren(fragment);
}

export function drawAnnotations(context: CanvasRenderingContext2D, marks: readonly ImageAnnotationMark[]): void {
    for (const mark of marks) {
        if (!mark.points.length) continue;
        context.save();
        context.strokeStyle = mark.color;
        context.lineWidth = mark.width;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.globalAlpha = markOpacity(mark.tool);
        const start = mark.points[0];
        const end = mark.points.at(-1) ?? start;
        context.beginPath();
        if (mark.tool === "rectangle") {
            const [a, b] = rectanglePoints(mark.points);
            context.rect(a.x, a.y, b.x - a.x, b.y - a.y);
        } else {
            context.moveTo(start.x, start.y);
            if (mark.tool === "pencil" || mark.tool === "highlighter") {
                for (const point of mark.points.slice(1)) context.lineTo(point.x, point.y);
            } else context.lineTo(end.x, end.y);
        }
        context.stroke();
        if (mark.tool === "arrow") {
            const [left, right] = arrowHeadPoints(mark);
            context.beginPath();
            context.moveTo(left.x, left.y);
            context.lineTo(end.x, end.y);
            context.lineTo(right.x, right.y);
            context.stroke();
        }
        context.restore();
    }
}
