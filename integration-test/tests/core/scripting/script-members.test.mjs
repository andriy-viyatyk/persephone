import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closePages } from "./helpers.mjs";

/** Run `code` as an agent's script on `pageId`; the script returns a JSON value. */
async function run(ctx, pageId, code) {
    const result = await ctx.app.script.execute(code, pageId, "javascript");
    ctx.expect(result.isError ? result.text : "").toBe("");
    return JSON.parse(result.text);
}

function fixtureFolder(ctx, name, files) {
    const folder = ctx.fixture(name);
    mkdirSync(folder, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(path.join(folder, file), text);
    return folder;
}

export default [
    test("script members: the guide examples run as scripts", async (ctx) => {
        const folder = fixtureFolder(ctx, "us-2627/guide", { "left.txt": "left\nshared\n", "right.txt": "right\nshared\n" });
        const pages = [];
        try {
            const workspace = await ctx.app.pages.openFolder(folder);
            pages.push(workspace.id);
            const sidebar = await run(ctx, workspace.id, `
                const found = {};
                found.tab = (await page.tab.highlight("page-tab")).found;
                found.items = (await page.panels.explorer.listItems()).map(item => item.title).sort();
                page.panels.width = 320;
                found.width = page.panels.width;
                found.container = (await page.panels.highlight("secondary-views-container")).found;
                page.panels.explorer.openSearch();
                const end = Date.now() + 5000;
                while (!page.panels.search && Date.now() < end) await new Promise(r => setTimeout(r, 50));
                found.search = page.panels.search.id;
                found.rest = page.panels.rest === undefined;
                return found;`);
            ctx.expect(sidebar).toEqual({
                tab: true, items: ["left.txt", "right.txt"], width: 320, container: true, search: "search", rest: true,
            });

            const left = await ctx.app.pages.openFile(path.join(folder, "left.txt"));
            pages.push(left.id);
            const right = await ctx.app.pages.openFile(path.join(folder, "right.txt"));
            pages.push(right.id);
            await ctx.app.pages.group(left.id, right.id);
            const compare = await run(ctx, left.id, `
                app.pages.compare.enter(page.id);
                const result = await app.pages.compare.highlight("compare-exit");
                const listed = app.pages.compare.elements.map(element => element.name);
                app.pages.compare.exit(page.id);
                await app.ui.clearHighlights();
                return { found: result.found, listed };`);
            ctx.expect(compare).toEqual({ found: true, listed: ["compare-root", "compare-exit"] });
        } finally {
            try { await ctx.app.ui.clearHighlights(); } catch { /* cleanup */ }
            await closePages(ctx, pages);
        }
    }),

    test("script members: two editors highlight and list their controls", async (ctx) => {
        const pages = [];
        try {
            const text = await ctx.app.pages.addEditorPage("monaco", "plaintext", "us-2627.txt", "text\n");
            pages.push(text.id);
            const textResult = await run(ctx, text.id, `
                const result = await page.editor.highlight("text-word-wrap-toggle");
                return { found: result.found, listed: page.editor.elements.length > 0 };`);
            ctx.expect(textResult).toEqual({ found: true, listed: true });

            const grid = await ctx.app.pages.addEditorPage("grid-json", "json", "us-2627.grid.json", "[{\"a\":1}]");
            pages.push(grid.id);
            const gridResult = await run(ctx, grid.id, `
                const search = await page.editor.highlight("grid-search");
                const switcher = await page.editorSwitches.highlight("page-editor-switch");
                await app.ui.clearHighlights();
                return {
                    search: search.found, switcher: switcher.found,
                    listed: page.editor.elements.some(element => element.name === "grid-search"),
                };`);
            ctx.expect(gridResult).toEqual({ search: true, switcher: true, listed: true });
        } finally {
            try { await ctx.app.ui.clearHighlights(); } catch { /* cleanup */ }
            await closePages(ctx, pages);
        }
    }),
];
