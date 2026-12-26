// A value of the wrong type is refused with the member, the expected type and the type that arrived.
import { test } from "../../../lib/context.mjs";
import { closePages, pagePath } from "./helpers.mjs";

const LOG_PAGE = "mcp-ui-log";

const addTextPage = (ctx, title, content) => ctx.app.pages.addEditorPage("monaco", "plaintext", title, content);
const pageCount = async (ctx) => (await ctx.app.pages.all).length;
const assigns = (ctx, path, value, message) => ctx.expect.rejects(() => ctx.set(path, value), { message });
const calls = (ctx, path, args, message) => ctx.expect.rejects(() => ctx.call(path, args), { message });

export default [
    test("value types: call names the member and the type", async (ctx) => {
        const opened = [];
        try {
            const page = await addTextPage(ctx, "us2666-call.txt", "keep");
            opened.push(page.id);
            const content = pagePath(page.id, "content");

            await assigns(ctx, content, 5, "content takes a string, got a number.");
            await assigns(ctx, content, null, "content takes a string, got null.");
            ctx.expect(await ctx.callText(content)).toBe("keep");
            // An object assigned over `call` to a text member is written as JSON text.
            await ctx.set(content, { a: 1 });
            ctx.expect(JSON.parse(await ctx.callText(content))).toEqual({ a: 1 });

            await assigns(ctx, pagePath(page.id, "language"), 5, "language takes a string, got a number.");
            await assigns(ctx, pagePath(page.id, "panels.width"), "x", "width takes a number, got a string.");
            await assigns(ctx, "boards.callTimeoutMs", "x", "boards.callTimeoutMs takes a number, got a string.");
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("value types: MCP Inspector settings are checked", async (ctx) => {
        const opened = [];
        try {
            const page = await ctx.app.pages.showMcpInspectorPage();
            opened.push(page.id);
            const member = (name) => pagePath(page.id, `editor.${name}`);
            const read = async () => Promise.all(["url", "connectionName", "transportType"]
                .map((name) => ctx.callText(member(name))));
            const before = await read();

            await assigns(ctx, member("url"), 5, "url takes a string, got a number.");
            await assigns(ctx, member("connectionName"), true, "connectionName takes a string, got a boolean.");
            await assigns(ctx, member("transportType"), "ftp", 'transportType takes "http" or "stdio".');
            ctx.expect(await read()).toEqual(before);
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("value types: scripts get the same message", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const page = await addTextPage(ctx, "us2666-script.txt", "keep");
            opened.push(page.id);
            const code = `
                const messages = [];
                const attempt = (run) => {
                    try { run(); messages.push("no error"); } catch (error) { messages.push(error.message); }
                };
                const language = app.settings.language;
                attempt(() => { page.content = 5; });
                attempt(() => { page.grouped.content = 5; });
                attempt(() => { page.language = undefined; });
                attempt(() => { app.settings.language = 5; });
                const overlay = await app.ui.createProgress("us2666");
                attempt(() => { overlay.label = 5; });
                attempt(() => { ui.show.grid([]).data = "x"; });
                attempt(() => { ui.show.text("x").text = 5; });
                attempt(() => { ui.show.progress("x").value = "1"; });
                attempt(() => { ui.show.progress("x").value = undefined; });
                return JSON.stringify({ messages, kept: app.settings.language === language, grouped: page.grouped.id });
            `;
            const outcome = JSON.parse((await ctx.call("script.execute", [code, page.id])).text);
            opened.push(outcome.grouped);
            ctx.expect(outcome.messages).toEqual([
                "content takes a string, got a number.",
                "content takes a string, got a number.",
                "language takes a string, got undefined.",
                "language takes a string, got a number.",
                "label takes a string, got a number.",
                "data takes an array, got a string.",
                "text takes a string, got a number.",
                "value takes a number, got a string.",
                "no error",
            ]);
            ctx.expect(outcome.kept).toBe(true);
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("value types: text methods refuse other types", async (ctx) => {
        const opened = [];
        try {
            const page = await addTextPage(ctx, "us2666-methods.txt", "keep");
            opened.push(page.id);
            const member = (name) => pagePath(page.id, `editor.${name}`);
            const count = await pageCount(ctx);

            for (const name of ["insertText", "replaceSelection", "setHighlightText"]) {
                await calls(ctx, member(name), [5], "text takes a string, got a number.");
            }
            await calls(ctx, "pages.addEditorPage", ["monaco", "plaintext", "us2666", {}],
                "content takes a string, got an object.");
            await calls(ctx, "pages.addEditorPage", ["monaco", "plaintext", 5, ""],
                "title takes a string, got a number.");
            ctx.expect(await pageCount(ctx)).toBe(count);
        } finally {
            await closePages(ctx, opened);
        }
    }),
];
