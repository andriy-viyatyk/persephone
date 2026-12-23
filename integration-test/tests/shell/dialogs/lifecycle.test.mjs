// US-2490: a dialog ends once, and the dialog frame keeps buttons whose ids repeat.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, startDialogScript, waitForDialog } from "../../helpers/shell-helpers.mjs";

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });

const content = (ctx, pageId) => ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { dialog: true });

const waitForContent = (ctx, pageId, expected) => ctx.waitFor(() => content(ctx, pageId), (value) => value === expected, { timeout: 5000 });

export default [
    test("A dialog answered twice settles once with the first answer", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = await startDialogScript(ctx,
                'const a = await app.ui.confirm("answer twice", { title: "US-2490 Twice", buttons: ["First", "Second"] }); page.content = a; const b = await app.ui.confirm("next", { title: "US-2490 Next" }); page.content = a + "," + (b ?? "<cancelled>"); return page.content;',
                "us-2490-twice.js");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2490 Twice", { timeout: 5000 });
            await dom(ctx, `() => { const buttons = Array.from(document.querySelectorAll('[data-name="confirmation-dialog"] [data-type="button"]')); const find = (label) => buttons.find((button) => button.textContent.trim() === label); const first = find("First"); const second = find("Second"); first.click(); second.click(); return true; }`);

            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2490 Next", { timeout: 5000 });
            await waitForContent(ctx, pageId, "First");
            ctx.expect(await dom(ctx, `() => document.querySelectorAll('[data-type="dialog"]').length`)).toBe(1);

            await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            await waitForContent(ctx, pageId, "First,<cancelled>");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("Repeated button labels are both shown", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = await startDialogScript(ctx,
                'const answer = await app.ui.confirm("same labels", { title: "US-2490 Same", buttons: ["Same", "Same"] }); page.content = answer ?? "<cancelled>"; return page.content;',
                "us-2490-same.js");
            await waitForDialog(ctx, "dialogs[0].title", (title) => title === "US-2490 Same", { timeout: 5000 });
            const shown = await dom(ctx, `() => new Promise((resolve) => setTimeout(() => resolve({
                labels: Array.from(document.querySelectorAll('[data-name="confirmation-dialog"] [data-type="button"]'), (button) => button.textContent.trim()),
                onButton: document.activeElement?.tagName === "BUTTON",
            }), 300))`);
            ctx.expect(JSON.stringify(shown)).toBe(JSON.stringify({ labels: ["Same", "Same"], onButton: false }));

            await dom(ctx, `() => { document.querySelectorAll('[data-name="confirmation-dialog"] [data-type="button"]')[1].click(); return true; }`);
            await waitForContent(ctx, pageId, "Same");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),
];
