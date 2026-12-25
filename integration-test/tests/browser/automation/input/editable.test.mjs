import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

export const alone = "time";

async function withPage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "editable.html"));
    try {
        await page.editor.waitFor({ selector: "#locked" });
        await run(page.editor);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

const READ_ONLY = { message: "Element is read-only" };
const value = (editor, selector) => editor.evaluate(`document.querySelector('${selector}').value`);

export default [
    test("type and clear on a read-only field wait and then say read-only", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const options = { timeout: 500 };
            await ctx.expect.rejects(() => editor.type("#locked", "new", options), READ_ONLY);
            await ctx.expect.rejects(() => editor.clear("#locked", options), READ_ONLY);
            await ctx.expect.rejects(() => editor.type("#locked-area", "new", options), READ_ONLY);
            await ctx.expect.rejects(() => editor.type("#locked-date", "2001-02-03", options), READ_ONLY);
            ctx.expect([await value(editor, "#locked"), await value(editor, "#locked-area"), await value(editor, "#locked-date")])
                .toEqual(["old", "old", "2000-01-01"]);
        });
    }),

    test("type waits for a read-only field to be unlocked", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.click("#unlock-later");
            await editor.type("#later", "new");
            ctx.expect(await value(editor, "#later")).toBe("new");
        });
    }),

    test("type unlocks a field that drops readonly on focus", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await editor.type("#on-focus", "new");
            ctx.expect(await value(editor, "#on-focus")).toBe("new");
        });
    }),

    test("forced type into a read-only field says read-only at once", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const started = Date.now();
            await ctx.expect.rejects(() => editor.type("#locked", "new", { force: true }), READ_ONLY);
            ctx.expect(Date.now() - started).toBeLessThan(3000);
            ctx.expect(await value(editor, "#locked")).toBe("old");
        });
    }),

    test("a ref of a node that is gone fails at once and says to re-take the snapshot", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const started = Date.now();
            await ctx.expect.rejects(() => editor.click({ ref: "e999999999" }), { message: "Re-take the snapshot" });
            ctx.expect(Date.now() - started).toBeLessThan(3000);
        });
    }),

    test("a field of a disabled fieldset is waited for like a disabled one", async (ctx) => {
        await withPage(ctx, async (editor) => {
            await ctx.expect.rejects(() => editor.type("#in-fieldset", "new", { timeout: 500 }), { message: "Element is disabled" });
            ctx.expect(await value(editor, "#in-fieldset")).toBe("old");
        });
    }),

    test("window.screen.type says read-only in the app window", async (ctx) => {
        const screen = ctx.app.window.screen;
        await screen.evaluate("(() => { const i = document.createElement('input'); i.id = 'us2631-locked'; i.value = 'old'; i.readOnly = true; i.style.cssText = 'position:fixed;left:40px;top:40px;z-index:99999'; document.body.append(i); })()");
        try {
            await ctx.expect.rejects(() => screen.type("#us2631-locked", "new", { timeout: 500 }), READ_ONLY);
            ctx.expect(await screen.evaluate("document.querySelector('#us2631-locked').value")).toBe("old");
        } finally {
            await screen.evaluate("document.querySelector('#us2631-locked')?.remove()");
        }
    }),
];
