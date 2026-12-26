import { test } from "../../../lib/context.mjs";
import { closePages, pagePath } from "./helpers.mjs";

const LOG_PAGE = "mcp-ui-log";

const logEntries = (ctx) => ctx.app.pages[LOG_PAGE].editor.entries;
const entryText = (entry) => (typeof entry.text === "string" ? entry.text : JSON.stringify(entry.text ?? ""));
const pageExists = async (ctx, pageId) => (await ctx.app.pages.all).some((page) => page.id === pageId);

/** Run `body` with an empty javascript page and no Log View before or after. */
async function withPage(ctx, body) {
    await closePages(ctx, [LOG_PAGE]);
    let page;
    try {
        page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2629.js", "");
        await body(page);
    } finally {
        await closePages(ctx, [page?.id, LOG_PAGE]);
    }
}

const execute = (ctx, page, code) => ctx.app.script.execute(code, page.id, "javascript");

/**
 * A session-only javascript page: "View Source" of an Incognito page. The script is run by the key F5,
 * so it is the user's own run.
 */
async function withPrivatePage(ctx, body) {
    await closePages(ctx, [LOG_PAGE]);
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    try {
        await ctx.openBrowser(ctx.httpUrl("/browser/downloads/index.html"), { incognito: true });
        const browserId = (await ctx.app.pages.all).find((page) => !known.has(page.id) && page.editor === "browser-view").id;
        await ctx.app.pages.showPage(browserId);
        const before = new Set((await ctx.app.pages.all).map((page) => page.id));
        // Menu rows are disabled until the tab knows its address: reopen the menu until the row is enabled.
        await ctx.waitFor((active) => active.script(`
            const row = document.querySelector('[data-name="page-menu"] [data-name="view-source"]');
            const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
            (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${browserId}"] [data-name="toolbar-more"]'))?.click();
            return enabled;`), (text) => text === "true");
        const pages = await ctx.waitFor((active) => active.app.pages.all,
            (items) => items.some((page) => !before.has(page.id)));
        const pageId = pages.find((page) => !before.has(page.id)).id;
        await ctx.app.pages.showPage(pageId);
        const title = await ctx.callText(pagePath(pageId, "title"));
        const run = async (code) => {
            await ctx.set(pagePath(pageId, "content"), code);
            await ctx.set(pagePath(pageId, "language"), "javascript");
            await ctx.waitFor((active) => active.script(`
                const lines = document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"] .view-lines');
                if (!lines?.textContent.includes("us2629")) return false;
                document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"] textarea, [data-name="page-slot"][data-page-id="${pageId}"] .native-edit-context')?.focus();
                return true;`), (text) => text === "true");
            await ctx.app.window.screen.pressKey("F5");
        };
        await body({ pageId, title, run });
    } finally {
        const added = (await ctx.app.pages.all).filter((page) => !known.has(page.id)).map((page) => page.id);
        await closePages(ctx, [...added, LOG_PAGE]);
    }
}

export default [
    test("Script output: console after ui reaches the Log View", (ctx) => withPage(ctx, async (page) => {
        const result = await execute(ctx, page, [
            "const { log } = console;",
            'console.log("us2629-before");',
            'ui.log("us2629-ui");',
            'log("us2629-after", { n: 1n });',
            'console.warn("us2629-warn");',
            'setTimeout(() => console.log("us2629-late"), 200);',
        ].join("\n"));
        ctx.expect(result.isError).toBe(false);
        const entries = await ctx.waitFor((c) => logEntries(c),
            (items) => items.some((entry) => entryText(entry).includes("us2629-late")));
        const texts = entries.map(entryText);
        ctx.expect(texts.some((text) => text.includes('us2629-after {"n":"1"}'))).toBe(true);
        ctx.expect(entries.some((entry) => entry.type === "log.warn" && entryText(entry).includes("us2629-warn"))).toBe(true);
        ctx.expect(texts.some((text) => text.includes("us2629-before"))).toBe(false);
        ctx.expect(texts.filter((text) => text.includes("us2629-ui")).length).toBe(1);
        const captured = JSON.stringify(result.consoleLogs);
        for (const marker of ["us2629-before", "us2629-after", "us2629-warn"]) ctx.expect(captured).toContain(marker);

        await execute(ctx, page, [
            "ui.preventConsoleLog();",
            'console.log("us2629-prevented");',
            'console.error("us2629-error");',
        ].join("\n"));
        const second = (await ctx.waitFor((c) => logEntries(c),
            (items) => items.some((entry) => entryText(entry).includes("us2629-error")))).map(entryText);
        ctx.expect(second.some((text) => text.includes("us2629-prevented"))).toBe(false);
    })),

    test("Script output: every console method exists and a closed Log View stays closed", (ctx) => withPage(ctx, async (page) => {
        const methods = await execute(ctx, page,
            'console.debug("x"); console.table([1]); Object.keys(console); typeof console.dir');
        ctx.expect(methods.isError ? methods.text : "").toBe("");
        ctx.expect(methods.text).toBe("function");
        const closed = await execute(ctx, page, [
            'ui.log("a");',
            `await app.pages.closePage("${LOG_PAGE}");`,
            'console.log("b");',
            `return String((await app.pages.all).some(p => p.id === "${LOG_PAGE}"));`,
        ].join("\n"));
        ctx.expect(closed.text).toBe("false");
    })),

    test("Script output: a script on a private page does not forward its console", (ctx) =>
        withPrivatePage(ctx, async ({ title, run }) => {
            await run([
                'ui.log("us2629-explicit");',
                'console.log("us2629-private");',
                'ui.log("us2629-done");',
            ].join("\n"));
            await ctx.waitFor((c) => pageExists(c, LOG_PAGE), Boolean);
            const texts = (await ctx.waitFor((c) => logEntries(c),
                (items) => items.some((entry) => entryText(entry).includes("us2629-done")))).map(entryText);
            ctx.expect(texts.some((text) => text.includes("us2629-explicit"))).toBe(true);
            ctx.expect(texts.some((text) => text.includes("us2629-private"))).toBe(false);
            ctx.expect(texts.some((text) => text.includes(title))).toBe(false);
        }), { requires: ["launch"] }),

    test("Script output: page.grouped of a private page is not the Log View", (ctx) =>
        withPrivatePage(ctx, async ({ run }) => {
            await run('ui.log("us2629-explicit"); page.grouped.content = "us2629-grouped"; ui.log("us2629-done");');
            const entries = await ctx.waitFor((c) => logEntries(c),
                (items) => items.some((entry) => entryText(entry).includes("us2629-done")));
            ctx.expect(entries.some((entry) => entryText(entry).includes("us2629-explicit"))).toBe(true);
            ctx.expect(await ctx.app.pages[LOG_PAGE].content).not.toContain("us2629-grouped");
        }), { requires: ["launch"] }),

    // Guard: the script's page is the private browser page itself, which has no text editor.
    test("Script output: a script on a private browser page does not forward its console", async (ctx) => {
        await closePages(ctx, [LOG_PAGE]);
        let browser;
        try {
            browser = await ctx.openBrowser(ctx.httpUrl("/browser/downloads/index.html"), { incognito: true });
            const result = await ctx.app.script.execute(
                'ui.log("us2629-explicit"); console.log("us2629-private"); ui.log("us2629-done");',
                browser.pageId, "javascript");
            ctx.expect(result.isError ? result.text : "").toBe("");
            const texts = (await ctx.waitFor((c) => logEntries(c),
                (items) => items.some((entry) => entryText(entry).includes("us2629-done")))).map(entryText);
            ctx.expect(texts.some((text) => text.includes("us2629-explicit"))).toBe(true);
            ctx.expect(texts.some((text) => text.includes("us2629-private"))).toBe(false);
        } finally {
            await closePages(ctx, [browser?.pageId, LOG_PAGE]);
        }
    }),

    test("Script output: a library module's console reaches the Log View", (ctx) => withPage(ctx, async (page) => {
        const library = ctx.fixture("us-2629/log-lib");
        await ctx.app.fs.write(`${library}/us2629-log.js`, 'module.exports = () => console.log("us2629-module");\n');
        const previous = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.settings.set("script-library.path", library);
            const result = await execute(ctx, page,
                'const log = require("library/us2629-log"); ui.log("us2629-ui"); log(); 1');
            ctx.expect(result.isError ? result.text : "").toBe("");
            await ctx.waitFor((c) => logEntries(c),
                (items) => items.some((entry) => entryText(entry).includes("us2629-module")));
        } finally {
            await ctx.app.settings.set("script-library.path", previous ?? "");
        }
    })),

    test("Script output: results keep BigInt, Map and Set", (ctx) => withPage(ctx, async (page) => {
        const nested = await execute(ctx, page, '({ n: 1n, m: new Map([["a", 2n]]), s: new Set([1]) })');
        ctx.expect(JSON.parse(nested.text)).toEqual({ n: "1", m: [["a", "2"]], s: [1] });
        const map = await execute(ctx, page, "new Map([[1, 1n]])");
        ctx.expect(map.isError ? map.text : "").toBe("");
        ctx.expect(JSON.parse(map.text)).toEqual([[1, "1"]]);
        const shared = await execute(ctx, page, "const o = { a: 1 }; const r = { x: o, y: o }; r.self = r; r");
        ctx.expect(JSON.parse(shared.text)).toEqual({ x: { a: 1 }, y: { a: 1 }, self: "[Circular Reference]" });
    })),

    test("Script output: a worker reads proxied values", (ctx) => withPage(ctx, async (page) => {
        const result = await execute(ctx, page, [
            "const value = await app.runAsync(async (d, proxy) => ({",
            "    count: await proxy.count,",
            "    deep: await proxy.a.b,",
            "    same: typeof (await proxy),",
            "    sum: await proxy.add(1, 2),",
            '    fn: await proxy.add.then(() => "", (e) => e.message),',
            '}), null, { count: 5, a: { b: "x" }, add: (x, y) => x + y });',
            "return JSON.stringify(value);",
        ].join("\n"));
        ctx.expect(result.isError ? result.text : "").toBe("");
        const value = JSON.parse(result.text);
        ctx.expect([value.count, value.deep, value.same, value.sum]).toEqual([5, "x", "function", 3]);
        ctx.expect(value.fn).toContain("is a function");
    })),

    test("Script output: completeWithPromise raises no rejection of its own", (ctx) => withPage(ctx, async (page) => {
        await ctx.call("ui.alerts.closeAll", []);
        const result = await execute(ctx, page, [
            'const p = ui.show.progress("p");',
            'const f = Promise.reject(new Error("us2629-progress"));',
            "f.catch(() => {});",
            "p.completeWithPromise(f);",
            "await new Promise(r => setTimeout(r, 500));",
            "return JSON.stringify([p.completed, app.ui.alerts.list()]);",
        ].join("\n"));
        try {
            const [completed, alerts] = JSON.parse(result.text);
            ctx.expect(completed).toBe(true);
            ctx.expect(JSON.stringify(alerts).includes("us2629-progress")).toBe(false);
        } finally {
            await ctx.call("ui.alerts.closeAll", []);
        }
    })),

    test("Script output: the result of a script that closed its private page stays private", (ctx) =>
        withPrivatePage(ctx, async ({ pageId, run }) => {
            const before = new Set((await ctx.app.pages.all).map((page) => page.id));
            await run('await app.pages.closePage(page.id); return "us2629-closed";');
            const pages = await ctx.waitFor((c) => c.app.pages.all,
                (items) => !items.some((page) => page.id === pageId) && items.some((page) => !before.has(page.id)));
            const resultId = pages.find((page) => !before.has(page.id)).id;
            await ctx.waitFor((c) => c.app.window.screen.evaluate(`() => Boolean(document.querySelector(
                '[data-name="page-tab"][data-page-id="${resultId}"] [data-name="tab-session-only"]'))`), Boolean);
        }), { requires: ["launch"] }),

    test("Script output: a library sibling folder is not the library and import is named", (ctx) => withPage(ctx, async (page) => {
        const library = ctx.fixture("us-2629/lib");
        const sibling = ctx.fixture("us-2629/lib2/count.js");
        await ctx.app.fs.write(`${library}/keep.js`, "module.exports = 1;\n");
        await ctx.app.fs.write(sibling,
            "globalThis.__us2629 = (globalThis.__us2629 || 0) + 1;\nmodule.exports = globalThis.__us2629;\n");
        const previous = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.settings.set("script-library.path", library);
            const path = JSON.stringify(sibling);
            const result = await execute(ctx, page, `[require(${path}), require(${path})].join()`);
            ctx.expect(result.text).toBe("1,1");
        } finally {
            await ctx.app.settings.set("script-library.path", previous ?? "");
        }
        const failure = await execute(ctx, page, 'import x from "y";\nx');
        ctx.expect(failure.isError).toBe(true);
        ctx.expect(failure.text).toContain("require(");
    })),
];
