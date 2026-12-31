import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IImageEditor } from "../../api/types/image-editor";
import type { ImageEditor } from "../../editors/image/ImageEditor";
import {
    blobToBuffer,
    rasterToPngBlobWithDimensions,
} from "../../core/utils/image-raster";
import { writePngToFile } from "../../editors/shared/image-actions";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { ANNOTATION_COLORS, ANNOTATION_WIDTHS, type AnnotationColorName, type AnnotationTool } from "../../editors/image/annotation-palette";

const IMAGE_ELEMENTS = [
    { name: "image-save", purpose: "Save menu (shown once loaded).", where: "image toolbar, right" },
    { name: "image-open-draw", purpose: "Open in Drawing Editor.", where: "image toolbar, after Save" },
    { name: "image-copy", purpose: "Copy as PNG.", where: "image toolbar, after Open in Drawing" },
    { name: "image-annotation-panel", purpose: "Annotation tools, shown while the primary modifier is held or pinned.", where: "inside the left edge of the image" },
    ...(["pencil", "line", "arrow", "rectangle", "highlighter"] as const).map((tool) => ({ name: `annotation-tool-${tool}`, purpose: `Image annotation tool: ${tool}.`, where: "annotation panel" })),
    ...(["undo", "clear", "pin"] as const).map((name) => ({ name: `annotation-${name}`, purpose: `Image annotation ${name} control.`, where: "annotation panel" })),
    ...(["black", "white", "red", "orange", "yellow", "green", "blue", "purple"] as const).map((name) => ({ name: `annotation-color-${name}`, purpose: `${name} annotation ink.`, where: "annotation panel" })),
    ...([2, 4, 8] as const).map((width) => ({ name: `annotation-width-${width}`, purpose: `${width} pixel annotation stroke.`, where: "annotation panel" })),
] as const;

const DEFAULT_READ_MAX_DIMENSION = 2048;

interface ImageReadResult {
    type: "image";
    data: string;
    mimeType: "image/png";
    width: number;
    height: number;
    originalWidth: number;
    originalHeight: number;
}

const IMAGE_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "source", kind: "property", summary: "Image file path, else its URL; undefined while not loaded." },
    {
        name: "read", kind: "method", signature: "read(options?: { maxDimension })",
        summary: "Return the image with committed marks as an inline PNG; raise maxLength for big images.",
        help: "The longer side is scaled to maxDimension (default 2048); the result reports width/height and originalWidth/originalHeight. "
            + "Works on inactive pages; fails while the image is not loaded. maxLength applies before conversion: set it to about 1.4x the PNG "
            + "byte size plus overhead; an empty or partial object means it was too low.",
    },
    { name: "savePngToFile", kind: "method", signature: "savePngToFile(filePath)", summary: "Write the image and marks as PNG to filePath.", caution: "may overwrite the file" },
    { name: "saveAsPng", kind: "method", signature: "saveAsPng()", summary: "Save the image and marks as PNG.", caution: "waits for the user's save dialog" },
    { name: "saveOriginal", kind: "method", signature: "saveOriginal()", summary: "Save the original bytes through the Save Image dialog.", caution: "waits for the user's save dialog" },
    { name: "openInDrawingEditor", kind: "method", signature: "openInDrawingEditor()", summary: "Open the image with its marks flattened in Drawing Editor." },
    { name: "copyImageToClipboard", kind: "method", signature: "copyImageToClipboard()", summary: "Copy the image and marks as PNG.", caution: "replaces the clipboard" },
    { name: "annotationState", kind: "property", summary: "Current annotation mode, pin, selected tool/color/width and committed mark count." },
    { name: "setAnnotationTool", kind: "method", signature: "setAnnotationTool(tool: 'pencil' | 'line' | 'arrow' | 'rectangle' | 'highlighter')", summary: "Select an image annotation tool." },
    { name: "setAnnotationColor", kind: "method", signature: "setAnnotationColor(color)", summary: "Select a fixed image ink color." },
    { name: "setAnnotationWidth", kind: "method", signature: "setAnnotationWidth(width)", summary: "Select an annotation width in image pixels." },
    { name: "setAnnotationPinned", kind: "method", signature: "setAnnotationPinned(pinned)", summary: "Keep annotation tools visible or show them only while the primary modifier is held." },
    { name: "undoAnnotation", kind: "method", signature: "undoAnnotation()", summary: "Remove the last committed annotation." },
    { name: "clearAnnotations", kind: "method", signature: "clearAnnotations()", summary: "Remove all committed marks.", caution: "deletes annotation marks" },
];

const IMAGE_EDITOR_HELP = "Annotations use image pixels and survive restart and tab duplication. PNG read, save, copy and Drawing handoff include committed marks, and marks past the image edges widen the picture with white; Save original retains the source bytes. Drawing receives a flattened image, while the viewer keeps its marks.";

/**
 * Safe facade around ImageEditor for script access.
 * Implements the IImageEditor interface from api/types/image-editor.d.ts.
 *
 * Accessed via `page.editor` after narrowing `page.editor.id` to `image-view`. Lets a script (and, through
 * `script.execute`, an agent) write the displayed image to a file as PNG.
 */
export class ImageEditorFacade extends ElementEditorFacade<ImageEditor> implements IAiVisible, IImageEditor {
    constructor(private readonly editor: ImageEditor, readonly id: "image-view", readonly name: string) {
        super(id, name, IMAGE_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "ImageEditor",
            summary: "Image viewer: read, annotate, save or copy the image.",
            members: IMAGE_EDITOR_MEMBERS,
            identitySummaries: { id: "Editor id: image-view.", name: "Editor display name." },
            identityIndex: 0,
            help: IMAGE_EDITOR_HELP,
            summarize: () => ({ kind: "ImageEditor", id: this.id, name: this.name }),
        });
    }

    get source(): string | undefined {
        const state = this.editor.state.get();
        return state.filePath || state.url || undefined;
    }

    async read(options?: { maxDimension?: number }): Promise<ImageReadResult> {
        const requestedMaxDimension = options?.maxDimension;
        if (
            requestedMaxDimension !== undefined
            && (!Number.isInteger(requestedMaxDimension) || requestedMaxDimension <= 0)
        ) {
            throw new Error('Invalid argument "maxDimension" for image-view.read: expected a positive integer.');
        }

        const url = this.editor.state.get().url;
        if (!url) throw new Error("No image to read: the image is not loaded yet.");
        const composedUrl = URL.createObjectURL(await this.editor.exportPng());
        let rasterized: Awaited<ReturnType<typeof rasterToPngBlobWithDimensions>>;
        try {
            rasterized = await rasterToPngBlobWithDimensions(composedUrl, requestedMaxDimension ?? DEFAULT_READ_MAX_DIMENSION);
        } finally { URL.revokeObjectURL(composedUrl); }
        const data = (await blobToBuffer(rasterized.blob)).toString("base64");
        return {
            type: "image",
            data,
            mimeType: "image/png",
            width: rasterized.width,
            height: rasterized.height,
            originalWidth: rasterized.originalWidth,
            originalHeight: rasterized.originalHeight,
        };
    }

    /** Re-encode the image to PNG and write it to `filePath`. Returns the path. */
    savePngToFile(filePath: string): Promise<string> {
        return writePngToFile(this.editor, filePath);
    }

    saveAsPng(): Promise<void> {
        return this.editor.imageActions.saveAsPng();
    }

    saveOriginal(): Promise<void> {
        this.requireImageSource("saveOriginal");
        return this.editor.saveOriginal();
    }

    openInDrawingEditor(): Promise<void> {
        this.requireImageSource("openInDrawingEditor");
        return this.editor.imageActions.openInDrawingEditor();
    }

    copyImageToClipboard(): Promise<void> {
        return this.editor.imageActions.copy();
    }

    get annotationState() {
        const state = this.editor.annotations.state.get();
        return { mode: this.editor.annotations.drawingMode ? "drawing" as const : "pan" as const, pinned: state.pinned, tool: state.tool, color: state.color, width: state.width, markCount: state.marks.length };
    }
    setAnnotationTool(tool: AnnotationTool): void { this.editor.annotations.setTool(tool); }
    setAnnotationColor(color: AnnotationColorName): void {
        if (!Object.prototype.hasOwnProperty.call(ANNOTATION_COLORS, color)) throw new Error("Invalid image annotation color");
        this.editor.annotations.setColor(color);
    }
    setAnnotationWidth(width: number): void {
        if (!ANNOTATION_WIDTHS.includes(width as typeof ANNOTATION_WIDTHS[number])) throw new Error("Invalid image annotation width");
        this.editor.annotations.setWidth(width);
    }
    setAnnotationPinned(pinned: boolean): void {
        if (typeof pinned !== "boolean") throw new Error('Invalid argument "pinned" for image-view.setAnnotationPinned: expected a boolean.');
        this.editor.annotations.setPinned(pinned);
    }
    undoAnnotation(): void { this.editor.annotations.undo(); }
    clearAnnotations(): void { this.editor.annotations.clear(); }

    private requireImageSource(member: "saveOriginal" | "openInDrawingEditor"): void {
        const { url } = this.editor.state.get();
        if (!this.editor.pipe && !url) {
            throw new Error(`Image editor action unavailable: ${member} requires an image pipe or URL.`);
        }
    }
}
