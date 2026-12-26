// US-2627: a script reads the page objects directly, so each new member asks who the caller is.
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { withLinks, withServers } from "./helpers.mjs";

/** Script text: try each entry and keep the error code, or "allowed". */
const probe = (setup, entries) => `${setup}
    const out = {};
    for (const [name, read] of Object.entries({ ${entries.map((entry) => `${JSON.stringify(entry)}: () => ${entry}`).join(", ")} })) {
        try { await read(); out[name] = "allowed"; }
        catch (error) { out[name] = error.code ?? String(error.message); }
    }`;

async function runAsAgent(ctx, pageId, setup, entries) {
    const result = await ctx.app.script.execute(`${probe(setup, entries)}\n return out;`, pageId, "javascript");
    ctx.expect(result.isError ? result.text : "").toBe("");
    return JSON.parse(result.text);
}

/** The same script as the text of a JavaScript page, run with F5: a run of the user. */
async function runAsUser(ctx, owned, setup, entries) {
    const code = `${probe(setup, entries)}\n page.data.us2627 = JSON.stringify(out);`;
    const script = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2627.js", code);
    owned.pages.push(script.id);
    await ctx.app.pages.showPage(script.id);
    const slot = `[data-name="page-slot"][data-page-id="${script.id}"]`;
    await ctx.waitFor((active) => active.script(`
        const lines = document.querySelector('${slot} .view-lines');
        if (!lines?.textContent.includes("const")) return false;
        document.querySelector('${slot} textarea, ${slot} .native-edit-context')?.focus();
        return true;`), (text) => text === "true");
    await ctx.app.window.screen.pressKey("F5");
    const data = await ctx.waitFor((active) => active.app.pages[script.id].data, (value) => !!value?.us2627, { timeout: 30000 });
    return JSON.parse(data.us2627);
}

const refused = (entries) => Object.fromEntries(entries.map((entry) => [entry, "private-page"]));
const refusedEntries = (result) => Object.keys(result).filter((entry) => result[entry] === "private-page");

export default [
    test("script members: an agent's script is refused on a user's private browser page", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async ({ urlA, mdId, userOpen, newBrowserPage }) => {
                const before = (await ctx.app.pages.all).map((page) => page.id);
                await userOpen(urlA);
                const browserId = await newBrowserPage(before);
                const setup = `const p = app.pages.findPage(${JSON.stringify(browserId)});`;
                const entries = [
                    "p.tab.elements", "p.tab.highlight(\"page-tab\")", "p.editorSwitches.elements", "p.panels.elements",
                    "p.panels.highlight(\"page-nav-panel\")", "p.panels.explorer", "p.panels[\"clipboard\"]",
                    "p.editor.elements", "p.editor.highlight(\"url-input\")",
                    "p.history.entries", "p.panels.items", "p.editorSwitches.current",
                ];
                ctx.expect(await runAsAgent(ctx, mdId, setup, entries)).toEqual(refused(entries));
                ctx.expect(refusedEntries(await runAsUser(ctx, owned, setup, entries))).toEqual([]);
                await ctx.app.ui.clearHighlights();
            });
        });
    }, { requires: ["launch"] }),

    test("script members: an agent's script is refused on a session-only page, the user's script is not", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async ({ urlA, mdId, userOpen, newBrowserPage }) => {
                const before = (await ctx.app.pages.all).map((page) => page.id);
                await userOpen(urlA);
                const browserId = await newBrowserPage(before);
                const sources = [await viewSource(ctx, owned, browserId), await viewSource(ctx, owned, browserId)];
                const [leftId, rightId] = sources;
                await ctx.app.pages.group(leftId, rightId);
                await ctx.app.pages.compare.enter(leftId);
                const setup = `await app.pages.showPage(${JSON.stringify(leftId)});
                    const p = app.pages.findPage(${JSON.stringify(leftId)});`;
                const entries = [
                    "p.tab.elements", "p.tab.highlight(\"page-tab\")", "p.panels.elements", "p.panels.explorer",
                    "p.editorSwitches.elements", "app.pages.compare.elements", "app.pages.compare.highlight(\"compare-exit\")",
                ];
                ctx.expect(await runAsAgent(ctx, mdId, setup, entries)).toEqual(refused(entries));
                ctx.expect(refusedEntries(await runAsUser(ctx, owned, setup, entries))).toEqual([]);
                await ctx.app.ui.clearHighlights();
                await closeOwnedPages(ctx, sources);
            });
        });
    }, { requires: ["launch"] }),
];

/** The page menu "View Source" of a browser page; returns the new session-only text page. */
async function viewSource(ctx, owned, browserId) {
    // Not activatePage: `pages.activePage` is refused while a user's private page is the active one.
    await ctx.app.pages.showPage(browserId);
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    // The rows are disabled until the browser tab knows its address, and an open menu keeps that state: reopen it.
    await ctx.waitFor((active) => active.script(`
        const row = document.querySelector('[data-name="page-menu"] [data-name="view-source"]');
        const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
        (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${browserId}"] [data-name="toolbar-more"]'))?.click();
        return enabled;`), (text) => text === "true");
    const pages = await ctx.waitFor((active) => active.app.pages.all, (items) => items.some((page) => !before.has(page.id)));
    const id = pages.find((page) => !before.has(page.id)).id;
    owned.pages.push(id);
    return id;
}
