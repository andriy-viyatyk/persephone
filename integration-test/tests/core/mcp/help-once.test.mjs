// What an agent gets for `$help` and `helpSearch`: a member list once per session, and the member it asks for first.
// These calls send no `hints` value of the test client's own ("always" for a `$help`), as an agent does.
import { test } from "../../../lib/context.mjs";
import { reply } from "../../helpers/mcp-reply.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";

async function help(ctx, path, hints = "auto") {
    const result = await ctx._getClient().rawCall(path, undefined, { maxLength: 100000, hints });
    ctx.expect(Boolean(result.isError)).toBe(false);
    return result.content.map((block) => block.text ?? "").join("\n");
}

async function search(ctx, query) {
    const said = await reply(ctx, "helpSearch", [query]);
    ctx.expect(said.isError ? said.text : "").toBe("");
    return JSON.parse(said.text.split("\n---")[0]);
}

export default [
    test("help once: the second $help gives the names, hints always repeats the list", async (ctx) => {
        const first = await help(ctx, "settings.$help", "always");
        ctx.expect(first).toContain("members:");
        await help(ctx, "settings.$help"); // sent now, whatever the session read before
        const second = await help(ctx, "settings.$help");
        ctx.expect(second.length < first.length).toBe(true);
        ctx.expect(second).toContain("sent earlier in this session");
        ctx.expect(second).toContain("hints: \"always\"");
        ctx.expect(second).toContain("get");
        ctx.expect(await help(ctx, "settings.$help", "always")).toBe(first);
    }),

    test("help once: the search gives the member that is named first", async (ctx) => {
        ctx.expect((await search(ctx, "open a file"))[0].path).toBe("pages.openFile()");
    }),

    test("help once: a member that a page and the app window share is one hit", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "observe-waits.html"), { incognito: true });
        try {
            const hits = await search(ctx, "click a button in a web page");
            ctx.expect(hits[0].path.endsWith(".editor.click()")).toBe(true);
            ctx.expect(hits[0].alsoAt).toContain("window.screen.click()");
            ctx.expect(hits.map((hit) => hit.path)).not.toContain("window.screen.click()");
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
];
