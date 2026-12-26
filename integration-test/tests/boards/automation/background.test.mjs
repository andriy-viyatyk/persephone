// Trusted input on a board page that is not visible (US-2657).
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { errorOf, inApp, openFocusedTextPage, SLOTS, windowWhileHeld } from "../../helpers/offstage.mjs";

const BOARD = "automation/input-board";

/** Open the board, then a text page over it with the focus in the editor: the board is in the background. */
async function withBackgroundBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    let text;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await page.editor.waitFor({ selector: "#save" });
        text = await openFocusedTextPage(ctx);
        await run(page, text);
    } finally {
        await text?.close();
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

const events = (editor) => editor.evaluate("() => window.ev");

export default [
    test("a background board answers a click and a role count quickly", (ctx) => withBackgroundBoard(ctx, async (page, text) => {
        let started = Date.now();
        await page.editor.click("#save");
        ctx.expect(Date.now() - started < 3000).toBe(true);
        started = Date.now();
        ctx.expect(await page.editor.count('role=button[name="Board secret button"]')).toBe(1);
        ctx.expect(Date.now() - started < 3000).toBe(true);
        ctx.expect((await events(page.editor)).includes("click:save")).toBe(true);
        ctx.expect(await ctx.app.pages.activePage.id).toBe(text.id);
    })),

    test("keys to a background board do not reach the text editor in which the user types", (ctx) => withBackgroundBoard(ctx, async (page, text) => {
        await page.editor.pressKey("q");
        ctx.expect((await events(page.editor)).includes("keydown:q")).toBe(true);
        ctx.expect(await text.hasFocus()).toBe(true);
        await page.editor.type("#input", "abc");
        ctx.expect(await page.editor.evaluate("() => document.querySelector('#input').value")).toBe("abc");
        ctx.expect(await text.hasFocus()).toBe(true);
        ctx.expect(await text.content()).toBe("");
    })),

    test("a screenshot of a board that is not visible is refused", (ctx) => withBackgroundBoard(ctx, async (page) => {
        for (const target of [undefined, "#save"]) {
            const error = await errorOf(() => page.editor.screenshot(target ? { target } : {}));
            ctx.expect(error?.code).toBe("page-not-visible");
            ctx.expect(/pages\.showPage/.test(error.message)).toBe(true);
        }
        await ctx.app.pages.showPage(page.id);
        // The test host cannot take an image from the call itself.
        ctx.expect(await inApp(ctx, `const editor = app.pages.all.find((item) => item.id === ${JSON.stringify(page.id)}).editor;
            const shot = await editor.screenshot({ target: "#save" });
            JSON.stringify(shot.data.length > 100);`)).toBe(true);
    })),

    test("a board that loads again while it is drawn behind does not take the focus", (ctx) => withBackgroundBoard(ctx, async (page, text) => {
        const focused = await inApp(ctx, `${SLOTS}
            const id = ${JSON.stringify(page.id)};
            const held = await hold(id);
            await editorOf(id).evaluate("setTimeout(() => location.reload(), 100)");
            await sleep(2000);
            const focused = slot(id).contains(document.activeElement);
            held.done.catch(() => {});
            await editorOf(id).evaluate("window.releaseTest = true");
            await held.done.catch(() => {});
            JSON.stringify(focused);`);
        ctx.expect(focused).toBe(false);
        ctx.expect(await text.hasFocus()).toBe(true);
    })),

    test("window.screen does not show a board that is drawn behind", (ctx) => withBackgroundBoard(ctx, async (page) => {
        ctx.expect(await inApp(ctx, windowWhileHeld(page.id))).toEqual({ behind: true, magenta: 0, secret: false });
    })),
];
