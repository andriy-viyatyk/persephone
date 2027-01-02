import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample, samePublishedRoot } from "../helpers.mjs";

export default [
    test("font viewer opens metadata and previews the sample font", async (ctx) => {
        const handle = await openPublishedSample(ctx, "font-viewer", "font-viewer/KaTeX_Main-Regular.ttf");
        try {
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
            await ctx.waitFor(`pages[${JSON.stringify(handle.id)}].editor.frameReady`, (ready) => ready === true);
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#viewer').hidden"), (hidden) => hidden === false, { timeout: 10000 });
            const state = await editor.evaluate("() => ({ family: document.querySelector('#family').innerText.trim(), style: document.querySelector('#subtitle').innerText.trim(), metadata: document.querySelector('#metadata').innerText, large: document.querySelector('#large').innerText, lineCount: document.querySelectorAll('#lines > *').length, fonts: [...document.fonts].filter((face) => face.status === 'loaded').length })");
            ctx.expect(state.family).toBe("KaTeX_Main");
            ctx.expect(state.style).toBe("Regular");
            ctx.expect(state.metadata).toContain("Glyph count");
            ctx.expect(state.large).toContain("The quick brown fox");
            ctx.expect(state.lineCount > 3).toBe(true);
            ctx.expect(state.fonts).toBe(1);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("font viewer lists glyphs by Unicode block and finds one", async (ctx) => {
        const handle = await openPublishedSample(ctx, "font-viewer", "font-viewer/KaTeX_Main-Regular.ttf");
        try {
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
            await ctx.waitFor(() => editor.evaluate("() => Boolean(document.querySelector('#views [data-name=glyphs]')?.getClientRects().length)"), (ready) => ready === true, { timeout: 10000 });
            await editor.click("#views [data-name=glyphs]");
            await ctx.waitFor(() => editor.evaluate("() => document.querySelectorAll('#glyphs .fv-cell path').length"), (count) => count > 0, { timeout: 10000 });
            ctx.expect(await editor.evaluate("() => document.querySelector('#coverage').innerText")).toContain("Basic Latin");
            await editor.type("#search", "U+0041");
            await ctx.waitFor(() => editor.evaluate("() => document.querySelectorAll('#glyphs .fv-cell').length"), (count) => count === 1, { timeout: 10000 });
            const glyph = await editor.evaluate("() => document.querySelector('#glyph').innerText");
            ctx.expect(glyph).toContain("U+0041");
            ctx.expect(glyph).toContain("Basic Latin");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("font viewer shows a visible error for a corrupt font", async (ctx) => {
        const handle = await openPublishedSample(ctx, "font-viewer", "font-viewer/corrupt.ttf");
        try {
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(samePublishedRoot(await editor.boardRoot, handle.root)).toBe(true);
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('#state').dataset.tone === 'danger'"), (error) => error === true, { timeout: 10000 });
            const state = await editor.evaluate("() => ({ text: document.querySelector('#state').innerText, viewerHidden: document.querySelector('#viewer').hidden })");
            ctx.expect(state.text.includes("Could not open font.") || state.text.includes("Unsupported font format.")).toBe(true);
            ctx.expect(state.viewerHidden).toBe(true);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
