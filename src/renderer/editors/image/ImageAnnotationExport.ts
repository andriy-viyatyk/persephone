import type { ImageAnnotationModel } from "./ImageAnnotationModel";
import { drawAnnotations } from "./annotation-render";
import { ANNOTATION_CANVAS_COLOR, annotationCanvasBounds, isCanvasExtended } from "./annotation-canvas";

export class ImageAnnotationExport {
    constructor(private readonly model: ImageAnnotationModel, private readonly getSourceUrl: () => string | undefined) {}

    async exportPng(): Promise<Blob> {
        const url = this.getSourceUrl();
        if (!url) throw new Error("No image to export");
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const loaded = new Image();
            loaded.onload = () => resolve(loaded);
            loaded.onerror = () => reject(new Error("Failed to load image for export"));
            loaded.src = url;
        });
        if (image.naturalWidth <= 0 || image.naturalHeight <= 0) throw new Error("Loaded image has no raster dimensions");
        // Marks past the image edges grow the picture; the added area is white paper.
        const marks = this.model.state.get().marks;
        const bounds = annotationCanvasBounds(marks, image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement("canvas");
        canvas.width = bounds.right - bounds.left;
        canvas.height = bounds.bottom - bounds.top;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Failed to obtain a 2D canvas context");
        if (isCanvasExtended(bounds, image.naturalWidth, image.naturalHeight)) {
            context.fillStyle = ANNOTATION_CANVAS_COLOR;
            context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.translate(-bounds.left, -bounds.top);
        context.drawImage(image, 0, 0);
        drawAnnotations(context, marks);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!blob) throw new Error("Failed to encode PNG");
        return blob;
    }
}
