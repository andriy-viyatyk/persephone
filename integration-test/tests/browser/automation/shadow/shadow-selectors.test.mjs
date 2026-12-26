// Selectors and actions in shadow roots (US-2662): every engine, one order, closed roots, ref-like selectors.
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

async function withPage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "shadow.html"));
    try {
        const editor = ctx.app.pages[page.id].editor;
        await editor.waitFor({ selector: "#card" });
        await run(editor, page);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

const inCard = (body) => `() => { const root = document.querySelector('#card').shadowRoot; ${body} }`;
const value = (editor, id) => editor.evaluate(inCard(`return root.getElementById('${id}').value;`));
const lastClick = (editor) => editor.evaluate("() => window.log.at(-1)");
/** The message that a call fails with, or what it returned instead. */
const failure = (promise) => promise.then((result) => `resolved: ${JSON.stringify(result)}`, (error) => String(error.message ?? error));

export default [
    test("shadow: every engine reaches open and nested roots", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const short = { timeout: 2000 };
            for (const [selector, id] of [
                ["role=button[name=\"Deep button\"]", "deep"], ["text=Shadow button", "inner"], ["#deep", "deep"],
                ["css=#inner", "inner"], ["testid=deep", "deep"], ["x-card >> css= #inner", "inner"],
            ]) {
                await editor.click(selector, short);
                ctx.expect(await lastClick(editor)).toBe(id);
            }
            await editor.type("label=Shadow name", "by label", short);
            await editor.type("label=Referenced label", "by reference", short);
            await editor.type("placeholder=Shadow search", "by placeholder", short);
            ctx.expect([await value(editor, "n"), await value(editor, "r"), await value(editor, "s")])
                .toEqual(["by label", "by reference", "by placeholder"]);
            await editor.check("label=Shadow agree", short);
            ctx.expect(await editor.evaluate(inCard("return root.getElementById('agree').checked;"))).toBe(true);
            ctx.expect(await editor.innerText("title=Shadow title")).toBe("Card title");
            ctx.expect(await editor.count("alt=Shadow logo")).toBe(1);
            ctx.expect(await editor.count("text=\"Price: 10\"")).toBe(1);
            ctx.expect(await editor.count("text=Slotted text")).toBe(1);
            await ctx.expect.rejects(() => editor.count("css="), { message: "css= requires a CSS selector" });
        });
    }),

    test("shadow: strictness and nth follow one order over light and shadow", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const texts = ["Light button", "Shadow button", "Deep button", "", "Same", "Same", "Off button"];
            ctx.expect(await editor.allInnerTexts("button")).toEqual(texts);
            const queried = await editor.query("button", { fields: ["text"] });
            ctx.expect(queried.matches.map((match) => match.text)).toEqual(texts);
            await ctx.expect.rejects(() => editor.click("text=Same", { timeout: 2000 }), { message: "Ambiguous" });
            await editor.click("button >> nth=1", { timeout: 2000 });
            ctx.expect(await lastClick(editor)).toBe("inner");
            await editor.click("text=Same", { nth: 1, timeout: 2000 });
            ctx.expect(await lastClick(editor)).toBe("light-same");
        });
    }),

    test("shadow: combinators, chains and ref scopes cross the boundary", async (ctx) => {
        await withPage(ctx, async (editor) => {
            ctx.expect(await editor.count("x-card button")).toBe(4);
            ctx.expect(await editor.count("x-card .box > button")).toBe(2);
            ctx.expect(await editor.count("x-card > .box x-deep > p + button")).toBe(1);
            ctx.expect(await editor.count("#card >> .box >> :scope > button")).toBe(2);
            ctx.expect(await editor.count("x-card:has-text(\"Card title\")")).toBe(1);
            ctx.expect(await editor.count("h1, x-deep button")).toBe(2);
            const [host] = (await editor.query("#card", { fields: ["ref"] })).matches;
            await editor.click(`ref=${host.ref} >> role=button[name="Deep button"]`, { timeout: 2000 });
            ctx.expect(await lastClick(editor)).toBe("deep");
        });
    }),

    test("shadow: a closed root stays closed", async (ctx) => {
        await withPage(ctx, async (editor) => {
            ctx.expect(await editor.count("role=button[name=\"Deep button\"]")).toBe(1);
            ctx.expect(await editor.count("x-closed button")).toBe(0);
            ctx.expect(await editor.count("role=button[name=\"Closed button\"]")).toBe(0);
            ctx.expect(await editor.count("text=Closed button")).toBe(0);
            ctx.expect(await editor.count("#closed >> button")).toBe(0);
            await ctx.expect.rejects(() => editor.waitFor({ text: "Closed button", timeout: 500 }), { message: "Timed out" });
        });
    }),

    test("shadow: actions work on a host and inside a root", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const short = { timeout: 2000 };
            await editor.click("#card", short);
            await editor.click("#slotbtn", short);
            ctx.expect(await lastClick(editor)).toBe("");
            await editor.type("#edit", "new", short);
            ctx.expect(await editor.evaluate(inCard("return root.getElementById('edit').textContent;"))).toBe("new");
            await editor.type("#n", "abc", { synthetic: true, slowly: true });
            await editor.type("#n", "abc", { synthetic: true, slowly: true });
            ctx.expect(await value(editor, "n")).toBe("abc");
            ctx.expect(await editor.isEnabled("role=button[name=\"Off button\"]")).toBe(false);
            ctx.expect(await editor.isEnabled("#inner")).toBe(true);
            // A button that is replaced between press and release: the error names both, not the host.
            await editor.evaluate(inCard(`
                const button = (id) => Object.assign(document.createElement('button'), { id, textContent: id });
                const first = button('swap-first');
                first.addEventListener('mousedown', () => first.replaceWith(button('swap-second')));
                root.querySelector('.box').prepend(first);`));
            await ctx.expect.rejects(() => editor.click("#swap-first", short), { message: "#swap-first" });
            // A light child of the host that lies over a button of its root covers it.
            await editor.evaluate(`() => {
                const box = document.querySelector('#card').shadowRoot.getElementById('inner').getBoundingClientRect();
                const cover = document.createElement('div');
                cover.id = 'cover';
                Object.assign(cover.style, { position: 'fixed', left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
                document.querySelector('#card').append(cover);
            }`);
            await ctx.expect.rejects(() => editor.click("#inner", { timeout: 500 }), { message: "covered by <div#cover>" });
        });
    }),

    test("shadow: waitFor text and textGone read open roots", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.waitFor({ text: "Card title", timeout: 2000 });
            await editor.waitFor({ text: "Deep text", timeout: 2000 });
            await editor.evaluate("() => { document.querySelector('#card').style.display = 'none'; }");
            await editor.waitFor({ textGone: "Card title", timeout: 2000 });
            await editor.waitFor({ textGone: "Deep text", timeout: 2000 });
        });
    }),

    test("shadow: waitFor takes an object locator and a ref", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.waitFor({ selector: { role: "button", name: "Deep button" }, state: "visible", timeout: 2000 });
            await editor.waitForSelector({ testId: "deep" }, { timeout: 2000 });
            const [button] = (await editor.query("#inner", { fields: ["ref"] })).matches;
            await editor.waitFor({ selector: { ref: button.ref }, state: "visible", timeout: 2000 });
            await ctx.expect.rejects(() => editor.waitFor({ selector: { ref: button.ref }, state: "hidden", timeout: 300 }),
                { message: `hidden ref "${button.ref}"` });
            await editor.evaluate(inCard("root.getElementById('inner').remove();"));
            await editor.waitFor({ selector: { ref: button.ref }, state: "detached", timeout: 2000 });
            await editor.waitFor({ selector: { ref: "e999999" }, state: "hidden", timeout: 2000 });
            await ctx.expect.rejects(() => editor.waitFor({ selector: { ref: "nothing" }, timeout: 2000 }), { message: "Invalid ref" });
            await ctx.expect.rejects(() => editor.waitFor({ selector: { ref: "f9-e1" }, timeout: 2000 }), { message: "f9-e1" });
        });
    }),

    test("shadow: a snapshot root and an element screenshot take a selector into a root", async (ctx) => {
        await withPage(ctx, async (editor, page) => {
            ctx.expect(await editor.snapshot({ root: "x-deep p" })).toContain("Deep text");
            const shot = await ctx.app.script.execute(
                `(await page.editor.screenshot({ target: "#deep", timeout: 2000 })).type`, page.id, "javascript");
            ctx.expect(shot.text).toContain("image");
        });
    }),

    test("shadow: a bare ref is answered at once", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const hint = "{ ref: \"e999999\" }";
            const started = Date.now();
            ctx.expect(await failure(editor.click("e999999"))).toContain(hint);
            ctx.expect(Date.now() - started < 2000).toBe(true);
            ctx.expect(await failure(editor.type("e999999", "x"))).toContain(hint);
            ctx.expect(await failure(editor.click("[ref=e999999]"))).toContain(hint);
            ctx.expect(await failure(editor.click("ref:e999999"))).toContain(hint);
            ctx.expect(await failure(editor.click("@e999999"))).toContain(hint);
            ctx.expect(await failure(editor.getText("e999999"))).toContain(hint);
            ctx.expect(await failure(editor.innerText("e999999"))).toContain(hint);
            ctx.expect(await failure(editor.waitFor({ selector: "e999999", timeout: 300 }))).toContain(hint);
            ctx.expect(await failure(editor.snapshot({ root: "e999999" }))).toContain(hint);
            ctx.expect(await editor.count("e999999")).toBe(0);
            ctx.expect(await editor.isVisible("e999999")).toBe(false);
            ctx.expect(await editor.exists("e999999")).toBe(false);
            ctx.expect(await editor.getText("#nothing")).toBe(null);
            await editor.click("e78", { timeout: 2000 });
            ctx.expect(await lastClick(editor)).toBe("custom");
            const [button] = (await editor.query("#inner", { fields: ["ref"] })).matches;
            await editor.click({ ref: button.ref }, { timeout: 2000 });
            ctx.expect(await lastClick(editor)).toBe("inner");
        });
    }),
];
