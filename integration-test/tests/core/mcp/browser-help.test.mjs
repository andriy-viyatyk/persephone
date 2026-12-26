// The help of a browser page read before one is open: editors["browser-view"] explains and does nothing else.
import { test } from "../../../lib/context.mjs";
import { reply } from "../../helpers/mcp-reply.mjs";

const NODE = 'editors["browser-view"]';
const HELP_ONLY = "Help only";
const OPEN_WITH = "pages.showBrowserPage";

/** The text of an answered call. */
async function answer(ctx, path, args) {
    const said = await reply(ctx, path, args);
    ctx.expect({ path, error: said.isError ? said.text : "" }).toEqual({ path, error: "" });
    return said.text;
}

const scriptText = async (ctx, code) => (await ctx.app.script.execute(
    `try { return String(await ${code}); } catch (error) { return "refused: " + error.message; }`)).text;

const pageCount = async (ctx) => (await ctx.app.pages.all).length;

export default [
    test("browser help: read before a page is open", async (ctx) => {
        const count = await pageCount(ctx);
        const help = await answer(ctx, `${NODE}.$help`);
        for (const part of [HELP_ONLY, OPEN_WITH, "navigateAndWait(", "snapshot(", "Go to a page:"]) {
            ctx.expect(help).toContain(part);
        }
        ctx.expect(await answer(ctx, `${NODE}.$describe`)).toContain("\"restricted\"");

        const navigate = await answer(ctx, `${NODE}.navigateAndWait.$help`);
        ctx.expect(navigate).toContain('pages["<id>"].editor.navigateAndWait()');
        ctx.expect(navigate).toContain(HELP_ONLY);
        ctx.expect(navigate).not.toContain("Refused now");
        ctx.expect(navigate).not.toContain('editors["browser-view"].navigateAndWait');

        ctx.expect(await answer(ctx, `${NODE}.goto.$help`)).toContain("navigateAndWait"); // a hidden row
        ctx.expect(await answer(ctx, `${NODE}.clock.$help`)).toContain("fastForward(");
        ctx.expect(await answer(ctx, `${NODE}.clock.install.$help`)).toContain('pages["<id>"].editor.clock.install()');
        ctx.expect(await answer(ctx, `${NODE}.storage.set.$help`)).toContain("set(key");
        ctx.expect(await answer(ctx, `${NODE}.clipboard.arm.$help`)).toContain('pages["<id>"].editor.clipboard.arm()');
        ctx.expect((await reply(ctx, `${NODE}.snapshop.$help`)).isError).toBe(true);

        ctx.expect(await pageCount(ctx)).toBe(count);
    }),

    test("browser help: nothing but help is answered", async (ctx) => {
        const count = await pageCount(ctx);
        for (const [path, args] of [
            [`${NODE}.click`, ["body"]], [`${NODE}.url`], [`${NODE}.tabs[0]`], [`${NODE}.clock.install`, []],
        ]) {
            const said = await reply(ctx, path, args);
            ctx.expect({ path, refused: said.isError && said.text.includes(HELP_ONLY) && said.text.includes(OPEN_WITH) })
                .toEqual({ path, refused: true });
        }
        ctx.expect((await reply(ctx, 'editors["nope"]')).isError).toBe(true);

        const found = await answer(ctx, "helpSearch", ["browser members"]);
        // The node is found; nothing below it is searched, so no hit names a path that cannot be called.
        const paths = JSON.parse(found.split("\n---")[0]).map((hit) => hit.path);
        ctx.expect(paths).toContain(NODE);
        ctx.expect(paths.filter((path) => path.startsWith(`${NODE}.`))).toEqual([]);

        ctx.expect(await answer(ctx, 'editors["grid-json"]')).toContain("Grid (JSON)");
        ctx.expect(await answer(ctx, 'editors["grid-json"].$help')).toContain("pages[i].editor.$help");

        // A script sees the registry as before; the node is not a property of it.
        ctx.expect(await scriptText(ctx, `app.editors.getById("grid-json").name`)).toBe("Grid (JSON)");
        ctx.expect(await scriptText(ctx, `app.editors["browser-view"]`)).toBe("undefined");
        ctx.expect(await scriptText(ctx, `app.call('editors["browser-view"].$help')`)).toContain(HELP_ONLY);

        ctx.expect(await pageCount(ctx)).toBe(count);
    }),

    test("browser help: registry members in brackets answer as before", async (ctx) => {
        ctx.expect(await answer(ctx, 'editors["languages"][0]')).toContain("plaintext");
        ctx.expect(await answer(ctx, 'editors["getAll"]')).toContain('editors.getAll()');
        ctx.expect(await answer(ctx, 'editors["getAll"]')).toContain('"signature": "getAll()"');
        ctx.expect(await answer(ctx, 'editors["getAll"].$help')).toContain("All registered editors.");
        // The one difference: arguments were an error, and are now a warning beside the same read.
        ctx.expect(await answer(ctx, 'editors["getAll"]', [])).toContain("Nothing was called");
        ctx.expect(await answer(ctx, "editors.getById", ["grid-json"])).toContain("Grid (JSON)");
    }),
];
