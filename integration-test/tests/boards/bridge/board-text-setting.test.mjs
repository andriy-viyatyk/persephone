// The text field of a board's declared string setting on the Settings page.
import { test } from "../../../lib/context.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import {
    closeSettingsIfNew, fixtureBoard, replaceText, selectBoardSettings, settingsFilePath, storedMode,
    trustFixtureBoard, untrustBoard, waitUntilActionable,
} from "../../helpers/boards.mjs";

const BOARD = "bridge/bridge-board";
async function resetMode(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const resetSelector = `${section} button[data-type="button"]`;
    await waitUntilActionable(ctx, resetSelector);
    await ctx.app.window.screen.click(resetSelector);
}

/** The Mode input of the fixture board, with every value the app writes into it recorded. */
async function recordedModeInput(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const selector = `${section} [data-name="board-setting-mode"] input`;
    await waitUntilActionable(ctx, selector);
    await ctx.app.window.screen.evaluate(`() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        window.__us2534Shown = [];
        Object.defineProperty(input, "value", {
            configurable: true,
            get() { return value.get.call(this); },
            set(next) { window.__us2534Shown.push(next); value.set.call(this, next); },
        });
    }`);
    return selector;
}

/** Type `text` one character at a time in one turn, so no write can finish between two characters. */
function typeAtOnce(ctx, selector, text) {
    return ctx.app.window.screen.evaluate(`() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        let typed = "";
        for (const character of ${JSON.stringify(text)}) {
            typed += character;
            value.set.call(input, typed);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }
    }`);
}

function inputState(ctx, selector) {
    return ctx.app.window.screen.evaluate(`() => ({
        value: document.querySelector(${JSON.stringify(selector)}).value,
        shown: window.__us2534Shown,
    })`);
}

export default [
    test("Board text setting: fast typing never shows an older text and stores the whole text", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        const typed = "typed-faster-than-saved";
        try {
            await trustFixtureBoard(ctx, root);
            await resetMode(ctx, namespace);
            const file = await settingsFilePath(ctx);
            const selector = await recordedModeInput(ctx, namespace);
            await typeAtOnce(ctx, selector, typed);
            await ctx.waitFor(() => storedMode(file, namespace), (value) => value === typed);
            const state = await ctx.waitFor((active) => inputState(active, selector), (current) => current.value === typed);
            ctx.expect(state.shown.filter((value) => value !== typed)).toEqual([]);
        } finally {
            try { await resetMode(ctx, namespace); } catch { /* Cleanup must not mask the test result. */ }
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }),

    test("Board text setting: a failed save keeps the typed text and shows a message", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let unlock;
        try {
            await trustFixtureBoard(ctx, root);
            await resetMode(ctx, namespace);
            const file = await settingsFilePath(ctx);
            const selector = await recordedModeInput(ctx, namespace);
            await typeAtOnce(ctx, selector, "saved");
            await ctx.waitFor(() => storedMode(file, namespace), (value) => value === "saved");
            // Readable, but it cannot be replaced, so the next save fails.
            unlock = await lockFile(file, "Read");
            await replaceText(ctx, selector, "not-saved");
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="notification"]'))
                    .some((node) => node.textContent.includes("board-settings"))`),
                Boolean,
                { timeout: 15000 },
            );
            // The field had the time of these round trips to put the stored text back.
            await ctx.app.boards.list();
            ctx.expect((await inputState(ctx, selector)).value).toBe("not-saved");
            ctx.expect(storedMode(file, namespace)).toBe("saved");
        } finally {
            await unlock?.();
            try { await resetMode(ctx, namespace); } catch { /* Cleanup must not mask the test result. */ }
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }, { requires: ["windows"] }),
];
