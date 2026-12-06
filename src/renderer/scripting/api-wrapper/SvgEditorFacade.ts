import { EditorFacadeBase } from "./EditorFacadeBase";
import type { SvgEditor } from "../../editors/svg";
import { writePngToFile } from "../../editors/shared/image-actions";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { errMessage } from "../../../shared/utils";

const SVG_ELEMENTS = [
    { name: "text-compare-left", purpose: "Compare with the left grouped page.", where: "left side of the SVG text toolbar, when comparison is available" },
    { name: "svg-open-draw", purpose: "Open in the Drawing Editor.", where: "right side of the SVG toolbar" },
    { name: "svg-save", purpose: "Save as PNG (native dialog).", where: "right side of the SVG toolbar, after Open in Drawing" },
    { name: "svg-copy", purpose: "Copy as PNG.", where: "right edge of the SVG toolbar" },
] as const;

const SVG_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "viewMounted", kind: "property", summary: "Whether the preview host is attached." },
    { name: "svg", kind: "property", summary: "The SVG source; undefined when not mounted." },
    { name: "savePngToFile", kind: "method", signature: "savePngToFile(filePath): string", summary: "Rasterize at 1x to a PNG file (creates folders); returns the path.", caution: "may overwrite the file" },
    { name: "openInDrawingEditor", kind: "method", signature: "openInDrawingEditor()", summary: "Open as an image in a new Drawing Editor page." },
    { name: "copyImageToClipboard", kind: "method", signature: "copyImageToClipboard()", summary: "Copy as a PNG.", caution: "overwrites the clipboard" },
];

const SVG_EDITOR_HELP = "";

/**
 * Safe facade around SvgEditor for script access.
 * Implements the ISvgEditor interface from api/types/svg-editor.d.ts.
 *
 * - Minimal read-only facade — exposes the raw SVG source from the host.
 * - Stays sync; no queue.execute requests.
 */
export class SvgEditorFacade extends EditorFacadeBase<SvgEditor> implements IAiVisible {
    constructor(private readonly editor: SvgEditor, readonly id: string, readonly name: string) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "SvgEditor",
            summary: "SVG preview: source and PNG export.",
            members: SVG_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: SVG_EDITOR_HELP,
            elements: SVG_ELEMENTS,
            summarize: () => ({ kind: "SvgEditor", id: this.id, name: this.name, svgLength: this.svg?.length }),
        });
    }

    get viewMounted(): boolean {
        return this.editor.host !== null;
    }

    get svg(): string | undefined {
        return this.editor.host?.state.get().content;
    }

    /** Render the SVG to PNG and write it to `filePath`. Returns the path. */
    async savePngToFile(filePath: string): Promise<string> {
        try {
            return await writePngToFile(this.editor, filePath);
        } catch (error) {
            throw new Error(`SVG preview cannot save PNG: ${errMessage(error)}`, { cause: error });
        }
    }

    openInDrawingEditor(): Promise<void> {
        return this.editor.imageActions.openInDrawingEditor();
    }

    copyImageToClipboard(): Promise<void> {
        return this.editor.imageActions.copy();
    }
}
