import { EditorFacadeBase } from "./EditorFacadeBase";
import type { ImageEditor } from "../../editors/image/ImageEditor";
import {
    blobToBuffer,
    rasterToPngBlobWithDimensions,
} from "../../core/utils/image-raster";
import { writePngToFile } from "../../editors/shared/image-actions";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const IMAGE_ELEMENTS = [
    { name: "image-save", purpose: "Save menu (shown once loaded).", where: "image toolbar, right" },
    { name: "image-open-draw", purpose: "Open in Drawing Editor.", where: "image toolbar, after Save" },
    { name: "image-copy", purpose: "Copy as PNG.", where: "image toolbar, after Open in Drawing" },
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
        summary: "Return the image as an inline PNG image result; raise the call's maxLength for big images.",
        help: "The longer side is scaled to maxDimension (default 2048); the result reports width/height and originalWidth/originalHeight. "
            + "Works on inactive pages; fails while the image is not loaded. maxLength applies before conversion: set it to about 1.4x the PNG "
            + "byte size plus overhead; an empty or partial object means it was too low.",
    },
    { name: "savePngToFile", kind: "method", signature: "savePngToFile(filePath): Promise<string>", summary: "Write the image as PNG to filePath (folders are created); returns the path.", caution: "may overwrite the file" },
    { name: "saveAsPng", kind: "method", signature: "saveAsPng()", summary: "Save as PNG through the Save Image dialog.", caution: "waits for the user's save dialog" },
    { name: "saveOriginal", kind: "method", signature: "saveOriginal()", summary: "Save the original bytes through the Save Image dialog.", caution: "waits for the user's save dialog" },
    { name: "openInDrawingEditor", kind: "method", signature: "openInDrawingEditor()", summary: "Open the image in a new Drawing Editor page." },
    { name: "copyImageToClipboard", kind: "method", signature: "copyImageToClipboard()", summary: "Copy the image as PNG.", caution: "replaces the clipboard" },
];

const IMAGE_EDITOR_HELP = "";

/**
 * Safe facade around ImageEditor for script access.
 * Implements the IImageEditor interface from api/types/image-editor.d.ts.
 *
 * Accessed via `page.editor` after narrowing `page.editor.id` to `image-view`. Lets a script (and, through
 * `script.execute`, an agent) write the displayed image to a file as PNG.
 */
export class ImageEditorFacade extends EditorFacadeBase<ImageEditor> implements IAiVisible {
    constructor(private readonly editor: ImageEditor, readonly id: string, readonly name: string) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "ImageEditor",
            summary: "Image viewer: read the image, save or copy it.",
            members: IMAGE_EDITOR_MEMBERS,
            identitySummaries: { id: "Editor id: image-view.", name: "Editor display name." },
            identityIndex: 0,
            help: IMAGE_EDITOR_HELP,
            elements: IMAGE_ELEMENTS,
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

        const rasterized = await rasterToPngBlobWithDimensions(
            url,
            requestedMaxDimension ?? DEFAULT_READ_MAX_DIMENSION,
        );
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

    private requireImageSource(member: "saveOriginal" | "openInDrawingEditor"): void {
        const { url } = this.editor.state.get();
        if (!this.editor.pipe && !url) {
            throw new Error(`Image editor action unavailable: ${member} requires an image pipe or URL.`);
        }
    }
}
