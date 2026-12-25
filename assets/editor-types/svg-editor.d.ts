import type { IElementHighlights } from "./element-highlights";

/**
 * ISvgEditor — script interface for the SVG preview.
 *
 * Obtained via `page.editor`. Only for text pages with SVG content.
 *
 * @example
 * const svg = page.editor;
 * console.log(svg.svg); // the SVG source
 */
export interface ISvgEditor extends IElementHighlights {
    readonly id: "svg-view";
    readonly name: string;
    /** True if the SVG preview content host is attached. */
    readonly viewMounted: boolean;
    /** The SVG source content, or undefined when the rendered view is not mounted. */
    readonly svg?: string;

    /**
     * Rasterise the SVG to PNG (1× scale) and write it to `filePath`. Parent
     * directories are created as needed. Returns the written path.
     *
     * @example
     * const svg = page.editor;
     * await svg.savePngToFile("D:/tmp/image.png");
     */
    savePngToFile(filePath: string): Promise<string>;

    openInDrawingEditor(): Promise<void>;
    copyImageToClipboard(): Promise<void>;
}
