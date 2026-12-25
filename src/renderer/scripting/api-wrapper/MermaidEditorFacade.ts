import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IMermaidEditor } from "../../api/types/mermaid-editor";
import type { MermaidEditor } from "../../editors/mermaid";
import { writePngToFile } from "../../editors/shared/image-actions";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { errMessage } from "../../../shared/utils";

const MERMAID_ELEMENTS = [
    { name: "text-compare-left", purpose: "Compare with the left grouped page.", where: "left side of the Mermaid text toolbar, when comparison is available" },
    { name: "mermaid-theme", purpose: "Toggle light/dark rendering.", where: "right side of the Mermaid toolbar" },
    { name: "mermaid-look", purpose: "Choose the look.", where: "right side of the Mermaid toolbar, after Theme" },
    { name: "mermaid-layout", purpose: "Choose the layout.", where: "right side of the Mermaid toolbar, after Look" },
    { name: "mermaid-open-draw", purpose: "Open in the Drawing Editor.", where: "right side of the Mermaid toolbar, after Layout" },
    { name: "mermaid-convert-excalidraw", purpose: "Convert to Excalidraw.", where: "right side of the Mermaid toolbar, after Open in Drawing" },
    { name: "mermaid-save", purpose: "Save as PNG (native dialog).", where: "right side of the Mermaid toolbar, after Convert" },
    { name: "mermaid-copy", purpose: "Copy as PNG.", where: "right edge of the Mermaid toolbar" },
] as const;

const MERMAID_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "svgUrl", kind: "property", summary: "Rendered SVG as a data URL; \"\" while loading or after an error." },
    { name: "loading", kind: "property", summary: "Whether a render is running." },
    { name: "error", kind: "property", summary: "Render error, or \"\"." },
    { name: "lightMode", kind: "property", summary: "Whether the diagram renders in light mode." },
    { name: "savePngToFile", kind: "method", signature: "savePngToFile(filePath): string", summary: "Render at 1x to a PNG file (renders first if needed, creates folders); returns the path.", caution: "may overwrite the file" },
    { name: "toggleLightMode", kind: "method", signature: "toggleLightMode()", summary: "Toggle light mode and re-render." },
    { name: "openInDrawingEditor", kind: "method", signature: "openInDrawingEditor()", summary: "Open the diagram as an image in a new Drawing Editor page." },
    { name: "convertToExcalidraw", kind: "method", signature: "convertToExcalidraw()", summary: "Convert to a new Excalidraw page; falls back to an image." },
    { name: "copyImageToClipboard", kind: "method", signature: "copyImageToClipboard()", summary: "Copy the diagram as a PNG.", caution: "overwrites the clipboard" },
];

const MERMAID_EDITOR_HELP = `Content changes re-render after a short delay: wait for loading false before reading svgUrl. Export controls stay visible while disabled (loading or no SVG).`;

/**
 * Safe facade around MermaidEditor for script access.
 * Implements the IMermaidEditor interface from api/types/mermaid-editor.d.ts.
 *
 * - svgUrl is the rendered SVG as a data URL (recomputed by the editor's
 *   400 ms debounced render pipeline on host content change; theme, look and layout render immediately).
 * - loading/error indicate rendering state.
 * - All reads sync.
 */
export class MermaidEditorFacade extends ElementEditorFacade<MermaidEditor> implements IAiVisible, IMermaidEditor {
    constructor(private readonly editor: MermaidEditor, readonly id: "mermaid-view", readonly name: string) {
        super(id, name, MERMAID_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "MermaidEditor",
            summary: "Mermaid preview: render state and image export.",
            members: MERMAID_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: MERMAID_EDITOR_HELP,
            summarize: () => ({
                kind: "MermaidEditor", id: this.id, name: this.name,
                loading: this.loading,
                error: this.error,
                hasSvg: this.svgUrl.length > 0,
                lightMode: this.lightMode,
            }),
        });
    }

    get svgUrl(): string {
        return this.editor.state.get().svgUrl;
    }

    get loading(): boolean {
        return this.editor.state.get().loading;
    }

    get error(): string {
        return this.editor.state.get().error;
    }

    get lightMode(): boolean {
        return this.editor.state.get().lightMode;
    }

    /** Render the diagram to PNG and write it to `filePath`. Returns the path. */
    async savePngToFile(filePath: string): Promise<string> {
        try {
            return await writePngToFile(this.editor, filePath);
        } catch (error) {
            throw new Error(`Mermaid preview cannot save PNG: ${errMessage(error)}`, { cause: error });
        }
    }

    toggleLightMode(): void {
        this.editor.toggleLightMode();
    }

    openInDrawingEditor(): Promise<void> {
        return this.editor.imageActions.openInDrawingEditor();
    }

    convertToExcalidraw(): Promise<void> {
        return this.editor.convertToExcalidraw();
    }

    copyImageToClipboard(): Promise<void> {
        return this.editor.imageActions.copy();
    }
}
