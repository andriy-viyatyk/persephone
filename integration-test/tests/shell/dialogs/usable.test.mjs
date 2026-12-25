// US-2623: a dialog stays usable. Its title and buttons are in the window at any window size, Tab never leaves it,
// a view that fails does not block the others, and Cancel works while the work of a button runs.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, openTextPage, startDialogScript, waitForDialog, waitForPageEditorFocus } from "../../helpers/shell-helpers.mjs";

const FAILED_TOAST = "A dialog could not be shown";

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });
const content = (ctx, pageId) => ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { dialog: true });
const waitForContent = (ctx, pageId, expected) => ctx.waitFor(() => content(ctx, pageId), (value) => value === expected, { timeout: 5000 });

const focusState = (ctx) => dom(ctx, `() => {
    const active = document.activeElement;
    return {
        dialogs: document.querySelectorAll('[data-type="dialog"]').length,
        inDialog: Boolean(active?.closest('[data-type="dialog"]')),
        tag: active?.tagName ?? '',
        text: active?.textContent?.trim() ?? '',
    };
}`);

const waitForNoDialog = (ctx) => ctx.waitFor(() => focusState(ctx), (state) => state.dialogs === 0, { timeout: 5000, message: "no dialog open" });

/** Where the parts of the only dialog are, and whether a mouse would reach them. */
const geometry = (ctx) => dom(ctx, `() => new Promise((resolve) => setTimeout(() => {
    const dialog = document.querySelector('[data-type="dialog"]');
    if (!dialog) return resolve(null);
    const reach = (element) => {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const inside = rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight + 0.5 && rect.right <= innerWidth + 0.5;
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return inside && Boolean(hit && element.contains(hit));
    };
    const scroll = dialog.querySelector('[data-part="scroll-body"]');
    const buttons = Array.from(dialog.querySelectorAll('.dialog-content-shell [data-type="button"]'));
    resolve({
        header: reach(dialog.querySelector('[data-part="header"] [data-part="title"]')),
        close: reach(dialog.querySelector('[data-part="header"] [data-type="icon-button"]')),
        buttons: Object.fromEntries(buttons.map((button) => [button.textContent.trim(), reach(button)])),
        scroll: scroll && { width: scroll.scrollWidth - scroll.clientWidth, height: scroll.scrollHeight - scroll.clientHeight },
    });
}, 300))`);

/** Run `body` in a window of this size, on the primary display, and restore the size. */
async function withWindowSize(ctx, width, height, body) {
    const outerSize = () => ctx.app.window.screen.evaluate("() => [outerWidth, outerHeight, innerHeight]");
    const [beforeWidth, beforeHeight] = await outerSize();
    await ctx.app.window.moveToDisplay("primary", { maximize: false, fullscreen: false });
    await ctx.app.window.screen.evaluate(`() => window.resizeTo(${width}, ${height})`);
    let frame = 0;
    try {
        // Windows reports the outer width with the invisible frame: up to 16 px more than was set.
        const [outer] = await ctx.waitFor(outerSize, ([outer, , inner]) => outer < width + 40 && inner <= height, { timeout: 5000 });
        frame = outer - width;
        await body();
    } finally {
        await closePendingDialog(ctx);
        await ctx.app.window.screen.evaluate(`() => window.resizeTo(${beforeWidth - frame}, ${beforeHeight})`);
    }
}

async function withScript(ctx, source, title, body) {
    let pageId;
    try {
        await closePendingDialog(ctx);
        pageId = await startDialogScript(ctx, source, title);
        await body(pageId);
    } finally {
        await closePendingDialog(ctx);
        await closeShellPage(ctx, pageId);
    }
}

const failedToasts = async (ctx, known) => (await ctx.call("ui.alerts.list", [], { dialog: true }))
    .filter((alert) => !known.has(alert.key) && alert.message.includes(FAILED_TOAST));

const alertKeys = async (ctx) => new Set((await ctx.app.ui.alerts.list()).map((alert) => alert.key));

/**
 * The first dialog of the script fails; the one after it must appear alone, answer, and leave nothing behind.
 * `failing` is a script expression that resolves `undefined` or `null` when the failed dialog is given up.
 */
async function expectFailedThenNext(ctx, failing, name) {
    const known = await alertKeys(ctx);
    // Not startDialogScript: with the failed dialog already gone, the run may answer before or after the next one.
    let pageId;
    try {
        await closePendingDialog(ctx);
        const page = await ctx.app.pages.addEditorPage("monaco", "javascript", `us-2623-${name}.js`,
            `const first = await ${failing}; const second = await app.ui.confirm("after the failure", { title: "US-2623 next", buttons: ["Go"] }); page.content = first + "," + second; return page.content;`);
        pageId = page.id;
        await ctx.app.pages.showPage(pageId);
        await ctx.call(`pages[${JSON.stringify(pageId)}].runScript`, [], { dialog: true });
        await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 next", { timeout: 5000 });
        const layers = await dom(ctx, `() => document.querySelectorAll('.dialog-shell').length`);
        ctx.expect(layers).toBe(1);
        ctx.expect((await failedToasts(ctx, known)).length).toBe(1);
        await ctx.call("dialogs[0].click", ["Go"], { dialog: true });
        await waitForContent(ctx, pageId, "null,Go");
        const tab = await dom(ctx, `() => {
            const rect = document.querySelector('[data-name="page-tabs"] [data-page-id]').getBoundingClientRect();
            return { dialogs: document.querySelectorAll('.dialog-shell').length, covered: Boolean(document.elementFromPoint(rect.x + 4, rect.y + rect.height / 2)?.closest('.dialog-shell')) };
        }`);
        ctx.expect(tab.dialogs).toBe(0);
        ctx.expect(tab.covered).toBe(false);
    } finally {
        await closePendingDialog(ctx);
        await closePendingDialog(ctx);
        await closeShellPage(ctx, pageId);
        await ctx.app.ui.alerts.closeAll();
    }
}

export default [
    test("US-2623: A long confirmation keeps its title and buttons in the window", async (ctx) => {
        await withScript(ctx,
            'const text = Array.from({ length: 200 }, (_, i) => "line " + i).join("\\n"); page.content = (await app.ui.confirm(text, { title: "US-2623 long", buttons: ["Keep", "Cancel"] })) ?? "<cancelled>"; return page.content;',
            "us-2623-long.js", async (pageId) => {
                await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 long", { timeout: 5000 });
                const found = await geometry(ctx);
                ctx.expect(found.header).toBe(true);
                ctx.expect(found.close).toBe(true);
                ctx.expect(found.buttons.Keep).toBe(true);
                ctx.expect(found.buttons.Cancel).toBe(true);
                ctx.expect(found.scroll.height > 0).toBe(true);
                await click(ctx, '[data-name="confirmation-dialog"] [data-type="button"]:nth-child(2)');
                await waitForContent(ctx, pageId, "Cancel");
            });
    }),

    test("US-2623: A tall text dialog keeps its buttons in the window", async (ctx) => {
        await withScript(ctx,
            'await app.ui.textDialog({ title: "US-2623 tall", text: "tall", height: 2000 }); return "done";',
            "us-2623-tall.js", async () => {
                await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 tall", { timeout: 5000 });
                const found = await geometry(ctx);
                ctx.expect(found.header).toBe(true);
                ctx.expect(found.buttons.OK).toBe(true);
                ctx.expect(found.scroll.height).toBe(0);
            });
    }),

    test("US-2623: A dialog wider than a narrow window stays inside it", async (ctx) => {
        await closePendingDialog(ctx);
        await withWindowSize(ctx, 420, 300, async () => {
            await press(ctx, "Control+O");
            await waitForDialog(ctx, "dialogs[0].title", (value) => value === "Open", { timeout: 5000 });
            const found = await geometry(ctx);
            ctx.expect(found.close).toBe(true);
            ctx.expect(found.buttons.Cancel).toBe(true); // Open is disabled: a mouse does not hit it
        });
    }),

    test("US-2623: A dialog that fits has no scrollbar", async (ctx) => {
        await withScript(ctx,
            'await app.ui.confirm("short", { title: "US-2623 short", buttons: ["Go"] }); await app.ui.input("a name", { title: "US-2623 input", value: "seed" }); return "done";',
            "us-2623-fits.js", async () => {
                for (const title of ["US-2623 short", "US-2623 input"]) {
                    await waitForDialog(ctx, "dialogs[0].title", (value) => value === title, { timeout: 5000 });
                    const found = await geometry(ctx);
                    ctx.expect(found.scroll.width).toBe(0);
                    ctx.expect(found.scroll.height).toBe(0);
                    await ctx.call("dialogs[0].cancel", [], { dialog: true });
                }
            });
    }),

    test("US-2623: Shift+Tab from the dialog itself stays in the dialog", async (ctx) => {
        await withScript(ctx,
            'await app.ui.confirm("no button has focus", { title: "US-2623 root", buttons: ["Keep", "Delete"] }); return "done";',
            "us-2623-shift-tab.js", async () => {
                await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 root", { timeout: 5000 });
                await ctx.waitFor(() => focusState(ctx), (state) => state.inDialog && state.tag !== "BUTTON", { timeout: 5000 });
                await press(ctx, "Shift+Tab");
                const state = await focusState(ctx);
                ctx.expect(state.inDialog).toBe(true);
                ctx.expect(state.text).toBe("Delete");
            });
    }),

    test("US-2623: A dialog keeps its keys after the focus falls to the body", async (ctx) => {
        const blur = () => dom(ctx, "() => { document.activeElement.blur(); return document.activeElement === document.body; }");
        await withScript(ctx,
            'page.content = (await app.ui.confirm("keys", { title: "US-2623 body", buttons: ["Keep", "Delete"] })) ?? "<cancelled>"; return page.content;',
            "us-2623-body.js", async (pageId) => {
                await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 body", { timeout: 5000 });
                await ctx.waitFor(() => focusState(ctx), (state) => state.inDialog, { timeout: 5000 });
                ctx.expect(await blur()).toBe(true);
                await press(ctx, "Tab");
                ctx.expect((await focusState(ctx)).inDialog).toBe(true);
                ctx.expect(await blur()).toBe(true);
                await press(ctx, "Escape");
                await waitForNoDialog(ctx);
                await waitForContent(ctx, pageId, "<cancelled>");
            });
    }),

    test("US-2623: A dialog view that fails in its constructor does not block the next dialog", async (ctx) => {
        await expectFailedThenNext(ctx, 'app.ui.confirm("broken", { buttons: [null] })', "constructor");
    }),

    test("US-2623: A dialog view that fails while mounting leaves no layer over the window", async (ctx) => {
        await expectFailedThenNext(ctx, 'app.ui.confirm("broken", { title: Symbol("t") })', "mount-title");
        await expectFailedThenNext(ctx, "app.ui.textDialog({ text: 5 })", "mount-text");
    }),

    test("US-2623: After a failed dialog the caret is still in the editor and shortcuts work", async (ctx) => {
        const pageIds = [];
        const known = await alertKeys(ctx);
        try {
            await closePendingDialog(ctx);
            const script = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2623-armed.js",
                'void (async () => { while (!(window.__us2623Go && document.activeElement?.closest(".monaco-editor"))) await new Promise((r) => setTimeout(r, 100)); delete window.__us2623Go; await app.ui.textDialog({ text: 5 }); })(); return "armed";');
            pageIds.push(script.id);
            await ctx.app.pages.showPage(script.id);
            await ctx.call(`pages[${JSON.stringify(script.id)}].runScript`, [], { dialog: true });
            const file = await openTextPage(ctx, "us-2623-caret", "caret.txt", "caret\n");
            pageIds.push(file.id);
            await click(ctx, `[data-name="page-slot"][data-page-id=${JSON.stringify(file.id)}] [data-name="page-editor"]`);
            await waitForPageEditorFocus(ctx, file.id);
            await dom(ctx, "() => { window.__us2623Go = true; return true; }");
            await ctx.waitFor(() => failedToasts(ctx, known), (toasts) => toasts.length === 1, { timeout: 5000, message: "the toast" });
            await waitForPageEditorFocus(ctx, file.id);
            await press(ctx, "Z");
            await ctx.waitFor(() => content(ctx, file.id), (value) => value.includes("Z"), { timeout: 5000 });
            const count = (await ctx.call("pages.all", undefined, { dialog: true })).length;
            await press(ctx, "Control+N");
            const pages = await ctx.waitFor(() => ctx.call("pages.all", undefined, { dialog: true }), (all) => all.length === count + 1, { timeout: 5000 });
            pageIds.push(pages.find((page) => page.active).id);
        } finally {
            await closePendingDialog(ctx);
            await dom(ctx, "() => { delete window.__us2623Go; return true; }");
            for (const pageId of pageIds) await closeShellPage(ctx, pageId);
            await ctx.app.ui.alerts.closeAll();
        }
    }),

    test("US-2623: Cancel closes an input dialog while its work runs", async (ctx) => {
        const button = (label) => dom(ctx, `() => {
            const found = Array.from(document.querySelectorAll('[data-name="input-dialog"] [data-type="button"]')).find((item) => item.textContent.trim() === ${JSON.stringify(label)});
            document.querySelectorAll("[data-us2623]").forEach((item) => item.removeAttribute("data-us2623"));
            found?.setAttribute("data-us2623", "");
            return found ? { disabled: found.disabled } : null;
        }`);
        await withScript(ctx,
            'const answer = await app.ui.input("US-2623 slow", { title: "US-2623 slow", value: "a", buttons: ["Rename", "Cancel"], submit: { button: "Rename", run: () => new Promise((resolve) => { window.__us2623Finish = resolve; }) } }); page.content = answer ? answer.button : "<cancelled>"; return page.content;',
            "us-2623-cancel.js", async (pageId) => {
                try {
                    await waitForDialog(ctx, "dialogs[0].title", (value) => value === "US-2623 slow", { timeout: 5000 });
                    await button("Rename");
                    await click(ctx, "[data-us2623]");
                    await ctx.waitFor(() => button("Rename"), (state) => state?.disabled === true, { timeout: 5000 });
                    await press(ctx, "Enter");
                    ctx.expect((await focusState(ctx)).dialogs).toBe(1);
                    await button("Cancel");
                    await click(ctx, "[data-us2623]");
                    await waitForNoDialog(ctx);
                    await waitForContent(ctx, pageId, "<cancelled>");
                } finally {
                    await dom(ctx, "() => { window.__us2623Finish?.(); delete window.__us2623Finish; return true; }");
                }
            });
    }),
];
