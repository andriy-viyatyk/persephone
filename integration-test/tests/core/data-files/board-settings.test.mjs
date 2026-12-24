// The board settings file (US-2543): locked at the first read, missing, and locked at a save.
import fs from "node:fs";
import { test } from "../../../lib/context.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import {
    closeBoardPage, closeSettingsIfNew, fixtureBoard, openBoardPage, replaceText, selectBoardSettings, settingsFilePath,
    storedMode, trustFixtureBoard, untrustBoard, waitUntilActionable,
} from "../../helpers/boards.mjs";
import { closeAlerts, readText } from "./helpers.mjs";

const BOARD = "bridge/bridge-board";
const READ_MODE = "async () => { try { return { value: await window.persephone.settings.get('mode') }; }"
    + " catch (error) { return { rejected: true }; } }";

/** The Mode input of the fixture board on the Settings page. */
async function modeInput(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const selector = `${section} [data-name="board-setting-mode"] input`;
    await waitUntilActionable(ctx, selector);
    return selector;
}

const waitForInputValue = (ctx, selector, expected) => ctx.waitFor(
    (active) => active.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(selector)}).value`),
    (value) => value === expected,
);

/** Put the file of the test profile back; the running app reloads it. */
function restoreFile(file, original) {
    if (file) fs.writeFileSync(file, original || "{}\n");
}

export default [
    test("a locked board settings file is not empty, and no namespace is lost", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let file;
        let original;
        let unlock;
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            file = await settingsFilePath(ctx);
            original = readText(file);
            // Raw text: an object literal cannot hold a "__proto__" namespace.
            const stored = `{
  "other/board": { "x": "keep" },
  "__proto__": { "y": "keep" },
  ${JSON.stringify(namespace)}: { "mode": "stored" }
}
`;
            // The restart makes the store unread.
            await ctx.restartApp(() => fs.writeFileSync(file, stored));
            unlock = await lockFile(file, "None");
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate(READ_MODE)).toEqual({ rejected: true });
            await unlock();
            unlock = undefined;
            ctx.expect(await page.editor.evaluate(READ_MODE)).toEqual({ value: "stored" });

            const selector = await modeInput(ctx, namespace);
            await waitForInputValue(ctx, selector, "stored");
            await replaceText(ctx, selector, "changed");
            await ctx.waitFor(() => storedMode(file, namespace), (value) => value === "changed");
            const saved = JSON.parse(readText(file));
            const own = (name) => Object.getOwnPropertyDescriptor(saved, name)?.value;
            ctx.expect({ other: own("other/board"), proto: own("__proto__") })
                .toEqual({ other: { x: "keep" }, proto: { y: "keep" } });
        } finally {
            await unlock?.();
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
            restoreFile(file, original);
            await closeAlerts(ctx);
        }
    }, { requires: ["launch", "windows"] }),

    test("reading a board setting creates no file", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let file;
        let original;
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            file = await settingsFilePath(ctx);
            original = readText(file);
            await ctx.restartApp(() => fs.rmSync(file, { force: true }));
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate(READ_MODE)).toEqual({ value: "fixture-default" });
            ctx.expect(fs.existsSync(file)).toBe(false);
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            restoreFile(file, original);
        }
    }, { requires: ["launch"] }),

    test("a refused board setting change is not written later", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let file;
        let original;
        let unlock;
        try {
            await trustFixtureBoard(ctx, root);
            file = await settingsFilePath(ctx);
            original = readText(file);
            const selector = await modeInput(ctx, namespace);
            await replaceText(ctx, selector, "saved");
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
            await unlock();
            unlock = undefined;
            // Closing the app writes whatever is still pending.
            await ctx.restartApp();
            ctx.expect(storedMode(file, namespace)).toBe("saved");
        } finally {
            await unlock?.();
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
            restoreFile(file, original);
            await closeAlerts(ctx);
        }
    }, { requires: ["launch", "windows"] }),
];
