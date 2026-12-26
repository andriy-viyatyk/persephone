import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IHtmlEditor } from "../../api/types/html-editor";
import type { HtmlEditor } from "../../editors/html";
import { writePngToFile } from "../../editors/shared/image-actions";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { errMessage } from "../../../shared/utils";

const HTML_ELEMENTS = [
    { name: "text-compare-left", purpose: "Compare with the left grouped page.", where: "left side of the HTML text toolbar, when comparison is available" },
    { name: "text-show-resources", purpose: "Show HTML resources.", where: "right side of the HTML text toolbar, before preview actions" },
    { name: "html-open-in-browser", purpose: "Open the source in a browser page.", where: "right side of the HTML toolbar, after Show Resources; only for a plain local file or an HTTP(S) source" },
    { name: "html-copy", purpose: "Copy the preview as an image.", where: "right side of the HTML toolbar, after Open in Browser (or Show Resources)" },
    { name: "html-more", purpose: "Open the image actions menu.", where: "right edge of the HTML toolbar" },
] as const;

const HTML_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "viewMounted", kind: "property", summary: "Whether the preview host is attached." },
    { name: "html", kind: "property", summary: "The HTML source (not the rendered DOM); undefined when not mounted." },
    { name: "capturing", kind: "property", summary: "Whether an image capture is running." },
    { name: "savePngToFile", kind: "method", signature: "savePngToFile(filePath): string", summary: "Capture the preview to a PNG file; returns the path.", caution: "may overwrite the file" },
    { name: "copyImageToClipboard", kind: "method", signature: "copyImageToClipboard()", summary: "Copy the preview as a PNG.", caution: "overwrites the clipboard" },
    { name: "openInImageView", kind: "method", signature: "openInImageView()", summary: "Open a capture in a new Image View page." },
    { name: "editImage", kind: "method", signature: "editImage()", summary: "Open a capture in a new Drawing Editor page." },
];

const HTML_EDITOR_HELP = `The preview is a sandboxed html-preview:// iframe. elements covers host chrome only, html is the source, and window.screen.snapshot() shows the preview's DOM — for the active page only, so show the page first. The preview tree is merged when Chromium reports at least three accessibility nodes.`;

/**
 * Safe facade around HtmlEditor for script access.
 * Implements the IHtmlEditor interface from api/types/html-editor.d.ts.
 *
 * - Minimal read-only facade — exposes the raw HTML source from the host.
 * - Stays sync; no queue.execute requests.
 */
export class HtmlEditorFacade extends ElementEditorFacade<HtmlEditor> implements IAiVisible, IHtmlEditor {
    constructor(private readonly editor: HtmlEditor, readonly id: "html-view", readonly name: string) {
        super(id, name, HTML_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "HtmlEditor",
            summary: "HTML preview: source and image capture.",
            members: HTML_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: HTML_EDITOR_HELP,
            summarize: () => ({
                kind: "HtmlEditor", id: this.id, name: this.name,
                htmlLength: this.html?.length,
                capturing: this.capturing,
            }),
        });
    }

    get viewMounted(): boolean {
        return this.editor.host !== null;
    }

    get html(): string | undefined {
        return this.editor.host?.state.get().content;
    }

    get capturing(): boolean {
        return this.editor.state.get().capturing ?? false;
    }

    async savePngToFile(filePath: string): Promise<string> {
        this.requireCaptureIdle();
        try {
            return await writePngToFile(this.editor, filePath);
        } catch (error) {
            throw new Error(`HTML preview cannot save PNG: ${errMessage(error)}`, { cause: error });
        }
    }

    async copyImageToClipboard(): Promise<void> {
        this.requireCaptureIdle();
        await this.editor.imageActions.copy();
    }

    async openInImageView(): Promise<void> {
        this.requireCaptureIdle();
        await this.editor.imageActions.openInImageView();
    }

    async editImage(): Promise<void> {
        this.requireCaptureIdle();
        await this.editor.imageActions.editImage();
    }

    private requireCaptureIdle(): void {
        if (this.capturing) {
            throw new Error("HTML preview image action is already in progress; wait for capturing to finish.");
        }
    }
}
