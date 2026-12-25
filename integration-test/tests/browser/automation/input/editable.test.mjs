import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

async function withPage(ctx, run) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "editable.html"));
    try {
        await page.editor.waitFor({ selector: "#locked" });
        await run(page.editor);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

async function outcome(operation) {
    try { await operation(); return "ok"; }
    catch (error) { return error.message.includes("Element is read-only") ? "read-only" : error.message; }
}

const value = (editor, selector) => editor.evaluate(`document.querySelector('${selector}').value`);

export default [
    test("type and clear on a read-only field wait and then say read-only", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const options = { timeout: 500 };
            ctx.expect([
                await outcome(() => editor.type("#locked", "new", options)),
                await outcome(() => editor.clear("#locked", options)),
                await outcome(() => editor.type("#locked-area", "new", options)),
                await outcome(() => editor.type("#locked-date", "2001-02-03", options)),
            ]).toEqual(["read-only", "read-only", "read-only", "read-only"]);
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
            ctx.expect(await outcome(() => editor.type("#locked", "new", { force: true }))).toBe("read-only");
            ctx.expect(Date.now() - started).toBeLessThan(3000);
            ctx.expect(await value(editor, "#locked")).toBe("old");
        });
    }),

    test("a ref of a node that is gone fails at once and says to re-take the snapshot", async (ctx) => {
        await withPage(ctx, async (editor) => {
            const started = Date.now();
            let message = "ok";
            try { await editor.click({ ref: "e999999999" }); }
            catch (error) { message = error.message; }
            ctx.expect(message).toContain("Re-take the snapshot");
            ctx.expect(Date.now() - started).toBeLessThan(3000);
        });
    }),

    test("a field of a disabled fieldset is waited for like a disabled one", async (ctx) => {
        await withPage(ctx, async (editor) => {
            ctx.expect(await outcome(() => editor.type("#in-fieldset", "new", { timeout: 500 })))
                .toContain("Element is disabled");
            ctx.expect(await value(editor, "#in-fieldset")).toBe("old");
        });
    }),

    test("window.screen.type says read-only in the app window", async (ctx) => {
        const screen = ctx.app.window.screen;
        await screen.evaluate("(() => { const i = document.createElement('input'); i.id = 'us2631-locked'; i.value = 'old'; i.readOnly = true; i.style.cssText = 'position:fixed;left:40px;top:40px;z-index:99999'; document.body.append(i); })()");
        try {
            ctx.expect(await outcome(() => screen.type("#us2631-locked", "new", { timeout: 500 }))).toBe("read-only");
            ctx.expect(await screen.evaluate("document.querySelector('#us2631-locked').value")).toBe("old");
        } finally {
            await screen.evaluate("document.querySelector('#us2631-locked')?.remove()");
        }
    }),
];
