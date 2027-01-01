// US-2621: menus, popovers and the Menu Bar give the keyboard back, close on the second press of their
// button, and one Escape closes one of them. Input is real: clicks and keys with no `target`.
import { promises as nodeFs } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import {
    closePendingDialog, closeShellPage, focusNeutralWindow, openTextPage, waitForPageEditorFocus,
} from "../../helpers/shell-helpers.mjs";
import { closeExplorerFixture, explorerRowRef, openExplorerFixture, openTreeContextMenu } from "../../helpers/sidebar-helpers.mjs";
import { isRowEnabled, MENU, MENU_ROW, menuRow, TOOLTIP } from "../../helpers/ui-parts.mjs";
import { CELL_EDITOR, COLUMNS_LIST } from "../../editors/grid/helpers.mjs";

const FOLDER = "us-2621";
const BOARD = "toolbar-values/board";

const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const click = (ctx, selector, options) => ctx.call("window.screen.click", options ? [selector, options] : [selector], { dialog: true });
const pause = (ctx, ms) => dom(ctx, `() => new Promise((resolve) => setTimeout(() => resolve(true), ${ms}))`);
const slot = (pageId) => `[data-name="page-slot"][data-page-id=${JSON.stringify(pageId)}]`;
const count = (ctx, selector) => dom(ctx, `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    .filter((element) => element.getClientRects().length).length`);
const waitForCount = (ctx, selector, expected) => ctx.waitFor(() => count(ctx, selector), (value) => value === expected,
    { timeout: 5000, message: `${expected} of ${selector}` });
const waitForFocusIn = (ctx, selector) => ctx.waitFor(
    () => dom(ctx, `() => Boolean(document.activeElement?.closest(${JSON.stringify(selector)}))`),
    Boolean, { timeout: 5000, message: `focus in ${selector}` });
const barOpen = (ctx) => dom(ctx, `() => Boolean(document.querySelector('[data-name="menu-bar"].open'))`);
const waitForBar = (ctx, open) => ctx.waitFor(() => barOpen(ctx), (value) => value === open,
    { timeout: 5000, message: `Menu Bar ${open ? "open" : "closed"}` });

/** Close whatever a failed test left open: the menus and popovers first, then the Menu Bar. */
async function closeSurfaces(ctx) {
    for (let index = 0; index < 4; index += 1) {
        if (!(await count(ctx, `${MENU}, .pk-popover`))) break;
        await press(ctx, "Escape");
    }
    if (await barOpen(ctx)) await ctx.app.window.menuBar.close();
}

async function focusEditor(ctx, pageId) {
    await click(ctx, `${slot(pageId)} [data-name="page-editor"]`);
    await waitForPageEditorFocus(ctx, pageId);
}

/** The caret is back in the editor: a typed letter reaches the page. */
async function expectCaretBack(ctx, pageId) {
    await waitForPageEditorFocus(ctx, pageId);
    const letters = async () => (await ctx.app.pages[pageId].content).split("z").length;
    const before = await letters();
    await press(ctx, "z");
    await ctx.waitFor(letters, (value) => value === before + 1, { timeout: 5000, message: "the typed letter" });
}

async function withTextPage(ctx, name, run) {
    let pageId;
    try {
        await closePendingDialog(ctx);
        const page = await openTextPage(ctx, FOLDER, name, "first line\n");
        pageId = page.id;
        await focusEditor(ctx, pageId);
        await run(pageId, page);
    } finally {
        await closeSurfaces(ctx);
        await closeShellPage(ctx, pageId);
    }
}

/** An Electron input event, as a held key sends it: the in-renderer input engine has no autorepeat. */
async function sendKeys(ctx, events) {
    const windowIndex = await ctx.call("window.windowIndex", undefined, { dialog: true });
    const script = `(() => {
        const entry = openWindows.windows.find((item) => item.index === ${JSON.stringify(windowIndex)} && !item.boardRoot && item.window);
        for (const event of ${JSON.stringify(events)}) entry.window.window.webContents.sendInputEvent(event);
        return true;
    })()`;
    // On by default only in dev builds; the profile is reset for every module.
    await ctx.call("settings.set", ["main.scripting.enabled", true], { dialog: true });
    const result = await ctx.call("main.script.execute", [script], { dialog: true });
    ctx.expect(result.isError).toBe(false);
    await pause(ctx, 200);
}

const down = (keyCode) => ({ type: "keyDown", keyCode });
const repeat = (keyCode) => ({ type: "keyDown", keyCode, modifiers: ["isautorepeat"] });
const enterChar = (modifiers = []) => ({ type: "char", keyCode: "\r", modifiers });
const up = (keyCode) => ({ type: "keyUp", keyCode });

/** Press a button twice: the second press closes what the first one opened. */
async function expectSecondPressCloses(ctx, button, surface) {
    await click(ctx, button);
    await waitForCount(ctx, surface, 1);
    await pause(ctx, 300);
    await click(ctx, button);
    await pause(ctx, 500);
    const left = await count(ctx, surface);
    if (left) await press(ctx, "Escape");
    ctx.expect(`${button}: ${left} open`).toBe(`${button}: 0 open`);
}

const hoveredRow = (ctx, menu) => dom(ctx, `() => document.querySelector(${JSON.stringify(menu)})
    ?.querySelector('${MENU_ROW}[data-active]')?.dataset.name ?? ''`);
const PARENT = '[data-name="app-popup-menu"]';
const SUBMENU = `${MENU}:not(${PARENT})`;

async function withOpenWithMenu(ctx, folder, run) {
    const fixture = await openExplorerFixture(ctx, `${FOLDER}/${folder}`, { "data.json": "[]\n" });
    try {
        await closePendingDialog(ctx);
        await openTreeContextMenu(ctx, "data.json");
        await waitForFocusIn(ctx, MENU);
        for (let index = 0; index < 20 && (await hoveredRow(ctx, PARENT)) !== "open-with"; index += 1) await press(ctx, "ArrowDown");
        ctx.expect(await hoveredRow(ctx, PARENT)).toBe("open-with");
        await run();
    } finally {
        await closeSurfaces(ctx);
        await closeExplorerFixture(ctx, fixture);
        await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
    }
}

export default [
    test("US-2621 Escape in the New page list gives the caret back", (ctx) => withTextPage(ctx, "new-list.txt", async (pageId) => {
        await click(ctx, '[data-name="page-tabs-add"] [data-name="split-caret"]');
        await waitForFocusIn(ctx, '[data-name="editor-categories-popover"]');
        await press(ctx, "Escape");
        await waitForCount(ctx, '[data-name="editor-categories-popover"]', 0);
        await expectCaretBack(ctx, pageId);
    })),

    test("US-2621 Escape and a second press close the Menu Bar and give the caret back", (ctx) => withTextPage(ctx, "menu-bar.txt", async (pageId) => {
        await click(ctx, '[data-name="persephone-menu"]');
        await waitForBar(ctx, true);
        await waitForFocusIn(ctx, '[data-name="menu-bar-content"]');
        await press(ctx, "Escape");
        await waitForBar(ctx, false);
        await expectCaretBack(ctx, pageId);

        await click(ctx, '[data-name="persephone-menu"]');
        await waitForBar(ctx, true);
        await waitForFocusIn(ctx, '[data-name="menu-bar-content"]');
        await click(ctx, '[data-name="persephone-menu"]');
        await waitForBar(ctx, false);
        await expectCaretBack(ctx, pageId);
    })),

    test("US-2621 quick settings give the caret back", (ctx) => withTextPage(ctx, "quick.txt", async (pageId) => {
        const popover = '[data-name="header-quick-settings"]';
        await click(ctx, '[data-name="header-snip-button"]');
        await waitForFocusIn(ctx, popover);
        await press(ctx, "Escape");
        await waitForCount(ctx, popover, 0);
        await expectCaretBack(ctx, pageId);

        await click(ctx, '[data-name="header-snip-button"]');
        await waitForFocusIn(ctx, popover);
        await click(ctx, '[data-name="header-snip-button"]');
        await waitForCount(ctx, popover, 0);
        await expectCaretBack(ctx, pageId);
    })),

    test("US-2621 the press after a closed surface decides the focus", async (ctx) => {
        let gridId;
        try {
            await withTextPage(ctx, "press-after.txt", async (pageId) => {
                const gridPath = ctx.fixture(`${FOLDER}/press-after.grid.json`);
                await ctx.app.fs.write(gridPath, '[{"name":"one"},{"name":"two"}]\n');
                gridId = (await ctx.app.pages.openFile(gridPath)).id;
                // The grid is on the left: quick settings covers the right side.
                await ctx.app.pages.group(gridId, pageId);
                await ctx.app.pages.showPage(pageId);
                await pause(ctx, 500); // showing a page focuses its editor after a delay
                const popover = '[data-name="header-quick-settings"]';
                const openers = [
                    async () => {
                        await click(ctx, '[data-name="header-snip-button"]');
                        await waitForFocusIn(ctx, popover);
                    },
                    async () => {
                        await click(ctx, `[data-name="page-tab"][data-page-id="${pageId}"] [data-name="tab-language"]`);
                        await waitForFocusIn(ctx, MENU);
                    },
                ];
                for (const open of openers) {
                    await focusEditor(ctx, pageId);
                    await open();
                    await click(ctx, `${slot(gridId)} [data-type="data-cell"][data-row="1"]`);
                    await waitForFocusIn(ctx, slot(gridId));
                    await pause(ctx, 300);
                    await waitForFocusIn(ctx, slot(gridId));
                    // The press may have opened the cell editor, which would cover the next one.
                    if (await count(ctx, CELL_EDITOR)) await press(ctx, "Escape");

                    // The language menu covers the Grid's search field, so only quick settings does this one.
                    if (open === openers[0]) {
                        await focusEditor(ctx, pageId);
                        await open();
                        await click(ctx, `${slot(gridId)} [data-name="grid-search"] input`);
                        await pause(ctx, 300);
                        await waitForFocusIn(ctx, '[data-name="grid-search"]');
                    }

                    await focusEditor(ctx, pageId);
                    await open();
                    await click(ctx, '[data-name="page-group-splitter"]');
                    await waitForCount(ctx, `${popover}, ${MENU}`, 0);
                    await expectCaretBack(ctx, pageId);
                }
            });
        } finally {
            await closeShellPage(ctx, gridId);
        }
    }),

    test("US-2621 a popover that was only looked at gives the keyboard back past its button", async (ctx) => {
        let gridId;
        try {
            await closePendingDialog(ctx);
            const gridPath = ctx.fixture(`${FOLDER}/looked-at.grid.csv`);
            await ctx.app.fs.write(gridPath, "a,b\n1,2\n");
            gridId = (await ctx.app.pages.openFile(gridPath)).id;
            const cell = `${slot(gridId)} [data-type="data-cell"][data-row="0"]`;
            await ctx.waitFor(() => count(ctx, cell), (value) => value > 0, { message: "the grid cells" });
            await pause(ctx, 500);
            const inGrid = () => dom(ctx, `() => Boolean(document.activeElement?.closest('${slot(gridId)}')
                && document.activeElement.contains(document.querySelector('${cell}')))`);
            const button = `${slot(gridId)} [data-name="grid-csv-options"]`;
            const popover = '[data-name="csv-options"]';
            for (const [nth, close] of [() => press(ctx, "Escape"), () => click(ctx, button)].entries()) {
                await click(ctx, cell, { nth }); // another cell: a second press on one opens its editor
                await ctx.waitFor(inGrid, Boolean, { message: "focus in the grid" });
                await click(ctx, button);
                await waitForCount(ctx, popover, 1);
                await pause(ctx, 300);
                await close();
                await waitForCount(ctx, popover, 0);
                await ctx.waitFor(inGrid, Boolean, { timeout: 3000, message: "focus back in the grid" });
            }
            // Opened with the keyboard, the button is where the user was.
            await dom(ctx, `() => document.querySelector('${button}').focus()`);
            await press(ctx, "Enter");
            await waitForCount(ctx, popover, 1);
            await press(ctx, "Escape");
            await waitForCount(ctx, popover, 0);
            await waitForFocusIn(ctx, button);
        } finally {
            await closeSurfaces(ctx);
            await closeShellPage(ctx, gridId);
        }
    }),

    test("US-2621 a held key acts once", (ctx) => withTextPage(ctx, "held.txt", async (pageId) => {
        await click(ctx, '[data-name="persephone-menu"]');
        await waitForBar(ctx, true);
        await click(ctx, '[data-name="menubar-folders"] [role="option"]', { button: "right", nth: 1 });
        await waitForFocusIn(ctx, MENU);
        await sendKeys(ctx, [down("Escape")]);
        await waitForCount(ctx, MENU, 0);
        await sendKeys(ctx, [repeat("Escape"), up("Escape")]);
        await pause(ctx, 300);
        ctx.expect(await barOpen(ctx)).toBe(true);
        await press(ctx, "Escape");
        await waitForBar(ctx, false);
        await focusEditor(ctx, pageId);

        await click(ctx, `[data-name="page-tab"][data-page-id="${pageId}"] [data-name="tab-language"]`);
        await waitForFocusIn(ctx, MENU);
        const before = await ctx.app.pages[pageId].content;
        await sendKeys(ctx, [down("Enter"), enterChar()]);
        await waitForCount(ctx, MENU, 0);
        await sendKeys(ctx, [repeat("Enter"), enterChar(["isautorepeat"]), repeat("Enter"), enterChar(["isautorepeat"]), up("Enter")]);
        ctx.expect(await ctx.app.pages[pageId].content).toBe(before);
        await waitForPageEditorFocus(ctx, pageId);
        const lines = before.split("\n").length;
        await sendKeys(ctx, [down("Enter"), enterChar(), up("Enter")]);
        await ctx.waitFor(async () => (await ctx.app.pages[pageId].content).split("\n").length, (value) => value === lines + 1,
            { timeout: 5000, message: "one new line" });
    })),

    test("US-2621 a second click closes a popover or menu", async (ctx) => {
        const pageIds = [];
        const fixture = ctx.fixture(`${FOLDER}/second`);
        const root = fixtureBoard(ctx, BOARD);
        let board;
        const failures = [];
        const attempt = async (button, surface) => {
            try { await expectSecondPressCloses(ctx, button, surface); }
            catch (error) { failures.push(error.message); await closeSurfaces(ctx); }
        };
        try {
            await closePendingDialog(ctx);
            const text = await openTextPage(ctx, `${FOLDER}/second`, "plain.txt", "plain\n");
            pageIds.push(text.id);
            await attempt('[data-name="page-tabs-add"] [data-name="split-caret"]', '[data-name="editor-categories-popover"]');
            await attempt(`[data-name="page-tab"][data-page-id="${text.id}"] [data-name="tab-language"]`, MENU);

            const gridPath = `${fixture}/data.grid.csv`;
            await ctx.app.fs.write(gridPath, "a,b\n1,2\n");
            const grid = (await ctx.app.pages.openFile(gridPath)).id;
            pageIds.push(grid);
            await attempt(`${slot(grid)} [data-name="grid-csv-options"]`, '[data-name="csv-options"]');
            await attempt(`${slot(grid)} [data-name="grid-columns"]`, COLUMNS_LIST);
            await attempt(`${slot(grid)} [data-name="grid-edit-columns"]`, '[data-name="columns-options"]');

            await ctx.app.fs.write(`${fixture}/folder/inside.txt`, "inside\n");
            const folder = (await ctx.app.pages.openFile(fixture)).id;
            pageIds.push(folder);
            await ctx.waitFor(() => ctx.app.pages[folder].panels.explorer, Boolean);
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "folder") }, { clickCount: 2 });
            await ctx.waitFor(() => count(ctx, `${slot(folder)} [data-name="folder-view-mode"]`), (value) => value === 1,
                { message: "the folder view" });
            await attempt(`${slot(folder)} [data-name="folder-view-mode"]`, MENU);

            await trustFixtureBoard(ctx, root);
            board = await openBoardPage(ctx, root);
            await ctx.waitFor(() => count(ctx, `${slot(board.id)} [data-name="board-toolbar-more"]`), (value) => value === 1,
                { message: "the board toolbar" });
            await attempt(`${slot(board.id)} [data-name="board-toolbar-more"]`, MENU);
            ctx.expect(failures.join("\n")).toBe("");
        } finally {
            await closeSurfaces(ctx);
            await closeBoardPage(ctx, board?.id);
            await untrustBoard(ctx, root);
            for (const id of pageIds) await closeShellPage(ctx, id);
        }
    }),

    test("US-2621 a second click closes the browser menus", async (ctx) => {
        let pageId;
        const failures = [];
        try {
            await closePendingDialog(ctx);
            pageId = (await ctx.openBrowser("about:blank")).pageId;
            for (const button of ['[data-name="toolbar-more"]', "[data-search-engine-chip]"]) {
                try { await expectSecondPressCloses(ctx, `${slot(pageId)} ${button}`, MENU); }
                catch (error) { failures.push(error.message); await closeSurfaces(ctx); }
            }
            ctx.expect(failures.join("\n")).toBe("");
        } finally {
            await closeSurfaces(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("US-2621 the page menu returns to the URL field", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = (await ctx.openBrowser(ctx.httpUrl("/sample.txt?us2621-url"))).pageId;
            const urlField = `${slot(pageId)} [data-name="url-input"]`;
            await click(ctx, urlField);
            await waitForFocusIn(ctx, '[data-name="url-input"]');
            await click(ctx, `${slot(pageId)} [data-name="toolbar-more"]`);
            await waitForFocusIn(ctx, MENU);
            await press(ctx, "Escape");
            await waitForCount(ctx, MENU, 0);
            await waitForFocusIn(ctx, '[data-name="url-input"]');
            await pause(ctx, 500);
            ctx.expect(await count(ctx, '[data-name="url-suggestions"]')).toBe(0);
        } finally {
            await closeSurfaces(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("US-2621 submenu keys", (ctx) => withOpenWithMenu(ctx, "submenu", async () => {
        const firstHighlighted = async () => {
            await waitForCount(ctx, SUBMENU, 1);
            await ctx.waitFor(() => dom(ctx, `() => {
                const rows = [...document.querySelector(${JSON.stringify(SUBMENU)}).querySelectorAll('${MENU_ROW}')];
                return rows.find((row) => ${isRowEnabled("row")})?.hasAttribute('data-active') ?? false;
            }`), Boolean, { timeout: 2000, message: "the first submenu row highlighted" });
        };
        await press(ctx, "ArrowRight");
        await firstHighlighted();
        await press(ctx, "ArrowLeft");
        await waitForCount(ctx, SUBMENU, 0);
        ctx.expect(await hoveredRow(ctx, PARENT)).toBe("open-with");
        await press(ctx, "ArrowRight");
        await firstHighlighted();
        await press(ctx, "Escape");
        await waitForCount(ctx, SUBMENU, 0);
        await pause(ctx, 300);
        ctx.expect(await count(ctx, PARENT)).toBe(1);
        await press(ctx, "Escape");
        await waitForCount(ctx, MENU, 0);
    })),

    test("US-2621 Enter opens the submenu beside its row", (ctx) => withOpenWithMenu(ctx, "enter", async () => {
        await press(ctx, "Enter");
        await waitForCount(ctx, SUBMENU, 1);
        await pause(ctx, 300);
        const offset = await dom(ctx, `() => Math.abs(document.querySelector(${JSON.stringify(SUBMENU)}).getBoundingClientRect().top
            - document.querySelector('${menuRow("open-with")}').getBoundingClientRect().top)`);
        ctx.expect(offset < 30 ? "beside its row" : `${offset} px from its row`).toBe("beside its row");
    })),

    test("US-2621 the row tooltip stays behind the context menu", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, `${FOLDER}/tooltip`, { "a-file-with-a-tooltip.txt": "x\n" });
        try {
            await closePendingDialog(ctx);
            const ref = await explorerRowRef(ctx, "a-file-with-a-tooltip.txt");
            await ctx.call("window.screen.hover", [{ ref }], { dialog: true });
            await click(ctx, { ref }, { button: "right" });
            await waitForFocusIn(ctx, MENU);
            await pause(ctx, 1200);
            ctx.expect(await count(ctx, TOOLTIP)).toBe(0);
        } finally {
            await closeSurfaces(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("US-2621 two context menu calls show one menu", (ctx) => withTextPage(ctx, "two-calls.txt", async () => {
        await focusNeutralWindow(ctx);
        await dom(ctx, `() => {
            const target = document.querySelector('[data-name="page-tabs"]').parentElement;
            for (const x of [200, 300]) {
                target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: 200 }));
            }
            return true;
        }`);
        await ctx.waitFor(() => count(ctx, PARENT), (value) => value > 0);
        await pause(ctx, 500);
        ctx.expect(await count(ctx, PARENT)).toBe(1);
    })),

    test("US-2621 Escape over the Menu Bar closes one surface", (ctx) => withTextPage(ctx, "over-bar.txt", async () => {
        await click(ctx, '[data-name="persephone-menu"]');
        await waitForBar(ctx, true);
        await click(ctx, '[data-name="menubar-folders"] [role="option"]', { button: "right", nth: 1 });
        await waitForFocusIn(ctx, MENU);
        await press(ctx, "Escape");
        await waitForCount(ctx, MENU, 0);
        await pause(ctx, 300);
        ctx.expect(await barOpen(ctx)).toBe(true);
        await press(ctx, "Escape");
        await waitForBar(ctx, false);
    })),

    test("An item that a script adds with invisible isn't in the menu, also not in a submenu", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, `${FOLDER}/hidden-items`, { "a-file.txt": "x\n" });
        try {
            await closePendingDialog(ctx);
            await explorerRowRef(ctx, "a-file.txt");
            // One script: what it has subscribed to ends with it.
            const shown = await ctx.script(`
                const release = app.events.fileExplorer.itemContextMenu.subscribe((event) => {
                    event.items.push(
                        { id: "script-shown", label: "Shown", items: [{ id: "sub-shown", label: "A" }, { id: "sub-hidden", label: "B", invisible: true }] },
                        { id: "script-hidden", label: "Hidden", invisible: true });
                });
                const names = () => [...document.querySelectorAll('${MENU_ROW}')].map((row) => row.dataset.name).filter((name) => /^(script|sub)-/.test(name));
                const until = async (name) => { for (let i = 0; i < 50 && !names().includes(name); i++) await new Promise((resolve) => setTimeout(resolve, 100)); };
                try {
                    const row = [...document.querySelectorAll('[data-type="tree-provider-view"] [role="treeitem"]')].find((one) => one.textContent.includes("a-file.txt"));
                    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
                    await until("script-shown");
                    document.querySelector('${menuRow("script-shown")}')?.click();
                    await until("sub-shown");
                    return names().join(" ");
                } finally {
                    release();
                    // A script that leaves a menu open is an error for the runner. Escape closes one of them at a time.
                    for (let i = 0; i < 20 && document.querySelector('${MENU}'); i++) {
                        [...document.querySelectorAll('${MENU}')].at(-1).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                        await new Promise((resolve) => setTimeout(resolve, 50));
                    }
                }`);
            ctx.expect(shown).toBe("script-shown sub-shown");
        } finally {
            await closeSurfaces(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),
];
