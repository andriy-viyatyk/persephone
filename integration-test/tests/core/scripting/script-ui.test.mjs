import { test } from "../../../lib/context.mjs";
import { closePages, pagePath } from "./helpers.mjs";

const LOG_PAGE = "mcp-ui-log";

const logText = (ctx) => ctx.waitFor(
    async (c) => JSON.stringify(await c.app.pages[LOG_PAGE].editor.entries),
    (value) => typeof value === "string",
);

const pageData = (ctx, pageId, key) => ctx.waitFor(
    (c) => c.app.pages[pageId].data[key],
    (value) => typeof value === "string",
    // A property that is not set yet is a call error, not `undefined`.
    { retryErrors: true },
);

export default [
    test("a script keeps ui after a dialog was answered and other calls ran", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const code = [
                'const answer = await app.ui.input("US-2483 dialog", { value: "go" });',
                // The answering call still has its own context; touch `ui` after that call has ended.
                "await new Promise(r => setTimeout(r, 500));",
                'try { ui.log("US-2483 after dialog"); page.data.us2483Dialog = "logged"; }',
                "catch (error) { page.data.us2483Dialog = error.message; }",
                "return answer?.value;",
            ].join("\n");
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-dialog.js", code);
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const pending = await ctx.call(pagePath(page.id, "runScript"), [], { dialog: true });
            ctx.expect(pending.pending).toBe(true);
            await ctx.waitFor(
                (c) => c.call("dialogs[0].message", undefined, { dialog: true }).catch(() => ""),
                (value) => value === "US-2483 dialog",
            );
            await ctx.call("dialogs[0].click", ["OK"], { dialog: true });

            ctx.expect(await pageData(ctx, page.id, "us2483Dialog")).toBe("logged");
            ctx.expect(await logText(ctx)).toContain("US-2483 after dialog");
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
            await closePages(ctx, opened);
        }
    }),

    test("an F5 script keeps ui when an earlier agent script ends during the run", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const code = [
                "page.data.us2483F5 = true;",
                "await new Promise(r => setTimeout(r, 500));",
                'try { ui.log("US-2483 f5"); page.data.us2483F5Result = "logged"; }',
                "catch (error) { page.data.us2483F5Result = error.message; }",
            ].join("\n");
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-f5.js", code);
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const agent = ctx.call("script.execute", [[
                "page.data.us2483Agent = true;",
                "const end = Date.now() + 10000;",
                "while (!page.data.us2483F5 && Date.now() < end) await new Promise(r => setTimeout(r, 20));",
                'return "released";',
            ].join("\n"), page.id]);
            await ctx.waitFor((c) => c.app.pages[page.id].data.us2483Agent, (value) => value === true, { retryErrors: true });
            await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id=${JSON.stringify(page.id)}] [data-name="page-editor"]`);
            await ctx.app.window.screen.pressKey("F5");

            ctx.expect((await agent).text).toBe("released");
            ctx.expect(await pageData(ctx, page.id, "us2483F5Result")).toBe("logged");
            ctx.expect(await logText(ctx)).toContain("US-2483 f5");
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("ui is the script's own: not global, kept by a late callback, free to redeclare", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const page = await ctx.app.pages.addEmptyPage();
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);
            const run = async (code) => (await ctx.app.script.execute(code, page.id, "javascript")).text;

            ctx.expect(await run("return typeof globalThis.ui;")).toBe("undefined");
            ctx.expect(await run('return typeof ui + " " + typeof this.ui;')).toBe("function function");
            ctx.expect(await run('var ui = ui || "own"; return ui;')).toBe("own");
            ctx.expect(await run('const ui = "own"; return ui;')).toBe("own");
            ctx.expect(await run('let ui = "own"; return ui;')).toBe("own");
            ctx.expect(await run('function ui() { return "own"; } return ui();')).toBe("own");
            // None of the reads above may open the Log View.
            ctx.expect((await ctx.app.pages.all).some((entry) => entry.id === LOG_PAGE)).toBe(false);

            await run([
                "setTimeout(() => {",
                '    try { ui.log("US-2483 late"); page.data.us2483Late = "logged"; }',
                "    catch (error) { page.data.us2483Late = error.message; }",
                "}, 100);",
                "return 1;",
            ].join("\n"));
            ctx.expect(await pageData(ctx, page.id, "us2483Late")).toBe("logged");
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("autoload and library modules use their own ui", async (ctx) => {
        const opened = [LOG_PAGE];
        const root = ctx.fixture("us-2483/library");
        const autoloadFile = ctx.fixture("us-2483/library/autoload/us2483.js");
        const reload = '[data-name="autoload-reload"]';
        const previousPath = await ctx.app.settings.get("script-library.path");
        const autoload = [
            'const own = require("library/us2483/own-ui");',
            "export function register() {",
            "    globalThis.__us2483Own = own;",
            "    globalThis.__us2483Log = () => {",
            '        try { ui.log("US-2483 autoload"); globalThis.__us2483Autoload = "logged"; }',
            "        catch (error) { globalThis.__us2483Autoload = error.message; }",
            "    };",
            "}",
        ].join("\n");
        const writeAndShowReload = () => ctx.waitFor(async (c) => {
            await c.app.fs.write(autoloadFile, autoload);
            await c.app.window.screen.waitFor({ selector: reload, state: "visible", timeout: 1500 });
            return true;
        }, Boolean, { retryErrors: true, timeout: 10000 });
        try {
            // A Monaco page initializes the library service, which watches the folder.
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-autoload.js", "");
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.fs.mkdir(ctx.fixture("us-2483/library/autoload"));
            await ctx.app.fs.mkdir(ctx.fixture("us-2483/library/us2483"));
            await ctx.app.fs.write(ctx.fixture("us-2483/library/us2483/own-ui.js"), 'var ui = ui || "own";\nmodule.exports = ui; // ends in a comment');
            await ctx.app.fs.write(ctx.fixture("us-2483/library/us2483/broken.js"), "const a = null;\na.x;");
            await ctx.app.settings.set("script-library.path", root);

            // The autoload context is created while this agent script is open, and outlives it.
            const agent = ctx.script([
                "globalThis.__us2483Waiting = true;",
                "const end = Date.now() + 20000;",
                "while (!globalThis.__us2483Log && Date.now() < end) await new Promise(r => setTimeout(r, 20));",
                'return "released";',
            ].join("\n"));
            await ctx.waitFor((c) => c.script("return String(!!globalThis.__us2483Waiting);"), (value) => value === "true");
            await writeAndShowReload();
            await ctx.app.window.screen.click(reload);
            ctx.expect(await agent).toBe("released");

            await ctx.script('setTimeout(() => globalThis.__us2483Log?.(), 100); return "scheduled";');
            ctx.expect(await ctx.waitFor(
                (c) => c.script("return String(globalThis.__us2483Autoload);"),
                (value) => value !== "undefined",
            )).toBe("logged");
            ctx.expect(await ctx.script("return String(globalThis.__us2483Own);")).toBe("own");

            const failure = await ctx.app.script.execute('require("library/us2483/broken")', page.id, "javascript");
            ctx.expect(/broken\.js:2:\d+/.test(failure.text)).toBe(true);
            ctx.expect(failure.text.split("broken.js:").length).toBe(2);
        } finally {
            // Removing the file and reloading disposes the autoload context.
            await ctx.app.fs.delete(autoloadFile).catch(() => {});
            await ctx.app.window.screen.waitFor({ selector: reload, state: "visible", timeout: 3000 })
                .then(() => ctx.app.window.screen.click(reload)).catch(() => {});
            await ctx.script("delete globalThis.__us2483Log; delete globalThis.__us2483Own; delete globalThis.__us2483Autoload; delete globalThis.__us2483Waiting; return 1;").catch(() => {});
            await ctx.app.settings.set("script-library.path", previousPath ?? "").catch(() => {});
            await ctx.app.fs.removeDir(root, true).catch(() => {});
            await closePages(ctx, opened);
        }
    }),
];
