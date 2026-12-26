import { test } from "../../../lib/context.mjs";
import { closeEditorPage, closePage, openSvgPage, readPngSummary } from "../helpers.mjs";
import { withUserClipboard } from "../../helpers/clipboard.mjs";

export { restoreClipboard as afterEach } from "../../helpers/clipboard.mjs";

export const alone = "clipboard";

const initialSvg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">',
    '<rect width="120" height="80" fill="blue"/><text x="8" y="45">Original label</text>',
    "</svg>",
    "",
].join("\n");
const updatedSvg = initialSvg.replace("Original label", "Updated label");
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

export default [
    test("SVG Preview zooms in and resets to fit", async (ctx) => {
        let page;
        try {
            page = await openSvgPage(ctx, "us-2048/svg/zoom", "graphic.svg", initialSvg);
            const initialSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (snapshot) => snapshot.includes('image "SVG Preview"') && snapshot.includes('generic "100%"'),
            );
            ctx.expect(initialSnapshot).toContain('generic "100%"');

            await ctx.app.window.screen.pressKey("=", { target: "[data-type=\"image-view\"]" });
            const zoomedSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (snapshot) => snapshot.includes('generic "120%"'),
            );
            ctx.expect(zoomedSnapshot).toContain('generic "120%"');

            await ctx.app.window.screen.pressKey("0", { target: "[data-type=\"image-view\"]" });
            const resetSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (snapshot) => snapshot.includes('generic "100%"'),
            );
            ctx.expect(resetSnapshot).toContain('generic "100%"');
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("SVG Preview renders unsaved source edits", async (ctx) => {
        let page;
        try {
            page = await openSvgPage(ctx, "us-2048/svg/live-edit", "graphic.svg", initialSvg);
            ctx.expect(await ctx.app.pages[page.id].editor.id).toBe("svg-view");
            ctx.expect(await ctx.app.pages[page.id].editor.svg).toBe(initialSvg);
            ctx.expect(await ctx.app.pages[page.id].editor.viewMounted).toBe(true);

            await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
            await ctx.app.window.screen.pressKey("Control+a", { target: ".monaco-editor-host-root .monaco-editor" });
            await ctx.app.pages[page.id].editor.replaceSelection(updatedSvg);
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.callText(`pages[${JSON.stringify(page.id)}].content`),
                (content) => content === updatedSvg,
            )).toBe(updatedSvg);

            await ctx.app.pages[page.id].editorSwitches.switchTo("svg-view");
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "svg-view");
            ctx.expect(await ctx.app.pages[page.id].editor.svg).toBe(updatedSvg);
            const renderedImageSource = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate('() => document.querySelector(\'[data-type="image-view"] img\')?.getAttribute("src") ?? ""'),
                (source) => source.startsWith("data:image/svg+xml,")
                    && decodeURIComponent(source).includes("Updated label"),
            );
            ctx.expect(decodeURIComponent(renderedImageSource)).toContain("Updated label");
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("SVG PNG export writes a valid image and copy completes", async (ctx) => {
        let page;
        try {
            page = await openSvgPage(ctx, "us-2048/svg/export", "graphic.svg", initialSvg);
            const pngPath = ctx.fixture("us-2048/svg/export/graphic.png");
            ctx.expect(await ctx.app.pages[page.id].editor.savePngToFile(pngPath)).toBe(pngPath);
            const summary = await readPngSummary(ctx, pngPath);
            ctx.expect(summary.size > 8).toBe(true);
            ctx.expect(summary.signature).toEqual(pngSignature);
            ctx.expect(await withUserClipboard(ctx, () => ctx.app.pages[page.id].editor.copyImageToClipboard())).toBe(null);
        } finally {
            await closeEditorPage(ctx, page);
        }
    }),

    test("Open in Drawing opens the image in a new Drawing Editor page", async (ctx) => {
        let page;
        let drawingPage;
        try {
            page = await openSvgPage(ctx, "us-2048/svg/drawing", "graphic.svg", initialSvg);
            const known = new Set((await ctx.app.pages.all).map((entry) => entry.id));
            await ctx.app.pages[page.id].editor.openInDrawingEditor();
            const pages = await ctx.waitFor((active) => active.app.pages.all, (list) => list.some((entry) => !known.has(entry.id)));
            drawingPage = pages.find((entry) => !known.has(entry.id));
            await ctx.waitFor(async (active) => {
                try { return await active.app.pages[drawingPage.id].editor.app.elementCount; } catch { return null; }
            }, (count) => count === 1, { timeout: 15000 });
        } finally {
            if (drawingPage) await closePage(ctx, drawingPage.id);
            await closeEditorPage(ctx, page);
        }
    }),
];
