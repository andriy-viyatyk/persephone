import { test } from "../../../lib/context.mjs";
import { closePages } from "./helpers.mjs";

const withPage = async (ctx, body) => {
    const page = await ctx.app.pages.addEmptyPage();
    try {
        await ctx.app.pages.showPage(page.id);
        await body(page);
    } finally {
        await closePages(ctx, [page.id]);
    }
};

/** Main-process scripts are off by default in a production build. */
const withMainScripts = async (ctx, body) => {
    const enabled = await ctx.app.settings.get("main.scripting.enabled");
    try {
        if (!enabled) await ctx.app.settings.set("main.scripting.enabled", true);
        await body();
    } finally {
        if (!enabled) await ctx.app.settings.set("main.scripting.enabled", enabled);
    }
};

export default [
    test("script.execute returns the last expression for any layout", (ctx) => withPage(ctx, async (page) => {
        const rows = [
            ["const f = x => x;\nf(\n  42\n);", "42"],
            ["const a = 1;\na + 1 // note", "2"],
            ["const xs = [1, 2];\nxs\n  .map(x => x * 2)\n  .join()", "2,4"],
            ["function f(x) {\n  if (x) { x++; }\n  return x;\n}\nf(41)", "42"],
            ["const a = 1; a + 1", "2"],
            ["5;;", "5"],
            ["const a = true;\nif (a) 7", "7"],
            ["const a = 0;if(a)1;else(a+2)", "2"],
            ["(async () => {\n  await 0; return 7;\n})();", "7"],
            ["const a = 1;\n{ a }", '"a": 1'],
            ["const a = 1;\n{ a, b: 2 }", '"b": 2'],
            ["async function f() {}", "undefined"],
        ];
        for (const [code, expected] of rows) {
            const result = await ctx.app.script.execute(code, page.id, "javascript");
            ctx.expect(result.isError).toBe(false);
            ctx.expect(result.text).toContain(expected);
        }
        const loop = "page.data.us2484Sum = 0;\nfor (const x of [1, 2])\n  page.data.us2484Sum += x";
        ctx.expect((await ctx.app.script.execute(loop, page.id, "javascript")).text).toBe("undefined");
        ctx.expect(await ctx.app.pages[page.id].data.us2484Sum).toBe(3);
    })),

    test("a syntax error names its position", (ctx) => withPage(ctx, async (page) => {
        const rows = [
            ["const a = 1;\nconst b = 2;\nconst c = ;", "(3:11)"],
            ["a) + (b", "(1:2)"],
            ["let a;\nlet a;", "(2:5)"],
        ];
        for (const [code, position] of rows) {
            const failure = await ctx.app.script.execute(code, page.id, "javascript");
            ctx.expect(failure.isError).toBe(true);
            ctx.expect(failure.text).toContain("SyntaxError: ");
            ctx.expect(failure.text).toContain(position);
        }
        await withMainScripts(ctx, async () => {
            const main = await ctx.call("main.script.execute", ["const a = 1;\nconst c = ;"]);
            ctx.expect(main.isError).toBe(true);
            ctx.expect(main.result).toContain("(2:11)");
        });
    })),

    test("main.script.execute runs the last expression once", (ctx) => withMainScripts(ctx, async () => {
        const main = async (code) => (await ctx.call("main.script.execute", [code])).result;
        try {
            const code = "globalThis.__us2484 = 0;\nconst inc = () => ++globalThis.__us2484;\ninc()";
            ctx.expect(await main(code)).toBe(1);
            ctx.expect(await main("globalThis.__us2484")).toBe(1);
            ctx.expect(await main("const a = 1;\na + 1 // c")).toBe(2);
        } finally {
            await main("delete globalThis.__us2484").catch(() => {});
        }
    })),
];
