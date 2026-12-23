import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "bridge/bridge-board";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function captureError(operation) {
    try { await operation(); }
    catch (error) { return error; }
    return undefined;
}

const countOf = (messages, marker) => messages.filter((message) => message.args.includes(marker)).length;

async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await run(page.editor);
    } finally {
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

export default [
    test("a console error after a window snapshot is captured", (ctx) => withBoard(ctx, async (editor) => {
        const marker = "frame-session-after-snapshot";
        await editor.consoleMessages();
        await editor.evaluate(`() => { setTimeout(() => console.error('${marker}'), 4000); }`);
        await ctx.callText("window.screen.snapshot", [], { dialog: true });
        // No evaluate from here on: the read must not be what brings a session back.
        await sleep(5000);
        ctx.expect(countOf(await editor.consoleMessages(), marker)).toBe(1);
    }), { requires: ["launch"] }),

    test("a stale ref keeps the board's console history", (ctx) => withBoard(ctx, async (editor) => {
        const marker = "frame-session-history";
        await editor.consoleMessages();
        await editor.evaluate(`() => console.log('${marker}')`);
        await ctx.waitFor(async () => countOf(await editor.consoleMessages(), marker), (count) => count === 1, { timeout: 5000 });
        await sleep(50);
        const since = Date.now();
        const error = await captureError(() => editor.click({ ref: "e999999999" }));
        ctx.expect(error?.message).toMatch(/Element is detached/);
        ctx.expect(countOf(await editor.consoleMessages({ since }), marker)).toBe(0);
        ctx.expect(countOf(await editor.consoleMessages(), marker)).toBe(1);
    }), { requires: ["launch"] }),

    test("an evaluate across an in-place reload is answered", (ctx) => withBoard(ctx, async (editor) => {
        // An expression, not a function: the pending command is then one Runtime.evaluate, with no object of the old document.
        const answer = await editor.evaluate(`(() => {
            if (sessionStorage.getItem("frame-session-reload")) {
                sessionStorage.removeItem("frame-session-reload");
                return "second";
            }
            sessionStorage.setItem("frame-session-reload", "1");
            location.reload();
            return new Promise(() => {});
        })()`);
        ctx.expect(answer).toBe("second");
    }), { requires: ["launch"] }),

    test("console history survives a board reload", (ctx) => withBoard(ctx, async (editor) => {
        await editor.consoleMessages();
        await editor.evaluate("() => console.log('frame-session-before')");
        await ctx.waitFor(async () => countOf(await editor.consoleMessages(), "frame-session-before"), (count) => count === 1, { timeout: 5000 });
        await editor.reload();
        await editor.consoleMessages();
        await editor.evaluate("() => console.log('frame-session-after')");
        await ctx.waitFor(async () => countOf(await editor.consoleMessages(), "frame-session-after"), (count) => count === 1, { timeout: 5000 });
        const messages = await editor.consoleMessages();
        ctx.expect(countOf(messages, "frame-session-before")).toBe(1);
        ctx.expect(countOf(messages, "frame-session-after")).toBe(1);
    }), { requires: ["launch"] }),
];
