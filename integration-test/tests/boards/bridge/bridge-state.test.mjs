import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { userData } from "../helpers.mjs";

const BOARD = "bridge/bridge-board";
const CONTENT_BOARD = "extensions/ext-board";
const SETTING_SECTION = (namespace) => `[data-name="settings-section-board-${encodeURIComponent(namespace)}"]`;

async function waitUntilActionable(ctx, selector) {
    const expression = `() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        if (!(target instanceof HTMLElement) || target.disabled || target.getClientRects().length === 0) return false;
        const rect = target.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === target || target.contains(hit);
    }`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(expression), (value) => value === true);
}

async function selectBoardSettings(ctx, namespace) {
    const settingsSelector = SETTING_SECTION(namespace);
    await ctx.app.pages.showSettingsPage();
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.editor === "settings-view"));
    await ctx.app.window.screen.click(settingsSelector);
    return settingsSelector;
}

async function resetMode(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const resetSelector = `${section} button[data-type="button"]`;
    await waitUntilActionable(ctx, resetSelector);
    await ctx.app.window.screen.click(resetSelector);
}

async function closeSettingsIfNew(ctx, before) {
    try {
        const after = await ctx.app.pages.all;
        const opened = after.filter((page) => page.editor === "settings-view" && !before.some((old) => old.id === page.id));
        for (const page of opened) await ctx.app.pages.closePage(page.id);
    } catch { /* Cleanup must not mask the test result. */ }
}

/** A trusted content-host board with one of its files open in it. */
async function withContentBoardFile(ctx, folder, body) {
    const root = fixtureBoard(ctx, CONTENT_BOARD);
    const filePath = ctx.fixture(`us-2532/${folder}/sample.us2094`);
    let id;
    try {
        await trustFixtureBoard(ctx, root);
        await ctx.app.fs.write(filePath, "fixture-content");
        id = (await ctx.app.pages.openFile(filePath)).id;
        await body({ id, root, editor: await contentBoardEditor(ctx, id, root) });
    } finally {
        await closeBoardPage(ctx, id);
        await untrustBoard(ctx, root);
    }
}

async function contentBoardEditor(ctx, id, root) {
    // A page that was not restored yet has no readable editor.
    await ctx.waitFor(async (active) => {
        try { return await active.app.pages[id].editor.id; } catch { return null; }
    }, (value) => value === `board-editor:${root}`, { timeout: 15000 });
    await ctx.app.pages.showPage(id);
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    return ctx.handle(ctx.app.pages[id].editor);
}

const setPageState = (editor, key, value) => editor.evaluate(
    `() => window.persephone.pageState.set(${JSON.stringify(key)}, ${JSON.stringify(value)})`);
const getPageState = (editor, key) => editor.evaluate(
    `async () => (await window.persephone.pageState.get(${JSON.stringify(key)})) ?? null`);

export default [
    test("shared storage round-trips JSON and supports listing and deletion", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const key = "us2093-bridge-storage-fixture";
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate(`() => window.persephone.storage.delete(${JSON.stringify(key)})`);
            const result = await page.editor.evaluate(`async () => {
                const key = ${JSON.stringify(key)};
                await window.persephone.storage.set(key, { label: "fixture", count: 2 });
                const value = await window.persephone.storage.get(key);
                const beforeDelete = await window.persephone.storage.keys();
                const deleted = await window.persephone.storage.delete(key);
                const afterDelete = await window.persephone.storage.get(key);
                return { value, beforeDelete, deleted, afterDelete: afterDelete ?? null };
            }`);
            ctx.expect(result.value).toEqual({ label: "fixture", count: 2 });
            ctx.expect(result.beforeDelete).toContain(key);
            ctx.expect(result.deleted).toBe(true);
            ctx.expect(result.afterDelete).toBe(null);
        } finally {
            if (page?.editor) {
                try { await page.editor.evaluate(`() => window.persephone.storage.delete(${JSON.stringify(key)})`); } catch { /* Best-effort key cleanup. */ }
            }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("storage treats names every object has as ordinary keys", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const names = ["toString", "constructor", "__proto__"];
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const result = await page.editor.evaluate(`async () => {
                const storage = window.persephone.storage;
                const missing = [];
                for (const name of ${JSON.stringify(names)}) {
                    try { missing.push((await storage.get(name)) === undefined ? "undefined" : "value"); }
                    catch { missing.push("rejected"); }
                }
                await storage.set("__proto__", { a: 1 });
                const stored = await storage.get("__proto__");
                const listed = (await storage.keys()).includes("__proto__");
                const deleted = await storage.delete("__proto__");
                return { missing, stored, listed, deleted };
            }`);
            ctx.expect(result).toEqual({ missing: ["undefined", "undefined", "undefined"], stored: { a: 1 }, listed: true, deleted: true });
        } finally {
            if (page?.editor) {
                try { await page.editor.evaluate(`async () => { for (const name of ${JSON.stringify(names)}) await window.persephone.storage.delete(name); }`); }
                catch { /* Best-effort key cleanup. */ }
            }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("board setting reads its manifest default", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            await resetMode(ctx, namespace);
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate("async () => await window.persephone.settings.get('mode')")).toBe("fixture-default");
        } finally {
            try { await resetMode(ctx, namespace); } catch { /* Cleanup must not mask the test result. */ }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }),

    test("app-side board setting changes notify the board frame", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            await resetMode(ctx, namespace);
            page = await openBoardPage(ctx, root);
            const section = await selectBoardSettings(ctx, namespace);
            const inputSelector = `${section} [data-name="board-setting-mode"] input`;
            await waitUntilActionable(ctx, inputSelector);
            await ctx.app.window.screen.type(inputSelector, "fixture-changed");
            await page.editor.waitFor({ text: "fixture-changed" });
            const notification = await page.editor.evaluate("() => JSON.parse(document.querySelector('#result').innerText)");
            ctx.expect(notification).toEqual({ id: "mode", value: "fixture-changed" });
            ctx.expect(await page.editor.evaluate("async () => await window.persephone.settings.get('mode')")).toBe("fixture-changed");
        } finally {
            try { await resetMode(ctx, namespace); } catch { /* Cleanup must not mask the test result. */ }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }),

    test("reset returns a board setting to its manifest default", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            await resetMode(ctx, namespace);
            page = await openBoardPage(ctx, root);
            const section = await selectBoardSettings(ctx, namespace);
            const inputSelector = `${section} [data-name="board-setting-mode"] input`;
            await waitUntilActionable(ctx, inputSelector);
            await ctx.app.window.screen.type(inputSelector, "fixture-override");
            await page.editor.waitFor({ text: "fixture-override" });
            ctx.expect(await page.editor.evaluate("async () => await window.persephone.settings.get('mode')")).toBe("fixture-override");
            const resetSelector = `${section} button[data-type="button"]`;
            await waitUntilActionable(ctx, resetSelector);
            await ctx.app.window.screen.click(resetSelector);
            await page.editor.waitFor({ text: "fixture-default" });
            ctx.expect(await page.editor.evaluate("async () => await window.persephone.settings.get('mode')")).toBe("fixture-default");
            const notification = await page.editor.evaluate("() => JSON.parse(document.querySelector('#result').innerText)");
            ctx.expect(notification).toEqual({ id: "mode", value: "fixture-default" });
        } finally {
            try { await resetMode(ctx, namespace); } catch { /* Cleanup must not mask the test result. */ }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }),

    test("board language pack translates messages and falls back to the key", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate("() => window.persephone.i18n.t('bridge.greeting', { name: 'Test' })")).toBe("Hello Test");
            ctx.expect(await page.editor.evaluate("() => window.persephone.i18n.t('bridge.missing')")).toBe("bridge.missing");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("page-scoped state round-trips and removes a value", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const key = "us2093-bridge-page-state";
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate(`() => window.persephone.pageState.remove(${JSON.stringify(key)})`);
            const result = await page.editor.evaluate(`async () => {
                const key = ${JSON.stringify(key)};
                await window.persephone.pageState.set(key, "fixture-value");
                const beforeRemove = await window.persephone.pageState.get(key);
                await window.persephone.pageState.remove(key);
                const afterRemove = await window.persephone.pageState.get(key);
                return { beforeRemove, afterRemove: afterRemove ?? null };
            }`);
            ctx.expect(result).toEqual({ beforeRemove: "fixture-value", afterRemove: null });
        } finally {
            if (page?.editor) {
                try { await page.editor.evaluate(`() => window.persephone.pageState.remove(${JSON.stringify(key)})`); } catch { /* Best-effort state cleanup. */ }
            }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("Page state: a content-host board reads it again after a restart", async (ctx) => {
        await withContentBoardFile(ctx, "restart", async ({ id, root, editor }) => {
            await setPageState(editor, "us2532-restart", "kept-value");
            ctx.expect(await getPageState(editor, "us2532-restart")).toBe("kept-value");

            await ctx.restartApp();

            const restored = await contentBoardEditor(ctx, id, root);
            ctx.expect(await getPageState(restored, "us2532-restart")).toBe("kept-value");
        });
    }, { requires: ["launch"] }),

    test("Page state: a content-host board reads it again after a switch to the text editor and back", async (ctx) => {
        await withContentBoardFile(ctx, "switch", async ({ id, root, editor }) => {
            await setPageState(editor, "us2532-switch", "kept-value");

            await ctx.script(`await app.pages.findPage(${JSON.stringify(id)}).editorSwitches.switchTo('monaco'); return true;`);
            await ctx.waitFor((active) => active.app.pages[id].editor.id, (value) => value === "monaco");
            await ctx.script(`await app.pages.findPage(${JSON.stringify(id)}).editorSwitches.switchTo(${JSON.stringify(`board-editor:${root}`)}); return true;`);

            const again = await contentBoardEditor(ctx, id, root);
            ctx.expect(await getPageState(again, "us2532-switch")).toBe("kept-value");
        });
    }),

    test("Page state: closing a content-host board page leaves no cache file of it", async (ctx) => {
        const key = "us2532-closed";
        const cache = path.join(await userData(ctx), "data", "cache");
        const stored = () => fs.readdirSync(cache)
            .filter((name) => name.includes("_board-state-") && name.endsWith(`-${key}.txt`));
        await withContentBoardFile(ctx, "closed", async ({ id, editor }) => {
            await setPageState(editor, key, "fixture-value");
            ctx.expect(stored().length).toBe(1);

            await ctx.app.pages.closePage(id);

            await ctx.waitFor(stored, (files) => files.length === 0,
                { timeout: 5000, message: "the page state file is deleted with its page" });
        });
    }),

    test("page visibility changes when the board is deactivated and reactivated", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const secondPath = ctx.fixture("boards/bridge/visibility-second.txt");
        let page;
        let secondPageId;
        try {
            await resetBoardFile(ctx, root, "data/start.json", '{"value":"fixture-start"}\n');
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const secondPage = await ctx.app.pages.openFile(secondPath);
            secondPageId = secondPage.id;
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((entry) => entry.id === secondPageId));
            await page.editor.waitFor({ text: "false" });
            await ctx.app.pages.showPage(page.id);
            await page.editor.waitFor({ text: "true" });
            const visibility = await page.editor.evaluate("() => JSON.parse(document.querySelector('#result').innerText)");
            ctx.expect(visibility).toEqual({ visible: true });
        } finally {
            try { if (secondPageId) await ctx.app.pages.closePage(secondPageId); } catch { /* Cleanup must not mask the test result. */ }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),
];
