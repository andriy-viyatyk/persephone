import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample } from "../helpers.mjs";
import { writeBrokenPowerPointSample, writePowerPointSample, writeReorderedPowerPointSample } from "../office-samples.mjs";

async function waitForPowerPointModel(ctx, pageId) {
    return ctx.waitFor(
        async (activeContext) => {
            try {
                return await activeContext.app.pages[pageId].editor.app.isLoaded;
            } catch {
                return null;
            }
        },
        (loaded) => loaded === true,
        { timeout: 15000 },
    );
}

function modelPath(pageId, member) {
    return `pages[${JSON.stringify(pageId)}].editor.app.${member}`;
}

export default [
    test("opens and renders both PowerPoint slides", async (ctx) => {
        await writePowerPointSample(ctx);
        let handle;
        try {
            handle = await openPublishedSample(ctx, "powerpoint-viewer", "powerpoint-viewer/sample.pptx");
            await waitForPowerPointModel(ctx, handle.id);
            const editor = ctx.app.pages[handle.id].editor;
            const stats = await editor.app.getStats();
            const outline = await editor.app.getOutline();
            ctx.expect(stats.slideCount).toBe(2);
            ctx.expect(outline.map((slide) => slide.title)).toEqual(["Sample Overview", "Sample Details"]);
            ctx.expect(await editor.evaluate("() => document.querySelectorAll('#slides .pptx-preview-slide-wrapper').length")).toBe(2);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("reads titles and text from both slides", async (ctx) => {
        await writePowerPointSample(ctx);
        let handle;
        try {
            handle = await openPublishedSample(ctx, "powerpoint-viewer", "powerpoint-viewer/sample.pptx");
            await waitForPowerPointModel(ctx, handle.id);
            const markdown = await ctx.callText(modelPath(handle.id, "getMarkdown"), [1, 2, { notes: false }]);
            ctx.expect(markdown).toContain("Sample Overview");
            ctx.expect(markdown).toContain("First slide text.");
            ctx.expect(markdown).toContain("Sample Details");
            ctx.expect(markdown).toContain("Second slide text.");
            ctx.expect(markdown.indexOf("Sample Overview") < markdown.indexOf("Sample Details")).toBe(true);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("moves the viewer to slide two", async (ctx) => {
        await writePowerPointSample(ctx);
        let handle;
        try {
            handle = await openPublishedSample(ctx, "powerpoint-viewer", "powerpoint-viewer/sample.pptx");
            await waitForPowerPointModel(ctx, handle.id);
            ctx.expect(await ctx.app.pages[handle.id].editor.app.goToSlide(2)).toBe(2);
            ctx.expect(await ctx.waitFor(
                modelPath(handle.id, "currentSlide"),
                (slide) => slide === 2,
                { timeout: 15000 },
            )).toBe(2);
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("shows the slides in the order of the deck, with shapes, notes and a picture in the list", async (ctx) => {
        await writeReorderedPowerPointSample(ctx);
        let handle;
        try {
            handle = await openPublishedSample(ctx, "powerpoint-viewer", "powerpoint-viewer/sample.pptx");
            await waitForPowerPointModel(ctx, handle.id);
            const editor = ctx.app.pages[handle.id].editor;
            const outline = await editor.app.getOutline();
            ctx.expect(outline.map((slide) => slide.title)).toEqual(["Sample Details", "Sample Overview"]);
            const shown = () => editor.evaluate("() => ({ fills: [...document.querySelectorAll('[data-slide=\"1\"] svg rect')].map((box) => getComputedStyle(box).fill), notes: document.querySelector('#notes-text').textContent, counter: document.querySelector('#counter').textContent, selected: document.querySelector('#list [aria-selected=true]')?.dataset.name })");
            const first = await shown();
            ctx.expect(first.fills.includes("rgb(204, 0, 0)")).toBe(true);
            ctx.expect(first.notes).toBe("Say this first.");
            ctx.expect(first.counter).toBe("1 / 2");
            await editor.click('[data-name="slide-2"]');
            const second = await ctx.waitFor(shown, (state) => state.counter === "2 / 2", { timeout: 15000 });
            ctx.expect(second.selected).toBe("slide-2");
            ctx.expect(second.notes).toBe("No notes for this slide");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),

    test("reports a parse error for a broken PowerPoint deck", async (ctx) => {
        await writeBrokenPowerPointSample(ctx);
        let handle;
        try {
            handle = await openPublishedSample(ctx, "powerpoint-viewer", "powerpoint-viewer/broken.pptx");
            const errorPath = modelPath(handle.id, "error");
            const error = await ctx.waitFor(errorPath, (value) => typeof value === "string" && value.length > 0, { timeout: 15000 });
            ctx.expect(typeof error).toBe("string");
            ctx.expect(error.length).toBeGreaterThan(0);
            const editor = ctx.app.pages[handle.id].editor;
            ctx.expect(await editor.app.isLoaded).toBe(false);
            const state = await editor.evaluate("() => { const element = document.querySelector('#message'); return { visible: !element.hidden, text: document.querySelector('#message-title').textContent }; }");
            ctx.expect(state.visible).toBe(true);
            ctx.expect(state.text).toBe("Could not open this file.");
        } finally {
            await closePublishedSample(ctx, handle);
        }
    }, { requires: ["launch", "published-board-checkout"] }),
];
