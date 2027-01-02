import { test } from "../../../lib/context.mjs";
import { closePublishedSample, openPublishedSample, waitForModel } from "../helpers.mjs";

const sampleRel = "drawio-viewer/sample.drawio";
const requiresPublishedBoard = { requires: ["launch", "published-board-checkout"] };

async function waitForStats(ctx, id) {
    return ctx.waitFor(
        async (active) => {
            try {
                return await active.app.pages[id].editor.app.getStats();
            } catch {
                return null;
            }
        },
        (stats) => stats?.pageCount === 2,
    );
}

export default [
    test("opens and renders a two-page draw.io file in the registered viewer", async (ctx) => {
        let sample;
        try {
            sample = await openPublishedSample(ctx, "drawio-viewer", sampleRel);
            ctx.expect((await sample.editor.id).startsWith("board-editor:")).toBe(true);
            ctx.expect(await sample.editor.frameReady).toBe(true);
            await waitForModel(ctx, sample.id, "isLoaded", (value) => value === true);
            await waitForStats(ctx, sample.id);
            await sample.editor.waitFor({ selector: "#diagram img", state: "visible" });
        } finally {
            await closePublishedSample(ctx, sample);
        }
    }, requiresPublishedBoard),

    test("reads page names, shapes and labels from both draw.io pages", async (ctx) => {
        let sample;
        try {
            sample = await openPublishedSample(ctx, "drawio-viewer", sampleRel);
            await waitForModel(ctx, sample.id, "isLoaded", (value) => value === true);
            const stats = await waitForStats(ctx, sample.id);
            ctx.expect(stats.pageCount).toBe(2);
            ctx.expect(stats.pages.map(({ name }) => name)).toEqual(["Intake", "Archive"]);
            ctx.expect(stats.pages.map(({ shapes }) => shapes)).toEqual([2, 2]);

            const firstPage = await sample.editor.app.getShapes(1);
            const secondPage = await sample.editor.app.getShapes(2);
            ctx.expect(firstPage.map(({ text }) => text)).toEqual(["Intake Queue", "Validate Record"]);
            ctx.expect(secondPage.map(({ text }) => text)).toEqual(["Archive Store", "Retention Note"]);

            const labels = await ctx.callText(
                `pages[${JSON.stringify(sample.id)}].editor.app.getText`,
                ["all"],
            );
            for (const label of ["Intake Queue", "Validate Record", "Archive Store", "Retention Note"]) {
                ctx.expect(labels).toContain(label);
            }
        } finally {
            await closePublishedSample(ctx, sample);
        }
    }, requiresPublishedBoard),

    test("switches the rendered draw.io page through its model", async (ctx) => {
        let sample;
        try {
            sample = await openPublishedSample(ctx, "drawio-viewer", sampleRel);
            await waitForModel(ctx, sample.id, "isLoaded", (value) => value === true);
            await waitForStats(ctx, sample.id);

            const navigation = await sample.editor.app.goToPage("Archive");
            ctx.expect(navigation).toEqual({ page: 2, pageName: "Archive", shapes: 2, connections: 0 });
            ctx.expect(await waitForModel(ctx, sample.id, "currentPage", (value) => value === 2)).toBe(2);
            const activeTab = await ctx.callText(
                `pages[${JSON.stringify(sample.id)}].editor.evaluate`,
                ["() => document.querySelector('#pages [role=tab][aria-selected=true]')?.textContent"],
            );
            ctx.expect(activeTab).toBe("Archive");
        } finally {
            await closePublishedSample(ctx, sample);
        }
    }, requiresPublishedBoard),

    test("draws shapes with own properties, and returns from the text editor to the same draw.io page", async (ctx) => {
        let sample;
        let original;
        try {
            sample = await openPublishedSample(ctx, "drawio-viewer", sampleRel);
            const page = ctx.app.pages[sample.id];
            await waitForModel(ctx, sample.id, "isLoaded", (value) => value === true);
            const boardEditor = await sample.editor.id;
            await sample.editor.click("#pages [role=tab] >> nth=1");
            ctx.expect(await waitForModel(ctx, sample.id, "currentPage", (value) => value === 2)).toBe(2);

            // draw.io writes a shape that has properties as an <object> around its cell.
            await page.editorSwitches.switchTo("monaco");
            original = await ctx.callText(`pages[${JSON.stringify(sample.id)}].content`);
            const changed = original.replace(
                /<mxCell id="archive-store" value="Archive Store"([^>]*)>([\s\S]*?)<\/mxCell>/,
                '<object id="archive-store" label="Cold Store" owner="records"><mxCell$1>$2</mxCell></object>',
            );
            ctx.expect(changed).toContain("Cold Store");
            await ctx.set(`pages[${JSON.stringify(sample.id)}].content`, changed);
            await page.editorSwitches.switchTo(boardEditor);

            await waitForModel(ctx, sample.id, "isLoaded", (value) => value === true);
            ctx.expect(await waitForModel(ctx, sample.id, "currentPage", (value) => value === 2)).toBe(2);
            const shape = await sample.editor.app.getShape("Cold Store");
            ctx.expect(shape.data).toEqual({ owner: "records" });
            // Only what is drawn can have a ring.
            await sample.editor.app.focusShape("Cold Store");
            await sample.editor.waitFor({ selector: ".dv-ring", state: "visible" });
        } finally {
            if (original) {
                // The file as it was, for the other tests, and no question when the page closes.
                await ctx.set(`pages[${JSON.stringify(sample.id)}].content`, original);
                await ctx.app.pages[sample.id].save();
            }
            await closePublishedSample(ctx, sample);
        }
    }, requiresPublishedBoard),
];
