// US-2489: after a menu or dialog closes, the keyboard is where the user left it. Keys are pressed with no
// `target`, the way a user presses them: they go to whatever element holds the focus.
import { promises as nodeFs } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, openTextPage, waitForPageEditorFocus } from "../../helpers/shell-helpers.mjs";
import { chooseTreeMenuItem, closeExplorerFixture, explorerRowRef, openExplorerFixture, openTreeContextMenu, selectedExplorerRows } from "../../helpers/sidebar-helpers.mjs";
import { MENU } from "../../helpers/ui-parts.mjs";

const FOLDER = "us-2489";

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const click = (ctx, selector, options) => ctx.call("window.screen.click", options ? [selector, options] : [selector], { dialog: true });
const pause = (ctx, ms) => dom(ctx, `() => new Promise((resolve) => setTimeout(() => resolve(true), ${ms}))`);

const focusState = (ctx) => dom(ctx, `() => {
    const active = document.activeElement;
    return {
        menus: document.querySelectorAll('${MENU}').length,
        dialogs: document.querySelectorAll('[data-type="dialog"]').length,
        tag: active?.tagName ?? '',
        text: active?.textContent?.trim().slice(0, 60) ?? '',
        inMenu: Boolean(active?.closest('${MENU}')),
        inDialog: Boolean(active?.closest('[data-type="dialog"]')),
        inMoreButton: Boolean(active?.closest('[data-name="toolbar-more"]')),
        inTree: Boolean(active?.closest('[data-type="tree-provider-view"]')),
    };
}`);

async function waitForFocus(ctx, predicate, message) {
    return ctx.waitFor(() => focusState(ctx), predicate, { timeout: 5000, message });
}

const waitForMenuFocus = (ctx) => waitForFocus(ctx, (state) => state.inMenu, "focus in the menu");
const waitForNoMenu = (ctx) => waitForFocus(ctx, (state) => state.menus === 0, "no menu open");

/** Close whatever menu a failed test left open. */
async function closeMenus(ctx) {
    for (let index = 0; index < 3 && (await focusState(ctx)).menus > 0; index += 1) await press(ctx, "Escape");
}

export default [
    test("Escape in the browser page menu returns to its button", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            const browser = await ctx.openBrowser(ctx.httpUrl("/sample.txt?us2489-more"));
            pageId = browser.pageId;
            const moreButton = `[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}] [data-name="browser-toolbar-content"] [data-name="toolbar-more"]`;
            // The keyboard way: with the mouse, Escape returns to where the press came from.
            // A new browser page can still move the focus to its address field, so try until the menu has it.
            await ctx.waitFor(async () => {
                const { menus, inMenu } = await focusState(ctx);
                if (menus) return inMenu;
                await dom(ctx, `() => { document.querySelector(${JSON.stringify(moreButton)}).focus(); return true; }`);
                await press(ctx, "Enter");
                return false;
            }, Boolean, { timeout: 5000, message: "focus in the menu" });
            await press(ctx, "Escape");
            await waitForNoMenu(ctx);
            await waitForFocus(ctx, (state) => state.inMoreButton, "focus back on the page menu button");
            await press(ctx, "Enter");
            await waitForMenuFocus(ctx);
            await press(ctx, "Escape");
            await waitForNoMenu(ctx);
        } finally {
            await closeMenus(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("A dialog that closes under a menu takes the menu with it", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            const page = await openTextPage(ctx, FOLDER, "under-menu.txt", "under menu\n");
            pageId = page.id;
            const slot = `[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}]`;
            await click(ctx, `${slot} [data-name="page-editor"]`);
            await waitForPageEditorFocus(ctx, pageId);
            await ctx.call(`pages[${JSON.stringify(pageId)}].editor.promptRename`, [], { dialog: true });
            await waitForFocus(ctx, (state) => state.inDialog && state.tag === "INPUT", "focus in the rename input");
            await click(ctx, '[data-type="dialog"] input', { button: "right" });
            await waitForMenuFocus(ctx);

            // Stands for a board alert that main cancels: the dialog closes by itself, under the menu.
            await ctx.call("dialogs[0].cancel", [], { dialog: true });
            // The menu is for the input of the dialog, so it has nothing to act on any more.
            await waitForFocus(ctx, (state) => state.dialogs === 0 && state.menus === 0, "no dialog and no menu open");
            await waitForPageEditorFocus(ctx, pageId);
            await pause(ctx, 300);
            await waitForPageEditorFocus(ctx, pageId);
        } finally {
            await closeMenus(ctx);
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("A click into a web page keeps the focus there", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            const browser = await ctx.openBrowser(ctx.httpUrl("/browser/automation/input-controls.html?us2489"));
            pageId = browser.pageId;
            const urlField = `[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}] [data-name="url-input"]`;
            // The keyboard is in the URL field first, so the menu has it to give back.
            await click(ctx, urlField);
            await waitForFocus(ctx, (state) => state.tag === "INPUT", "focus in the URL field");
            await click(ctx, urlField, { button: "right" });
            await waitForMenuFocus(ctx);
            await browser.click("body");
            await waitForNoMenu(ctx);
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).tag).toBe("WEBVIEW");
        } finally {
            await closeMenus(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("Right-click on an open menu, then Escape", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, `${FOLDER}/reopen`, { "keep.txt": "keep me\n" });
        try {
            await closePendingDialog(ctx);
            const row = await explorerRowRef(ctx, "keep.txt");
            await openTreeContextMenu(ctx, "keep.txt");
            await waitForMenuFocus(ctx);
            await dom(ctx, `() => { document.querySelector('[data-name="app-popup-menu"]').dataset.testOld = "true"; return true; }`);
            // On the menu itself it does nothing.
            await click(ctx, '[data-name="app-popup-menu"]', { button: "right" });
            await pause(ctx, 300);
            const state = await focusState(ctx);
            ctx.expect(JSON.stringify([state.menus, state.inMenu])).toBe(JSON.stringify([1, true]));
            ctx.expect(await dom(ctx, "() => Boolean(document.querySelector('[data-test-old]'))")).toBe(true);
            // Beside it, it opens the menu of what is there instead.
            await click(ctx, { ref: row }, { button: "right", position: { x: 5, y: 5 } });
            await ctx.waitFor(() => dom(ctx, `() => Boolean(document.querySelector('[data-name="app-popup-menu"]:not([data-test-old])'))
                && !document.querySelector('[data-test-old]')`), Boolean, { timeout: 5000, message: "a new popup menu" });
            await waitForMenuFocus(ctx);
            await press(ctx, "Escape");
            await waitForNoMenu(ctx);
            await waitForFocus(ctx, (state) => state.inTree, "focus back in the tree");
        } finally {
            await closeMenus(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("Tree menu Rename, then Cancel, keeps the tree's keyboard", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, `${FOLDER}/rename`, { "a.txt": "a\n", "b.txt": "b\n" });
        const treeCursor = async () => JSON.stringify([
            await selectedExplorerRows(ctx),
            await dom(ctx, `() => document.querySelector('[data-type="tree-provider-view"] [aria-activedescendant]')?.getAttribute('aria-activedescendant') ?? ''`),
        ]);
        try {
            await closePendingDialog(ctx);
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "a.txt") });
            await ctx.waitFor(() => ctx.app.pages[fixture.pageId].content, (value) => value === "a\n", { timeout: 5000 });
            // Selecting the row again leaves the keyboard in the tree once the file page is shown.
            await pause(ctx, 500);
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "a.txt") });
            await pause(ctx, 500);

            await openTreeContextMenu(ctx, "a.txt");
            await chooseTreeMenuItem(ctx, "rename");
            await waitForFocus(ctx, (state) => state.inDialog && state.tag === "INPUT", "focus in the rename input");
            for (let index = 0; index < 6 && (await focusState(ctx)).text !== "Cancel"; index += 1) await press(ctx, "Tab");
            await waitForFocus(ctx, (state) => state.inDialog && state.text === "Cancel", "focus on Cancel");
            await press(ctx, "Enter");
            await waitForFocus(ctx, (state) => state.dialogs === 0 && state.inTree, "focus back in the tree");
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).inTree).toBe(true);
            const before = await treeCursor();
            await press(ctx, "ArrowDown");
            await ctx.waitFor(treeCursor, (value) => value !== before, { timeout: 5000, message: "the tree selection moved" });
        } finally {
            await closePendingDialog(ctx);
            await closeMenus(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),
];
