import { test } from "../../../lib/context.mjs";
import { closePage, makePng, openImagePage } from "../helpers.mjs";
import { withUserClipboard } from "../../helpers/clipboard.mjs";
import { openTextPage } from "../../helpers/shell-helpers.mjs";

export { restoreClipboard as afterEach } from "../../helpers/clipboard.mjs";

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

async function readPngSummary(ctx, path) {
    return JSON.parse(await ctx.script(`
        const bytes = await app.fs.readBinary(${JSON.stringify(path)});
        return JSON.stringify({ size: bytes.length, signature: Array.from(bytes.subarray(0, 8)) });
    `));
}

async function zoomText(ctx, page) {
    return ctx.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-type="image-view"] [data-part="zoom-indicator"]')?.textContent ?? ""`);
}

/** The zoom percentage and whether the whole image is inside its viewer. */
const imageView = (ctx, page) => ctx.app.window.screen.evaluate(`() => {
    const root = document.querySelector('[data-page-id="${page.id}"] [data-type="image-view"]');
    const viewer = root.getBoundingClientRect();
    const image = root.querySelector("img").getBoundingClientRect();
    return {
        zoom: parseInt(root.querySelector('[data-part="zoom-indicator"]').textContent, 10),
        width: viewer.width,
        inside: image.width > 0 && image.left >= viewer.left - 1 && image.right <= viewer.right + 1
            && image.top >= viewer.top - 1 && image.bottom <= viewer.bottom + 1,
        transform: root.querySelector('[data-part="image-container"]').style.transform,
    };
}`);

const fittedImage = (ctx, page) => ctx.waitFor((activeContext) => imageView(activeContext, page),
    (view) => view.inside && view.zoom < 100, { timeout: 3000, message: "the large image is fitted" });

const fittedSmaller = (ctx, page, than) => ctx.waitFor((activeContext) => imageView(activeContext, page),
    (view) => view.inside && view.zoom < than, { timeout: 3000, message: `the image is fitted below ${than}%` });

const imageSelector = (page) => `[data-page-id="${page.id}"] [data-type="image-view"]`;

const openLargeImage = (ctx, folder) => openImagePage(ctx, folder, "large.png", makePng(3000, 600));

export default [
    test("Image Viewer reads dimensions and bounds a large image", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2049/image/read", "wide.png", makePng(64, 32));
            const full = JSON.parse(await ctx.script(`
                const image = await page.editor.read();
                return JSON.stringify({ width: image.width, height: image.height, originalWidth: image.originalWidth, originalHeight: image.originalHeight, mimeType: image.mimeType });
            `));
            ctx.expect(full.width).toBe(64);
            ctx.expect(full.height).toBe(32);
            ctx.expect(full.originalWidth).toBe(64);
            ctx.expect(full.originalHeight).toBe(32);
            ctx.expect(full.mimeType).toBe("image/png");

            const bounded = JSON.parse(await ctx.script(`
                const image = await page.editor.read({ maxDimension: 16 });
                return JSON.stringify({ width: image.width, height: image.height, originalWidth: image.originalWidth, originalHeight: image.originalHeight });
            `));
            ctx.expect(bounded.width).toBe(16);
            ctx.expect(bounded.height).toBe(8);
            ctx.expect(bounded.originalWidth).toBe(64);
            ctx.expect(bounded.originalHeight).toBe(32);
        } finally {
            await closePage(ctx, page?.id);
        }
    }),

    test("Image Viewer zooms in, zooms out and resets to fit", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2049/image/zoom", "graphic.png", makePng(64, 32));
            const initial = await ctx.waitFor((activeContext) => zoomText(activeContext, page), (value) => value.endsWith("%"));
            ctx.expect(initial).toBe("100%");
            await ctx.app.window.screen.pressKey("=", { target: '[data-type="image-view"]' });
            const zoomedIn = await ctx.waitFor((activeContext) => zoomText(activeContext, page), (value) => value === "120%");
            ctx.expect(zoomedIn).toBe("120%");

            await ctx.app.window.screen.pressKey("-", { target: '[data-type="image-view"]' });
            const zoomedOut = await ctx.waitFor((activeContext) => zoomText(activeContext, page), (value) => value === "100%");
            ctx.expect(zoomedOut).toBe("100%");

            await ctx.app.window.screen.pressKey("=", { target: '[data-type="image-view"]' });
            await ctx.app.window.screen.pressKey("=", { target: '[data-type="image-view"]' });
            const zoomedFurther = await ctx.waitFor((activeContext) => zoomText(activeContext, page), (value) => value === "144%");
            ctx.expect(zoomedFurther).toBe("144%");
            await ctx.app.window.screen.pressKey("0", { target: '[data-type="image-view"]' });
            ctx.expect(await ctx.waitFor((activeContext) => zoomText(activeContext, page), (value) => value === initial)).toBe(initial);
        } finally {
            await closePage(ctx, page?.id);
        }
    }),

    test("Image Viewer saves a PNG and copies the image", async (ctx) => {
        let page;
        try {
            page = await openImagePage(ctx, "us-2049/image/export", "source.png", makePng(8, 4));
            await ctx.app.window.screen.click(`[data-page-id="${page.id}"] [data-name="image-save"]`);
            const saveMenu = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (snapshot) => snapshot.includes("Save as .png") && snapshot.includes("Save original"),
            );
            ctx.expect(saveMenu).toContain("Save original");
            const pngPath = ctx.fixture("us-2049/image/export/exported.png");
            ctx.expect(await ctx.app.pages[page.id].editor.savePngToFile(pngPath)).toBe(pngPath);
            const summary = await readPngSummary(ctx, pngPath);
            ctx.expect(summary.size > 8).toBe(true);
            ctx.expect(summary.signature).toEqual(pngSignature);
            ctx.expect(await withUserClipboard(ctx, () => ctx.app.pages[page.id].editor.copyImageToClipboard())).toBe(null);
        } finally {
            await closePage(ctx, page?.id);
        }
    }),

    test("Image Viewer opens an HTTP image from the fixture server", async (ctx) => {
        const url = ctx.httpUrl("/image.png");
        let pageId;
        try {
            await ctx.app.pages.openUrl(url);
            const imagePage = await ctx.waitFor(
                async (activeContext) => {
                    const pages = await ctx.app.pages.all;
                    return pages.find((entry) => entry.filePath === url && entry.editor === "image-view");
                },
                (entry) => entry !== undefined,
            );
            pageId = imagePage.id;
            const node = ctx.handle(ctx.app.pages[pageId]);
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.id, (editor) => editor === "image-view")).toBe("image-view");
            const dimensions = JSON.parse(await ctx.script(`
                const image = await page.editor.read({ maxDimension: 16 });
                return JSON.stringify({ width: image.width, height: image.height, originalWidth: image.originalWidth, originalHeight: image.originalHeight });
            `));
            ctx.expect(dimensions.width).toBe(2);
            ctx.expect(dimensions.height).toBe(2);
            ctx.expect(dimensions.originalWidth).toBe(2);
            ctx.expect(dimensions.originalHeight).toBe(2);
            ctx.expect(await node.editor.source).toBe(url);
        } finally {
            if (!pageId) {
                const existing = (await ctx.app.pages.all).find((entry) => entry.filePath === url && entry.editor === "image-view");
                pageId = existing?.id;
            }
            await closePage(ctx, pageId);
        }
    }),

    test("a fitted image is fitted again when its page is split", async (ctx) => {
        let page, other;
        try {
            page = await openLargeImage(ctx, "us-2625/image/split");
            other = await openTextPage(ctx, "us-2625/image/split", "other.txt", "other\n");
            await ctx.app.pages.showPage(page.id);
            const before = await fittedImage(ctx, page);
            await ctx.app.pages.group(page.id, other.id);
            await fittedSmaller(ctx, page, before.zoom);
        } finally {
            await closePage(ctx, other?.id);
            await closePage(ctx, page?.id);
        }
    }),

    test("an image zoomed back to fit follows the page again", async (ctx) => {
        let page, other;
        try {
            page = await openLargeImage(ctx, "us-2625/image/refit");
            other = await openTextPage(ctx, "us-2625/image/refit", "other.txt", "other\n");
            await ctx.app.pages.showPage(page.id);
            const before = await fittedImage(ctx, page);
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: -100 }, imageSelector(page));
            await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.zoom > before.zoom);
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: 100 }, imageSelector(page));
            await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.zoom <= before.zoom);
            await ctx.app.pages.group(page.id, other.id);
            await fittedSmaller(ctx, page, Math.round(before.zoom * 0.8));
        } finally {
            await closePage(ctx, other?.id);
            await closePage(ctx, page?.id);
        }
    }),

    test("a hidden image page is fitted when shown after the window changed", async (ctx) => {
        let page, other, size;
        try {
            if (await ctx.app.window.isMaximized) {
                await ctx.app.window.restore();
                await ctx.waitFor((activeContext) => activeContext.app.window.isMaximized, (value) => value === false);
            }
            size = await ctx.app.window.screen.evaluate("() => ({ width: window.outerWidth, height: window.outerHeight })");
            await ctx.app.window.screen.evaluate("() => window.resizeTo(1200, 800)");
            page = await openLargeImage(ctx, "us-2625/image/hidden");
            const before = await fittedImage(ctx, page);
            other = await openTextPage(ctx, "us-2625/image/hidden", "other.txt", "other\n");
            await ctx.app.window.screen.evaluate("() => window.resizeTo(800, 800)");
            await ctx.waitFor((activeContext) => activeContext.app.window.screen.evaluate("() => window.innerWidth"), (width) => width < 900);
            await ctx.app.pages.showPage(page.id);
            await fittedSmaller(ctx, page, before.zoom);
        } finally {
            if (size) await ctx.app.window.screen.evaluate(`() => window.resizeTo(${size.width}, ${size.height})`);
            await closePage(ctx, other?.id);
            await closePage(ctx, page?.id);
        }
    }),

    test("a zoomed or moved image keeps its view when the page is split", async (ctx) => {
        let page, other;
        try {
            page = await openLargeImage(ctx, "us-2625/image/keep");
            other = await openTextPage(ctx, "us-2625/image/keep", "other.txt", "other\n");
            await ctx.app.pages.showPage(page.id);
            const fit = await fittedImage(ctx, page);
            await ctx.app.window.screen.pressKey("=", { target: imageSelector(page) });
            const zoomed = await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.zoom > fit.zoom);
            await ctx.app.pages.group(page.id, other.id);
            await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.width < fit.width * 0.8);
            ctx.expect((await imageView(ctx, page)).zoom).toBe(zoomed.zoom);

            await ctx.app.window.screen.pressKey("0", { target: imageSelector(page) });
            await fittedImage(ctx, page);
            const center = JSON.parse(await ctx.app.window.screen.evaluate(`() => {
                const r = document.querySelector('${imageSelector(page)}').getBoundingClientRect();
                return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }`));
            await ctx.app.window.screen.dragTo({ from: center, to: { x: center.x + 60, y: center.y + 40 } });
            const moved = await imageView(ctx, page);
            ctx.expect(moved.transform).toContain("translate(60px, 40px)");
            await ctx.app.pages.ungroup(page.id);
            await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.width > moved.width * 1.2);
            ctx.expect((await imageView(ctx, page)).transform).toBe(moved.transform);
        } finally {
            await closePage(ctx, other?.id);
            await closePage(ctx, page?.id);
        }
    }),

    test("a sideways swipe does not zoom an image", async (ctx) => {
        let page;
        try {
            page = await openLargeImage(ctx, "us-2625/image/swipe");
            const fit = await fittedImage(ctx, page);
            await ctx.app.window.screen.wheel({ deltaX: 100, deltaY: 0 }, imageSelector(page));
            ctx.expect((await imageView(ctx, page)).zoom).toBe(fit.zoom);
            await ctx.app.window.screen.wheel({ deltaX: 100, deltaY: 4 }, imageSelector(page));
            ctx.expect((await imageView(ctx, page)).zoom).toBe(fit.zoom);
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: -100 }, imageSelector(page));
            await ctx.waitFor((activeContext) => imageView(activeContext, page), (view) => view.zoom > fit.zoom);
        } finally {
            await closePage(ctx, page?.id);
        }
    }),
];
