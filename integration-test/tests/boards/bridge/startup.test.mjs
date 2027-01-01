import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { bestEffort } from "../../helpers/cleanup.mjs";

const BOARD = "startup/startup-board";
const BAD_BOARD = "startup/bad-values-board";
const PLAIN_BOARD = "automation/input-board";
const OWN_PANELS_BOARD = "startup/own-panels-board";
const DIALOG = { dialog: true };

async function withBoard(ctx, board, run) {
    const root = fixtureBoard(ctx, board);
    await rm(path.join(root, "ui.log"), { force: true });
    let id;
    try {
        await trustFixtureBoard(ctx, root);
        const page = await openBoardPage(ctx, root);
        id = page.id;
        await run({ id, root, editor: page.editor });
    } finally {
        // An unsaved page asks before it closes.
        await bestEffort(async () => {
            if (!id || !(await ctx.app.pages.all).some((page) => page.id === id)) return;
            const unsaved = await ctx.app.pages[id].modified;
            if (!unsaved) return closeBoardPage(ctx, id);
            await ctx.call("pages.closePage", [id], DIALOG);
            await waitForSaveQuestion(ctx);
            await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
        });
        await bestEffort(() => untrustBoard(ctx, root));
    }
}

function waitForSaveQuestion(ctx) {
    return ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
        (buttons) => Array.isArray(buttons) && buttons.includes("Save"),
        { timeout: 10000, dialog: true },
    );
}

const waitForBarrier = (ctx, editor) => ctx.waitFor(
    () => editor.evaluate("() => window.barrier === true"), Boolean, { timeout: 15000 });

const chromeOf = (ctx, id) => ctx.app.window.screen.evaluate(`() => {
    const tab = document.querySelector('[data-name="page-tab"][data-page-id=${JSON.stringify(id)}]');
    return {
        status: [...document.querySelectorAll('[data-name="board-status-bar"]')]
            .some((bar) => bar.textContent.includes("startup status")),
        mute: !!tab?.querySelector('[data-name="tab-sound"]'),
        working: !!tab?.querySelector("[data-working]"),
    };
}`);

async function expectChrome(ctx, id) {
    try {
        await ctx.waitFor(() => chromeOf(ctx, id), (seen) => seen.status && seen.mute && seen.working, { timeout: 3000 });
    } catch { /* The comparison below names what is missing. */ }
    ctx.expect(await chromeOf(ctx, id)).toEqual({ status: true, mute: true, working: true });
}

export default [
    test("startup: status text, mute button and working state stay", (ctx) =>
        withBoard(ctx, BOARD, async ({ id, editor }) => {
            await waitForBarrier(ctx, editor);
            await expectChrome(ctx, id);
            await editor.evaluate("() => { window.barrier = false; }");
            await editor.reload();
            await waitForBarrier(ctx, editor);
            await expectChrome(ctx, id);
        })),

    test("startup: a board without a status has no footer until it sets one", (ctx) =>
        withBoard(ctx, PLAIN_BOARD, async ({ id, editor }) => {
            const footerHeight = () => ctx.app.window.screen.evaluate(`() => document
                .querySelector('[data-page-id=${JSON.stringify(id)}] [data-name="board-status-bar"]').offsetHeight`);
            ctx.expect(await footerHeight()).toBe(0);
            await editor.evaluate("() => window.persephone.setStatusText('ready')");
            await ctx.waitFor(footerHeight, (height) => height > 0);
            await editor.evaluate("() => window.persephone.setStatusText('')");
            await ctx.waitFor(() => ctx.app.window.screen.evaluate(`() => !document
                .querySelector('[data-page-id=${JSON.stringify(id)}] [data-name="board-status-bar"]').textContent.includes("ready")`), Boolean);
            ctx.expect(await footerHeight()).toBeGreaterThan(0);
        })),

    test("startup: the frame of a board has a name but no tooltip", (ctx) =>
        withBoard(ctx, PLAIN_BOARD, async ({ id }) => {
            ctx.expect(await ctx.app.window.screen.evaluate(`() => {
                const frame = document.querySelector('[data-page-id=${JSON.stringify(id)}] iframe');
                return { title: frame.title, name: frame.ariaLabel };
            }`)).toEqual({ title: "", name: "Board" });
        })),

    test("startup: a board with panels of its own has no frame around its page", async (ctx) => {
        const pageEdge = (id) => ctx.app.window.screen.evaluate(`() => parseFloat(getComputedStyle(document
            .querySelector('[data-page-id=${JSON.stringify(id)}] .ornament-page-area')).borderTopWidth)`);
        const toolbarEdge = (id) => ctx.app.window.screen.evaluate(`() => parseFloat(getComputedStyle(document
            .querySelector('[data-page-id=${JSON.stringify(id)}] [data-name="board-toolbar"]')).borderTopWidth)`);
        const padding = (editor) => editor.evaluate(
            "() => getComputedStyle(document.documentElement).getPropertyValue('--p-page-padding').trim()");
        await withBoard(ctx, OWN_PANELS_BOARD, async ({ id, editor }) => {
            ctx.expect(await padding(editor)).toBe("0px");
            ctx.expect(await pageEdge(id)).toBe(0);
            ctx.expect(await toolbarEdge(id)).toBeGreaterThan(0);

            const footerHeight = () => ctx.app.window.screen.evaluate(`() => document
                .querySelector('[data-page-id=${JSON.stringify(id)}] [data-name="board-status-bar"]').offsetHeight`);
            await editor.evaluate("() => window.persephone.setStatusText('ready')");
            await ctx.waitFor(footerHeight, (height) => height > 0);
            await editor.evaluate("() => window.persephone.setStatusText('')");
            await ctx.waitFor(footerHeight, (height) => height === 0);

            // Both views are served under one address of the board: each keeps its own value, whoever loaded last.
            for (const [tab, expected] of [["board-secondary:side", ""], ["main", "0px"]]) {
                await editor.switchTab(tab);
                await editor.evaluate("() => { window.before = true; location.reload(); }");
                await ctx.waitFor(() => editor.evaluate("() => !window.before && document.readyState === 'complete'").catch(() => false), Boolean);
                ctx.expect(await padding(editor)).toBe(expected);
            }
        });
        await withBoard(ctx, PLAIN_BOARD, async ({ id, editor }) => {
            ctx.expect(await padding(editor)).toBe("");
            ctx.expect(await pageEdge(id)).toBeGreaterThan(0);
            ctx.expect(await toolbarEdge(id)).toBe(0);
        });
    }),

    test("startup: the Save handler declared while loading works", (ctx) =>
        withBoard(ctx, BOARD, async ({ id, editor }) => {
            await waitForBarrier(ctx, editor);
            await editor.evaluate("() => window.persephone.page.setModified(true)");
            await ctx.waitFor(`pages[${JSON.stringify(id)}].modified`, (modified) => modified === true);
            await ctx.call("window.screen.click",
                [`[data-name="page-tab"][data-page-id=${JSON.stringify(id)}] [data-name="tab-close"]`], DIALOG);
            await waitForSaveQuestion(ctx);
            await ctx.call("dialogs[0].click", ["Save"], DIALOG);
            await ctx.waitFor((active) => active.app.pages.all, (pages) => !pages.some((page) => page.id === id), { timeout: 10000 });
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === id)).toBe(false);
        })),

    test("startup: a value that cannot be copied fails its own call only", (ctx) =>
        withBoard(ctx, BAD_BOARD, async ({ root, editor }) => {
            const names = ["bad", "execute", "filePath", "snapshot", "variable"];
            const results = () => editor.evaluate("() => window.results");
            try {
                await ctx.waitFor(results, (seen) => names.every((name) => seen[name]), { timeout: 10000 });
            } catch { /* The comparison below names what did not answer. */ }
            const seen = await results();
            ctx.expect(Object.keys(seen).sort()).toEqual(names);
            for (const name of ["bad", "execute", "variable"]) ctx.expect(seen[name].error).toMatch(/could not be cloned/);
            ctx.expect(seen.filePath.error).toBe(undefined);
            ctx.expect(seen.snapshot).toEqual({ ok: { a: 1 } });
            await ctx.waitFor(
                () => ctx.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-name="board-status-bar"]')]
                    .some((bar) => bar.textContent.includes("after bad values"))`),
                Boolean, { timeout: 10000 });
            const log = () => readFile(path.join(root, "ui.log"), "utf8").catch(() => "");
            await ctx.waitFor(log,
                (text) => text.includes('"state.set" was not sent') && text.includes("persephone.notify() was not sent"),
                { timeout: 10000 });
            ctx.expect(await log()).toContain('"state.set" was not sent');
        })),
];
