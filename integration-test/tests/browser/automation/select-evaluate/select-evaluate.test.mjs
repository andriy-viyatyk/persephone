import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

async function withPage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "select-evaluate.html"));
    try {
        const editor = ctx.app.pages[page.id].editor;
        await editor.waitFor({ selector: "#many" });
        await run(editor);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

/** The message that a call fails with, or what it returned instead. */
const failure = (promise) => promise.then((value) => `resolved: ${JSON.stringify(value)}`, (error) => String(error.message ?? error));

export default [
    test("select takes an option's label after its value", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.select("#color", "Blue color");
            ctx.expect(await editor.getValue("#color")).toBe("b");
            await editor.select("#color", "Green light");
            ctx.expect(await editor.getValue("#color")).toBe("g");
            // The value of one option wins over the label of another.
            await editor.select("#color", "Red");
            ctx.expect(await editor.getValue("#color")).toBe("Red");
            await editor.select("#color", "");
            ctx.expect(await editor.getValue("#color")).toBe("");
            await editor.select("#sizes", ["Small", "l"]);
            ctx.expect(await editor.evaluate("() => [...document.querySelector('#sizes').selectedOptions].map((option) => option.value)")).toEqual(["s", "l"]);
            await editor.fillForm([{ name: "Colour", locator: "#color", action: "select", value: "Blue color" }]);
            ctx.expect(await editor.getValue("#color")).toBe("b");
        });
    }),

    test("a missing option lists the options, none for a secret", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const listed = await failure(editor.select("#many", "Purple"));
            ctx.expect(listed).toContain('No option with value or label "Purple".');
            ctx.expect(listed).toContain('"Option 1" (value "o1")');
            ctx.expect(listed).toContain("and 4 more");
            ctx.expect(listed.includes("o11")).toBe(false);
            const secret = await failure(editor.select("#password-hint", "zzz"));
            ctx.expect(secret).toContain("zzz");
            ctx.expect(secret.includes("alpha")).toBe(false);
        });
    }),

    test("evaluate runs a string with top-level await", async (ctx) => {
        await withPage(ctx, async (editor) => {
            ctx.expect(await editor.evaluate("await fetch(location.href).then((response) => response.status)")).toBe(200);
            // The last value is a promise: it is awaited too.
            ctx.expect(await editor.evaluate("const response = await fetch(location.href); response.text()")).toContain("<select");
            ctx.expect(await editor.evaluate("(await fetch(location.href)).status")).toBe(200);
            ctx.expect(await editor.evaluate("({ a: await 1 })")).toEqual({ a: 1 });
            ctx.expect(await editor.evaluate("await 1; (a, b) => a + b", { args: [2, 3] })).toBe(5);
            for (let run = 0; run < 2; run += 1) {
                ctx.expect(await editor.evaluate("const twice = await 1; twice")).toBe(1);
            }
            await ctx.expect.rejects(() => editor.evaluate("await 1;\nthrow new Error('boom')"), { message: "boom" });
            await ctx.expect.rejects(() => editor.evaluate("return await 1"), { message: "not a function body" });
        });
    }),

    test("a SyntaxError that the code throws runs the code once", async (ctx) => {
        await withPage(ctx, async (editor) => {
            // The word `await` is in both strings, and both compile.
            await ctx.expect.rejects(() => editor.evaluate('window.n = (window.n || 0) + 1; JSON.parse("{") // await'), { message: "SyntaxError" });
            ctx.expect(await editor.evaluate("window.n")).toBe(1);
            await ctx.expect.rejects(() => editor.evaluate('window.m = (window.m || 0) + 1; eval("await 1")'), { message: "SyntaxError" });
            ctx.expect(await editor.evaluate("window.m")).toBe(1);
        });
    }),
];
