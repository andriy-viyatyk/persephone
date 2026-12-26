import { arrowHeadPoints } from "./annotation-render";
import type { ImageAnnotationMark, ImagePoint } from "./ImageAnnotationModel";

/** How far a mark may reach past each image edge, in image pixels. Keeps the exported PNG inside the
 *  browser's canvas size limits. */
export const ANNOTATION_REACH_LIMIT = 4096;
/** Blank margin kept between a mark and the edge of the area added around the image. */
export const ANNOTATION_CANVAS_PADDING = 12;
/** Paper color of the area added around the image when marks reach past its edges. It is image content,
 *  so it stays the same in every theme. */
export const ANNOTATION_CANVAS_COLOR = "#ffffff";

/** The picture's extent in image pixels: the image is `0..width` × `0..height`, and marks past its
 *  edges push a side outwards (negative left/top, right/bottom past the image size). */
export interface AnnotationCanvasBounds { left: number; top: number; right: number; bottom: number }

/** Clamp a pointer position to the area a mark may reach. */
export function clampToReach(point: ImagePoint, width: number, height: number): ImagePoint {
    return {
        x: Math.max(-ANNOTATION_REACH_LIMIT, Math.min(width + ANNOTATION_REACH_LIMIT, point.x)),
        y: Math.max(-ANNOTATION_REACH_LIMIT, Math.min(height + ANNOTATION_REACH_LIMIT, point.y)),
    };
}

export function isWithinReach(point: ImagePoint, width: number, height: number): boolean {
    return point.x >= -ANNOTATION_REACH_LIMIT && point.y >= -ANNOTATION_REACH_LIMIT
        && point.x <= width + ANNOTATION_REACH_LIMIT && point.y <= height + ANNOTATION_REACH_LIMIT;
}

/** The image plus every mark whose stroke crosses an image edge, with padding on the sides that grew. */
export function annotationCanvasBounds(marks: readonly ImageAnnotationMark[], width: number, height: number): AnnotationCanvasBounds {
    let left = 0, top = 0, right = width, bottom = height;
    for (const mark of marks) {
        if (!mark.points.length) continue;
        const reach = mark.width / 2;
        const points = mark.tool === "arrow" ? [...mark.points, ...arrowHeadPoints(mark)] : mark.points;
        for (const point of points) {
            if (point.x - reach < 0) left = Math.min(left, point.x - reach - ANNOTATION_CANVAS_PADDING);
            if (point.y - reach < 0) top = Math.min(top, point.y - reach - ANNOTATION_CANVAS_PADDING);
            if (point.x + reach > width) right = Math.max(right, point.x + reach + ANNOTATION_CANVAS_PADDING);
            if (point.y + reach > height) bottom = Math.max(bottom, point.y + reach + ANNOTATION_CANVAS_PADDING);
        }
    }
    return { left: Math.floor(left), top: Math.floor(top), right: Math.ceil(right), bottom: Math.ceil(bottom) };
}

export function isCanvasExtended(bounds: AnnotationCanvasBounds, width: number, height: number): boolean {
    return bounds.left < 0 || bounds.top < 0 || bounds.right > width || bounds.bottom > height;
}
