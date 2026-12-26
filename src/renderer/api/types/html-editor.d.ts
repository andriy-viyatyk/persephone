import type { IElementHighlights } from "./element-highlights";

/**
 * IHtmlEditor — script interface for the HTML preview.
 *
 * Obtained via `page.editor`. Only for text pages with HTML content.
 *
 * @example
 * const htmlEditor = page.editor;
 * console.log(htmlEditor.html); // the HTML source
 */
export interface IHtmlEditor extends IElementHighlights {
    readonly id: "html-view";
    readonly name: string;
    /** True if the HTML preview content host is attached. */
    readonly viewMounted: boolean;
    /** The HTML source content, or undefined when the rendered view is not mounted. */
    readonly html?: string;
    readonly capturing: boolean;

    savePngToFile(filePath: string): Promise<string>;
    copyImageToClipboard(): Promise<void>;
    openInImageView(): Promise<void>;
    editImage(): Promise<void>;
}
