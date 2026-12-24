import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const BOARD = "flush/delay-board";
const DOC = "boards/flush/doc.us2554";
const SEED = "seed text\n";
const EDIT = "typed in the board";
const DIALOG = { dialog: true };
const LAUNCH = { requires: ["launch"] };

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

const pagePath = (id, member) => `pages[${JSON.stringify(id)}]${member ? `.${member}` : ""}`;

function dialogButtons(ctx) {
    return ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
        (buttons) => Array.isArray(buttons) && buttons.includes("Save"),
        { timeout: 10000, dialog: true },
    );
}

const answer = (ctx, button) => ctx.call("dialogs[0].click", [button], DIALOG);

const waitForFile = (ctx, filePath, expected) => ctx.waitFor(
    () => ctx.callText("fs.read", [filePath]),
    (content) => content === expected,
    { timeout: 10000 },
);

const waitForClosed = (ctx, id) => ctx.waitFor(
    (active) => active.app.pages.all,
    (pages) => !pages.some((page) => page.id === id),
    { timeout: 10000 },
);

// The question can be open before the click call returns.
const clickTabClose = (ctx, id) => ctx.call("window.screen.click",
    [`[data-name="page-tab"][data-page-id=${JSON.stringify(id)}] [data-name="tab-close"]`], DIALOG);

async function withDocument(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    const filePath = ctx.fixture(DOC);
    await ctx.app.fs.write(filePath, SEED);
    await rm(path.join(root, "ui.log"), { force: true });
    let id;
    try {
        await trustFixtureBoard(ctx, root);
        id = (await ctx.app.pages.openFile(filePath)).id;
        await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
        const editor = ctx.handle(ctx.app.pages[id].editor);
        const boxText = () => editor.evaluate("() => document.getElementById('text').value");
        await ctx.waitFor(boxText, (value) => value === SEED, { timeout: 10000 });
        const type = async (text = EDIT) => {
            await editor.type("#text", text);
            await ctx.waitFor(boxText, (value) => value === text);
        };
        const setMode = (mode) => editor.evaluate(`() => { window.mode = ${JSON.stringify(mode)}; }`);
        await run({ id, root, filePath, editor, boxText, type, setMode });
    } finally {
        // The page is closed before the board loses its trust; an unsaved one asks first.
        await bestEffort(async () => {
            if (!id || !(await ctx.app.pages.all).some((page) => page.id === id)) return;
            const unsaved = await ctx.app.pages[id].modified;
            await ctx.call("pages.closePage", [id], DIALOG);
            if (!unsaved) return;
            await dialogButtons(ctx);
            await answer(ctx, "Don't Save");
            await waitForClosed(ctx, id);
        });
        await bestEffort(() => untrustBoard(ctx, root));
    }
}

export default [
    test("flush: Ctrl+S writes the waiting edit", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, editor, type }) => {
            await type();
            await editor.pressKey("Control+s");
            await waitForFile(ctx, filePath, EDIT);
            await ctx.waitFor(pagePath(id, "modified"), (modified) => modified === false);
            ctx.expect(await ctx.app.pages[id].modified).toBe(false);
        });
    }),

    test("flush: closing after the first edit asks to save", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, type }) => {
            await type();
            await clickTabClose(ctx, id);
            await dialogButtons(ctx);
            await answer(ctx, "Save");
            await waitForClosed(ctx, id);
            ctx.expect(await ctx.callText("fs.read", [filePath])).toBe(EDIT);
        });
    }),

    test("flush: switching to Text shows the edit", async (ctx) => {
        await withDocument(ctx, async ({ id, type }) => {
            await type();
            await ctx.app.pages[id].editorSwitches.switchTo("monaco");
            ctx.expect(await ctx.callText(pagePath(id, "content"))).toBe(EDIT);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        });
    }),

    test("flush: a change on disk does not replace a waiting edit", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, boxText, type }) => {
            await type();
            await ctx.app.fs.write(filePath, "written by another program");
            await ctx.waitFor(pagePath(id, "modified"), (modified) => modified === true, { timeout: 10000 });
            ctx.expect(await ctx.callText(pagePath(id, "content"))).toBe(EDIT);
            ctx.expect(await boxText()).toBe(EDIT);
        });
    }),

    test("flush: Reload asks before the frame goes", async (ctx) => {
        await withDocument(ctx, async ({ id, boxText, type }) => {
            await type();
            const reload = ctx.call(pagePath(id, "editor.reload"), [], DIALOG).catch((error) => error);
            await dialogButtons(ctx);
            await answer(ctx, "Don't Save");
            await reload;
            await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
            await ctx.waitFor(boxText, (value) => value === EDIT, { timeout: 10000 });
        });
    }),

    test("flush: a board that never answers costs one wait", async (ctx) => {
        await withDocument(ctx, async ({ id, root, filePath, boxText, setMode }) => {
            await ctx.set(pagePath(id, "content"), "x");
            await ctx.waitFor(boxText, (value) => value === "x");
            await setMode("hang");
            const started = Date.now();
            await clickTabClose(ctx, id);
            await dialogButtons(ctx);
            await answer(ctx, "Save");
            await waitForClosed(ctx, id);
            const elapsed = Date.now() - started;
            ctx.expect(await ctx.callText("fs.read", [filePath])).toBe("x");
            ctx.expect(elapsed < 5000).toBe(true);
            await ctx.waitFor(
                () => readFile(path.join(root, "ui.log"), "utf8").catch(() => ""),
                (log) => log.includes("did not hand over"),
                { timeout: 5000 },
            );
        });
    }),

    test("flush: unchanged text does not modify", async (ctx) => {
        await withDocument(ctx, async ({ id, editor, setMode }) => {
            await setMode("same");
            await editor.click("#text");
            await editor.pressKey("Control+s");
            ctx.expect(await ctx.app.pages[id].modified).toBe(false);
            await clickTabClose(ctx, id);
            await waitForClosed(ctx, id);
        });
    }),

    test("flush: a late answer is not lost", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, editor, type, setMode }) => {
            await setMode("late");
            await type();
            await editor.pressKey("Control+s");
            await ctx.waitFor(pagePath(id, "modified"), (modified) => modified === true, { timeout: 10000 });
            ctx.expect(await ctx.callText(pagePath(id, "content"))).toBe(EDIT);
            await setMode("ok");
            await editor.pressKey("Control+s");
            await waitForFile(ctx, filePath, EDIT);
        });
    }),

    test("flush: a close right after Ctrl+S waits for the text already taken", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, editor, type, setMode }) => {
            await setMode("slow");
            await type();
            await editor.pressKey("Control+s");
            await clickTabClose(ctx, id);
            const state = await ctx.waitFor(async (active) => ({
                buttons: await active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
                open: (await active.call("pages.all", undefined, DIALOG)).some((page) => page.id === id),
            }), (now) => !now.open || Boolean(now.buttons?.includes("Save")), { timeout: 10000, dialog: true });
            if (state.open) {
                await answer(ctx, "Save");
                await waitForClosed(ctx, id);
            }
            ctx.expect(await ctx.callText("fs.read", [filePath])).toBe(EDIT);
        });
    }),

    test("flush: a board without a callback behaves as before", async (ctx) => {
        await withDocument(ctx, async ({ id, filePath, editor, type }) => {
            await editor.evaluate("() => { window.unflush?.(); }");
            await type();
            await editor.pressKey("Control+s");
            await clickTabClose(ctx, id);
            await waitForClosed(ctx, id);
            ctx.expect(await ctx.callText("fs.read", [filePath])).toBe(SEED);
        });
    }),

    test("flush: a window reload keeps the edit", async (ctx) => {
        await withDocument(ctx, async ({ id, type }) => {
            await type();
            await ctx.app.window.screen.evaluate("() => { window.__beforeReload = true; }");
            await inMain(ctx, "openWindows.send(\"eReloadForLanguage\", undefined)");
            await ctx.waitFor(
                () => ctx.app.window.screen.evaluate("() => window.__beforeReload !== true"),
                Boolean, { retryErrors: true, timeout: 60000 },
            );
            await ctx.waitFor(() => ctx.callText(pagePath(id, "content")), (value) => value === EDIT,
                { retryErrors: true, timeout: 30000 });
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        });
    }, LAUNCH),
];
