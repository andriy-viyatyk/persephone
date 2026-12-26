// US-2491: behavior of the form dialogs that the shared dialog frame must keep.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, startDialogScript, waitForDialog } from "../../helpers/shell-helpers.mjs";
import { dismissAlerts } from "../../helpers/sidebar-helpers.mjs";

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const type = (ctx, selector, text) => ctx.call("window.screen.type", [selector, text], { dialog: true });

const openUrlState = (ctx) => dom(ctx, `() => {
    const active = document.activeElement;
    return {
        dialog: active?.closest('[data-name="open-url-dialog"]')?.getAttribute('data-name') ?? '',
        focused: active?.getAttribute('data-name') ?? '',
        disabled: document.querySelector('[data-name="open-url-submit"]')?.disabled ?? null,
    };
}`);

const passwordState = (ctx) => dom(ctx, `() => {
    const dialog = document.querySelector('[data-name="password-dialog"]');
    return { open: Boolean(dialog), text: dialog?.textContent ?? '' };
}`);

export default [
    test("Open URL has the keyboard in its text field and Open is disabled while it is empty", async (ctx) => {
        try {
            await closePendingDialog(ctx);
            await press(ctx, "Control+O");
            const opened = await ctx.waitFor(() => openUrlState(ctx), (state) => state.focused === "open-url-input", { timeout: 5000 });
            ctx.expect(opened.dialog).toBe("open-url-dialog");
            ctx.expect(opened.disabled).toBe(true);

            await type(ctx, '[data-name="open-url-input"]', "https://example.invalid/");
            await ctx.waitFor(() => openUrlState(ctx), (state) => state.disabled === false, { timeout: 5000 });
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
        } finally {
            await closePendingDialog(ctx);
        }
    }),

    test("Enter in a password confirmation that does not match keeps the dialog open with an error", async (ctx) => {
        let pageId;
        try {
            await closePendingDialog(ctx);
            pageId = await startDialogScript(ctx,
                'const password = await app.ui.password({ mode: "encrypt" }); page.content = password === null ? "<cancelled>" : "unexpected"; return page.content;',
                "us-2491-password.js");
            await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Encrypt"), { timeout: 5000 });
            await type(ctx, '[data-name="password-dialog-password"] input', "us-2491-one");
            await type(ctx, '[data-name="password-dialog-confirm"] input', "us-2491-two");
            await press(ctx, "Enter");

            const state = await ctx.waitFor(() => passwordState(ctx), (value) => value.text.includes("Passwords do not match"), { timeout: 5000 });
            ctx.expect(state.open).toBe(true);
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            await ctx.waitFor(`pages[${JSON.stringify(pageId)}].content`, (value) => value === "<cancelled>");
        } finally {
            await closePendingDialog(ctx);
            await closeShellPage(ctx, pageId);
        }
    }),

    test("A dialog keeps the keyboard when its pressed button is disabled and the work fails", async (ctx) => {
        const folder = ctx.fixture("us-2491-busy");
        const previousPath = await ctx.app.settings.get("script-library.path");
        const known = new Set((await ctx.app.ui.alerts.list()).map((alert) => alert.key));
        try {
            await closePendingDialog(ctx);
            await ctx.app.fs.write(`${folder}/file.txt`, "a file, not a folder\n");
            await ctx.app.settings.set("script-library.path", folder);
            await ctx.app.settings.set("script-library.path", "");
            await ctx.app.window.menuBar.open("script-library");
            await ctx.call("window.screen.click", ['[data-name="menu-bar-content"] [data-name="script-library-setup"]'], { dialog: true });
            await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Link"), { timeout: 5000 });
            await type(ctx, '[data-name="library-setup-folder"] input', `${folder}/file.txt/library`);
            await ctx.call("window.screen.click", ['[data-name="library-setup-link"]'], { dialog: true });
            await ctx.waitFor(() => ctx.call("ui.alerts.list", [], { dialog: true }),
                (alerts) => alerts.some((alert) => !known.has(alert.key)), { timeout: 5000 });

            await press(ctx, "Escape");
            await ctx.waitFor(() => dom(ctx, `() => Boolean(document.querySelector('[data-name="library-setup-dialog"]'))`),
                (open) => !open, { timeout: 5000, message: "Escape closes the dialog after the failure" });
            ctx.expect(await ctx.app.settings.get("script-library.path")).toBe("");
        } finally {
            await closePendingDialog(ctx);
            await ctx.app.settings.set("script-library.path", previousPath);
            await ctx.app.window.menuBar.close();
            await dismissAlerts(ctx);
        }
    }),


    test("Small faults: Link Script Library keeps a folder it cannot use", async (ctx) => {
        const folder = ctx.fixture("us-2500-library");
        const previousPath = await ctx.app.settings.get("script-library.path");
        const known = new Set((await ctx.app.ui.alerts.list()).map((alert) => alert.key));
        const link = async (path) => {
            await type(ctx, '[data-name="library-setup-folder"] input', path);
            await ctx.call("window.screen.click", ['[data-name="library-setup-link"]'], { dialog: true });
            // An alert, or the dialog gone: the second means the path was accepted.
            await ctx.waitFor(async () => {
                const alerts = await ctx.call("ui.alerts.list", [], { dialog: true });
                const open = await dom(ctx, `() => Boolean(document.querySelector('[data-name="library-setup-dialog"]'))`);
                const added = alerts.filter((alert) => !known.has(alert.key));
                added.forEach((alert) => known.add(alert.key));
                return !open || added.length > 0;
            }, Boolean, { timeout: 5000 });
            ctx.expect(await dom(ctx, `() => Boolean(document.querySelector('[data-name="library-setup-dialog"]'))`)).toBe(true);
            ctx.expect(await ctx.call("settings.get", ["script-library.path"], { dialog: true })).toBe("");
        };
        try {
            await closePendingDialog(ctx);
            await ctx.app.fs.write(`${folder}/file.txt`, "a file, not a folder\n");
            await ctx.app.settings.set("script-library.path", "");
            await ctx.app.window.menuBar.open("script-library");
            await ctx.call("window.screen.click", ['[data-name="menu-bar-content"] [data-name="script-library-setup"]'], { dialog: true });
            await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Link"), { timeout: 5000 });
            await ctx.call("window.screen.click", ['[data-name="library-setup-copy-examples"]'], { dialog: true });
            await link(`${folder}/bad|name`);
            await link(`${folder}/file.txt`);
        } finally {
            await closePendingDialog(ctx);
            await ctx.app.settings.set("script-library.path", previousPath);
            await ctx.app.window.menuBar.close();
            await dismissAlerts(ctx);
        }
    }, { requires: ["windows"] }),
];
