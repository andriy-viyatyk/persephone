import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "flush/two-view-board";
const SIDE = "board-secondary:side";
const SEED_LINES = ["one", "two", "three", "four", "five"];
const DIALOG = { dialog: true };

/** The seed text with some lines replaced; the keys are line numbers from 1. */
const text = (changes = {}, eol = "\n") =>
    SEED_LINES.map((line, index) => changes[index + 1] ?? line).join(eol) + eol;

const pagePath = (id, member) => `pages[${JSON.stringify(id)}]${member ? `.${member}` : ""}`;

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

/** A document open in the fixture board, with its main view and its sidebar view loaded. */
async function withViews(ctx, name, seed, run) {
    const root = fixtureBoard(ctx, BOARD);
    const filePath = ctx.fixture(`boards/flush/us2595-${name}.us2595`);
    const logPath = path.join(root, "ui.log");
    await ctx.app.fs.write(filePath, seed);
    await rm(logPath, { force: true });
    let id;
    try {
        await trustFixtureBoard(ctx, root);
        id = (await ctx.app.pages.openFile(filePath)).id;
        await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
        const editor = ctx.handle(ctx.app.pages[id].editor);
        const main = (await editor.tabs)[0].id;
        const view = (tab) => {
            const evaluate = async (expression) => { await editor.switchTab(tab); return editor.evaluate(expression); };
            const value = () => evaluate("() => document.getElementById('text').value");
            return {
                evaluate,
                value,
                write: (next) => evaluate(`() => { window.write(${JSON.stringify(next)}); }`),
                pend: (next) => evaluate(`() => { window.pend(${JSON.stringify(next)}); }`),
                unlisten: () => evaluate("() => { window.unlisten(); }"),
                waitFor: (expected) => ctx.waitFor(value, (now) => now === expected, { timeout: 8000 }),
            };
        };
        const inMain = view(main);
        const inSide = view(SIDE);
        const shown = seed.replace(/\r\n/g, "\n");
        await inSide.waitFor(shown);
        await inMain.waitFor(shown);
        const content = () => ctx.callText(pagePath(id, "content"));
        const waitForContent = (expected) => ctx.waitFor(content, (now) => now === expected, { timeout: 8000 });
        const readLog = () => readFile(logPath, "utf8").catch(() => "");
        const waitForLog = (part) => ctx.waitFor(readLog, (log) => log.includes(part), { timeout: 10000 });
        await run({ id, filePath, editor, main, inMain, inSide, content, waitForContent, waitForLog });
    } finally {
        // The page is closed before the board loses its trust; an unsaved one asks first.
        await bestEffort(async () => {
            if (!id || !(await ctx.app.pages.all).some((page) => page.id === id)) return;
            const unsaved = await ctx.app.pages[id].modified;
            await ctx.call("pages.closePage", [id], DIALOG);
            if (!unsaved) return;
            await ctx.waitFor(
                (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
                (buttons) => Array.isArray(buttons) && buttons.includes("Don't Save"),
                { timeout: 10000, dialog: true },
            );
            await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
        });
        await bestEffort(() => untrustBoard(ctx, root));
    }
}

export default [
    test("frames: a write of the sidebar reaches the main view", async (ctx) => {
        await withViews(ctx, "reach", text(), async ({ inMain, inSide, waitForContent }) => {
            const next = text({ 3: "side" });
            await inSide.write(next);
            await waitForContent(next);
            await inMain.waitFor(next);
            ctx.expect(await inMain.evaluate("async () => await window.persephone.host.getContent()")).toBe(next);
            ctx.expect(await inSide.value()).toBe(next);
        });
    }),

    test("frames: the waiting text of the other view is kept", async (ctx) => {
        await withViews(ctx, "waiting", text(), async ({ inMain, inSide, waitForContent }) => {
            await inMain.pend(text({ 1: "main" }));
            await inSide.write(text({ 3: "side" }));
            const both = text({ 1: "main", 3: "side" });
            await waitForContent(both);
            await inMain.waitFor(both);
            await inSide.waitFor(both);
        });
    }),

    test("frames: a write on an older text keeps both changes", async (ctx) => {
        await withViews(ctx, "older", text(), async ({ inMain, inSide, waitForContent }) => {
            await inMain.unlisten();
            await inSide.write(text({ 2: "side" }));
            await waitForContent(text({ 2: "side" }));
            await inMain.write(text({ 4: "main" }));
            await waitForContent(text({ 2: "side", 4: "main" }));
        });
    }),

    test("frames: the later write wins on the same line and the log says so", async (ctx) => {
        await withViews(ctx, "same-line", text(), async ({ inMain, inSide, waitForContent, waitForLog }) => {
            await inMain.unlisten();
            await inSide.write(text({ 2: "side" }));
            await waitForContent(text({ 2: "side" }));
            await inMain.write(text({ 2: "main" }));
            await waitForContent(text({ 2: "main" }));
            await waitForLog("same lines");
        });
    }),

    test("frames: a waiting edit of the same line is dropped with a log line", async (ctx) => {
        await withViews(ctx, "dropped", text(), async ({ inMain, inSide, content, waitForLog }) => {
            await inMain.pend(text({ 2: "main" }));
            const next = text({ 2: "side" });
            await inSide.write(next);
            await inMain.waitFor(next);
            await waitForLog("waiting edit was dropped");
            ctx.expect(await content()).toBe(next);
        });
    }),

    test("frames: a sidebar view's waiting edit is saved by Ctrl+S", async (ctx) => {
        await withViews(ctx, "side-flush", text(), async ({ id, filePath, editor, main, inSide }) => {
            const next = text({ 5: "side" });
            await inSide.pend(next);
            await editor.switchTab(main);
            await editor.click("#text");
            await editor.pressKey("Control+s");
            await ctx.waitFor(() => ctx.callText("fs.read", [filePath]), (now) => now === next, { timeout: 8000 });
            await ctx.waitFor(pagePath(id, "modified"), (modified) => modified === false);
        });
    }),

    test("frames: a write built before a reload keeps the change on disk", async (ctx) => {
        await withViews(ctx, "reload", text({}, "\r\n"), async ({ filePath, inMain, waitForContent }) => {
            await inMain.unlisten();
            const onDisk = text({ 4: "disk" }, "\r\n");
            await ctx.app.fs.write(filePath, onDisk);
            await waitForContent(onDisk);
            await inMain.write(text({ 1: "main" }));
            await waitForContent(text({ 1: "main", 4: "disk" }, "\r\n"));
        });
    }),

    test("frames: two views that rewrite each other stop", async (ctx) => {
        await withViews(ctx, "loop", text(), async ({ inMain, inSide, waitForLog }) => {
            await inMain.evaluate("() => { window.format = 'main'; }");
            await inSide.evaluate("() => { window.format = 'side'; }");
            await inMain.write("a #x\n");
            await waitForLog("keep rewriting");
            const writes = async () => [
                await inMain.evaluate("() => window.writes"),
                await inSide.evaluate("() => window.writes"),
            ];
            let last = await writes();
            let since = Date.now();
            // Both counts stay the same for a second.
            await ctx.waitFor(async () => {
                const now = await writes();
                if (now.join() !== last.join()) { last = now; since = Date.now(); }
                return Date.now() - since >= 1000;
            }, Boolean, { timeout: 8000 });
            ctx.expect(last[0] < 10).toBe(true);
            ctx.expect(last[1] < 10).toBe(true);
        });
    }),
];
