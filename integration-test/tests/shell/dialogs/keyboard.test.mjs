// US-2444: a modal dialog takes the keyboard and keeps it. Keys are pressed with no `target`, the way a user
// presses them: they go to whatever element holds the focus.
import { promises as nodeFs } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, clickTabMenuItem, openTabMenu, openTextPage, replacePageContent, startDialogScript, waitForDialog } from "../../helpers/shell-helpers.mjs";
import { chooseTreeMenuItem, closeExplorerFixture, explorerRowRef, openExplorerFixture, openTreeContextMenu } from "../../helpers/sidebar-helpers.mjs";

const FOLDER = "us-2444";

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const pause = (ctx, ms) => dom(ctx, `() => new Promise((resolve) => setTimeout(() => resolve(true), ${ms}))`);

const focusState = (ctx) => dom(ctx, `() => {
    const active = document.activeElement;
    const dialog = active?.closest('[data-type="dialog"]');
    return {
        dialogs: document.querySelectorAll('[data-type="dialog"]').length,
        inDialog: Boolean(dialog),
        dialogName: dialog?.getAttribute('data-name') ?? '',
        tag: active?.tagName ?? '',
        type: active?.getAttribute('data-type') ?? '',
        text: active?.textContent?.trim() ?? '',
        outline: active ? getComputedStyle(active).outlineStyle : '',
        live: Boolean(active && active.isConnected && active !== document.body),
    };
}`);

async function waitForFocus(ctx, predicate, message) {
    return ctx.waitFor(() => focusState(ctx), predicate, { timeout: 5000, message });
}

const waitForButtonFocus = (ctx, label) => waitForFocus(ctx,
    (state) => state.inDialog && state.tag === "BUTTON" && state.text === label,
    `focus on the dialog button "${label}"`);

const waitForNoDialog = (ctx) => waitForFocus(ctx, (state) => state.dialogs === 0, "no dialog open");

const content = (ctx, pageId) => ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { dialog: true });

const waitForContent = (ctx, pageId, expected) => ctx.waitFor(() => content(ctx, pageId), (value) => value === expected, { timeout: 5000 });

/** An Enter keydown with the OS autorepeat flag, sent through Electron input as a held key is. */
async function holdEnter(ctx, windowIndex) {
    const script = `(() => {
        const entry = openWindows.windows.find((item) => item.index === ${JSON.stringify(windowIndex)} && !item.boardRoot && item.window);
        const contents = entry.window.window.webContents;
        contents.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers: ["isautorepeat"] });
        contents.sendInputEvent({ type: "char", keyCode: "\\r", modifiers: ["isautorepeat"] });
        return true;
    })()`;
    const result = await ctx.call("main.script.execute", [script], { dialog: true });
    ctx.expect(result.isError).toBe(false);
}

export default [
    test("Ctrl+W keeps the keyboard in the Unsaved Changes dialog", async (ctx) => {
        const pageIds = [];
        try {
            await closePendingDialog(ctx);
            const other = await openTextPage(ctx, FOLDER, "other.txt", "other\n");
            pageIds.push(other.id);
            const file = await openTextPage(ctx, FOLDER, "edited.txt", "original\n");
            pageIds.push(file.id);
            await replacePageContent(ctx, file.id, "edited by the test\n");

            await press(ctx, "Control+W");
            const focused = await waitForButtonFocus(ctx, "Save");
            ctx.expect(focused.dialogName).toBe("confirmation-dialog");
            ctx.expect(focused.outline).toBe("solid");
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).text).toBe("Save");

            await press(ctx, "X");
            ctx.expect(await content(ctx, file.id)).toBe("edited by the test\n");

            for (let index = 0; index < 6; index += 1) {
                await press(ctx, "Tab");
                ctx.expect((await focusState(ctx)).inDialog).toBe(true);
            }

            const pageCount = (await ctx.call("pages.all", undefined, { dialog: true })).length;
            await press(ctx, "Control+W");
            await press(ctx, "Control+N");
            await press(ctx, "Control+Tab");
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).dialogs).toBe(1);
            ctx.expect((await ctx.call("pages.all", undefined, { dialog: true })).length).toBe(pageCount);
            ctx.expect(await ctx.call("pages.activePage.id", undefined, { dialog: true })).toBe(file.id);

            // A second close request joins the question already open.
            const second = ctx.call("pages.closePage", [file.id], { dialog: true });
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).dialogs).toBe(1);

            await press(ctx, "Escape");
            await waitForNoDialog(ctx);
            ctx.expect(await second).toBe(false);
            ctx.expect((await focusState(ctx)).live).toBe(true);
            ctx.expect(await ctx.app.pages[file.id].modified).toBe(true);

            await press(ctx, "Control+W");
            await waitForButtonFocus(ctx, "Save");
            await press(ctx, "Enter");
            await ctx.waitFor(() => ctx.app.pages.all, (pages) => !pages.some((page) => page.id === file.id), { timeout: 5000 });
            ctx.expect(await nodeFs.readFile(file.filePath, "utf8")).toBe("edited by the test\n");
        } finally {
            await closePendingDialog(ctx);
            for (const pageId of pageIds) await closeShellPage(ctx, pageId);
        }
    }),

    test("Closing an inactive modified page from its tab menu focuses the dialog", async (ctx) => {
        const pageIds = [];
        try {
            await closePendingDialog(ctx);
            const file = await openTextPage(ctx, FOLDER, "inactive.txt", "original\n");
            pageIds.push(file.id);
            await replacePageContent(ctx, file.id, "changed\n");
            const other = await openTextPage(ctx, FOLDER, "active.txt", "active\n");
            pageIds.push(other.id);

            await openTabMenu(ctx, file.id);
            await clickTabMenuItem(ctx, "page-tab-close");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "Unsaved Changes", { timeout: 5000 });
            // The page was inactive: it is shown first and would focus its editor 200 ms later.
            await pause(ctx, 500);
            const focused = await focusState(ctx);
            ctx.expect(JSON.stringify([focused.inDialog, focused.tag, focused.text.slice(0, 60)])).toBe(JSON.stringify([true, "BUTTON", "Save"]));

            await press(ctx, "Escape");
            await waitForNoDialog(ctx);
            // No live-focus check here: this menu leaves the focus on the body even when no dialog follows (UI-B9).
        } finally {
            await closePendingDialog(ctx);
            for (const pageId of pageIds) await closeShellPage(ctx, pageId);
        }
    }),

    test("A delete question focuses Cancel, from the Delete key and from the tree menu", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, `${FOLDER}/delete`, { "keep.txt": "keep me\n" });
        const filePath = ctx.fixture(`${FOLDER}/delete/keep.txt`);
        try {
            await closePendingDialog(ctx);
            const row = await explorerRowRef(ctx, "keep.txt");
            await ctx.app.window.screen.click({ ref: row });
            await ctx.waitFor(() => ctx.app.pages[fixture.pageId].content, (value) => value === "keep me\n", { timeout: 5000 });
            // Selecting the row again leaves the keyboard in the tree once the file page is shown.
            await pause(ctx, 500);
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "keep.txt") });
            await pause(ctx, 500);

            await press(ctx, "Delete");
            await waitForButtonFocus(ctx, "Cancel");
            await press(ctx, "Enter");
            await waitForNoDialog(ctx);
            ctx.expect((await focusState(ctx)).live).toBe(true);
            ctx.expect(await nodeFs.readFile(filePath, "utf8")).toBe("keep me\n");

            await openTreeContextMenu(ctx, "keep.txt");
            await chooseTreeMenuItem(ctx, "delete");
            await waitForButtonFocus(ctx, "Cancel");
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).text).toBe("Cancel");
            await press(ctx, "Enter");
            await waitForNoDialog(ctx);
            ctx.expect((await focusState(ctx)).live).toBe(true);
            ctx.expect(await nodeFs.readFile(filePath, "utf8")).toBe("keep me\n");
        } finally {
            await closePendingDialog(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("Confirmation buttons take focus only by the safe rule", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = await startDialogScript(ctx,
                'const a = await app.ui.confirm("unknown labels", { title: "US-2444 A", buttons: ["Keep", "Delete"] }); const b = await app.ui.confirm("named default", { title: "US-2444 B", buttons: ["Go", "Stop"], defaultButton: "Go" }); page.content = (a ?? "<cancelled>") + "," + b; return page.content;',
                "us-2444-rule.js");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2444 A", { timeout: 5000 });
            await waitForFocus(ctx, (state) => state.inDialog && state.tag !== "BUTTON", "focus on the dialog, on no button");
            await press(ctx, "Enter");
            await pause(ctx, 300);
            ctx.expect(await ctx.callText("dialogs[0].title", undefined, { dialog: true })).toBe("US-2444 A");
            await press(ctx, "Escape");

            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2444 B", { timeout: 5000 });
            await waitForButtonFocus(ctx, "Go");
            await press(ctx, "Enter");
            await waitForContent(ctx, pageId, "<cancelled>,Go");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("A held Enter does not press the focused dialog button, a fresh Enter does", async (ctx) => {
        let pageId;
        // Set before the dialog opens: settings are not readable while a question is pending.
        const scripting = await ctx.app.settings.get("main.scripting.enabled");
        const windowIndex = await ctx.app.window.windowIndex;
        try {
            await closePendingDialog(ctx);
            if (!scripting) await ctx.app.settings.set("main.scripting.enabled", true);
            pageId = await startDialogScript(ctx,
                'const answer = await app.ui.confirm("held key", { title: "US-2444 Held", buttons: ["Cancel", "Delete"] }); page.content = answer ?? "<cancelled>"; return page.content;',
                "us-2444-held.js");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2444 Held", { timeout: 5000 });
            await pause(ctx, 300);
            await dom(ctx, `() => { Array.from(document.querySelectorAll('[data-name="confirmation-dialog"] [data-type="button"]')).find((button) => button.textContent.trim() === "Cancel").focus(); return true; }`);
            await holdEnter(ctx, windowIndex);
            await pause(ctx, 500);
            ctx.expect((await focusState(ctx)).dialogs).toBe(1);
            await press(ctx, "Enter");
            await waitForContent(ctx, pageId, "Cancel");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
            if (!scripting) await ctx.app.settings.set("main.scripting.enabled", scripting);
        }
    }),

    test("Enter on Cancel presses Cancel in an input dialog, which shows its default title", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = await startDialogScript(ctx,
                'const answer = await app.ui.input("US-2444 input", { value: "seed" }); page.content = answer ? answer.button + ":" + answer.value : "<cancelled>"; return page.content;',
                "us-2444-input.js");
            await waitForFocus(ctx, (state) => state.inDialog && state.tag === "INPUT", "focus in the dialog input");
            ctx.expect(await dom(ctx, `() => document.querySelector('[data-type="dialog"] [data-part="title"]')?.textContent.trim() ?? ""`)).toBe("Input");
            await press(ctx, "Control+A");
            await press(ctx, "Z");
            for (let index = 0; index < 6 && (await focusState(ctx)).text !== "Cancel"; index += 1) await press(ctx, "Tab");
            await waitForButtonFocus(ctx, "Cancel");
            await press(ctx, "Enter");
            // The input dialog answers with the pressed button; unfixed code submitted it as "OK".
            await waitForContent(ctx, pageId, "Cancel:Z");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("A dialog takes the keyboard from a browser page's webview", async (ctx) => {
        const pageIds = [];
        try {
            await closePendingDialog(ctx);
            const browser = await ctx.openBrowser(ctx.httpUrl("/browser/automation/input-controls.html?us2444"));
            pageIds.push(browser.pageId);
            const script = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2444-webview.js",
                'void (async () => { while (document.activeElement?.tagName !== "WEBVIEW") await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 300)); await app.ui.confirm("appears by itself", { title: "US-2444 Webview" }); })(); return "armed";');
            pageIds.push(script.id);
            await ctx.app.pages.showPage(script.id);
            await ctx.call(`pages[${JSON.stringify(script.id)}].runScript`, [], { dialog: true });
            await ctx.app.pages.showPage(browser.pageId);
            await browser.click("body");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2444 Webview", { timeout: 10000 });
            await waitForButtonFocus(ctx, "Cancel");
            await press(ctx, "Escape");
            await waitForNoDialog(ctx);
        } finally {
            await closePendingDialog(ctx);
            for (const pageId of pageIds) await closeShellPage(ctx, pageId);
        }
    }),
];
