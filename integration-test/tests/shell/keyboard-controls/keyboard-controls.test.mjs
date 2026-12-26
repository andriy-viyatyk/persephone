// US-2624: a checkbox is reached and toggled with the keyboard, a button shows where the keyboard is, and a paste
// into a text field can be undone. Keys are pressed with no `target`, the way a user presses them.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, closeShellPage, waitForDialog } from "../../helpers/shell-helpers.mjs";

const SETTINGS_PAGE = "settings-page";
const CHECKBOX = '[data-name="library-setup-copy-examples"]';
const OPEN_URL = '[data-name="open-url-input"]';

/** Evaluate a page function while a dialog may be open. */
const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });
const waitDom = (ctx, fn, predicate = Boolean, message) => ctx.waitFor(() => dom(ctx, fn), predicate, { timeout: 5000, message });
const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;

const activeState = (ctx) => dom(ctx, `() => {
    const active = document.activeElement;
    const style = getComputedStyle(active);
    return {
        name: active.getAttribute('data-name') ?? '',
        type: active.getAttribute('data-type') ?? '',
        role: active.getAttribute('role') ?? '',
        checked: active.getAttribute('aria-checked'),
        dataChecked: active.getAttribute('data-checked'),
        outline: style.outlineStyle,
        offset: style.outlineOffset,
    };
}`);

/** Focus the tab stop before `selector` and press Tab; true when the keyboard arrives. */
async function tabTo(ctx, selector) {
    await waitDom(ctx, `() => Boolean(${query(selector)})`);
    await dom(ctx, `() => {
        const target = ${query(selector)};
        target.scrollIntoView({ block: 'center' });
        const stops = Array.from(document.querySelectorAll('button, input, textarea, select, a[href], [tabindex], [contenteditable="plaintext-only"]'))
            .filter((element) => element !== target && element.tabIndex >= 0 && !element.disabled && element.getClientRects().length);
        const before = stops.filter((element) => element.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
        before[before.length - 1].focus();
        return true;
    }`);
    await press(ctx, "Tab");
    return dom(ctx, `() => document.activeElement === ${query(selector)}`);
}

async function withSettings(ctx, body) {
    const existed = (await ctx.app.pages.all).some((page) => page.id === SETTINGS_PAGE);
    try {
        await closePendingDialog(ctx);
        await ctx.app.pages.showSettingsPage();
        await waitDom(ctx, `() => Boolean(${query('[data-name="settings-section-file-search"]')})`);
        await body();
    } finally {
        await closePendingDialog(ctx);
        if (!existed) await closeShellPage(ctx, SETTINGS_PAGE);
    }
}

async function withSetupDialog(ctx, body) {
    const previousPath = await ctx.app.settings.get("script-library.path");
    try {
        await closePendingDialog(ctx);
        await ctx.app.settings.set("script-library.path", "");
        await ctx.app.window.menuBar.open("script-library");
        // The dialog can open before the click has answered.
        await ctx.call("window.screen.click", ['[data-name="menu-bar-content"] [data-name="script-library-setup"]'], { dialog: true });
        await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Link"), { timeout: 5000 });
        await waitDom(ctx, `() => Boolean(document.activeElement?.closest('[data-name="library-setup-folder"]'))`);
        await body();
    } finally {
        await closePendingDialog(ctx);
        await ctx.app.settings.set("script-library.path", previousPath);
        await ctx.app.window.menuBar.close();
    }
}

async function withOpenUrl(ctx, body) {
    try {
        await closePendingDialog(ctx);
        await press(ctx, "Control+O");
        await waitForDialog(ctx, "dialogs[0].title", (title) => title === "Open", { timeout: 5000 });
        await waitDom(ctx, `() => document.activeElement === ${query(OPEN_URL)}`);
        await body();
    } finally {
        await closePendingDialog(ctx);
    }
}

/** A paste event as the browser sends it. It runs the app's handler, not the browser's own paste. */
const paste = (ctx, text) => dom(ctx, `() => {
    const data = new DataTransfer();
    data.setData('text/plain', ${JSON.stringify(text)});
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
}`);

const fieldText = (ctx) => dom(ctx, "() => document.activeElement.textContent");
const placeholder = (ctx) => dom(ctx, `() => getComputedStyle(${query(OPEN_URL)}, '::before').content`);

export default [
    test("US-2624: Tab reaches a dialog checkbox and Space toggles it once", async (ctx) => {
        await withSetupDialog(ctx, async () => {
            await press(ctx, "Tab");
            await press(ctx, "Tab");
            const before = await activeState(ctx);
            ctx.expect(before.name).toBe("library-setup-copy-examples");
            ctx.expect(before.role).toBe("checkbox");
            ctx.expect(before.outline).toBe("solid");
            const flipped = before.checked === "true" ? "false" : "true";
            await press(ctx, "Space");
            const after = await activeState(ctx);
            ctx.expect([after.checked, after.dataChecked]).toEqual([flipped, flipped]);
            await press(ctx, "Space");
            ctx.expect((await activeState(ctx)).checked).toBe(before.checked);
        });
    }),

    test("US-2624: Space on a settings checkbox does not scroll and a held Space changes it once", async (ctx) => {
        const selector = '[data-name="microphone.clean"] [data-type="checkbox"]';
        const clean = await ctx.app.settings.get("microphone.clean");
        const scrollTop = () => dom(ctx, `() => ${query('[data-name="settings-panels"]')}.scrollTop`);
        await withSettings(ctx, async () => {
            try {
                ctx.expect(await tabTo(ctx, selector)).toBe(true);
                const before = await scrollTop();
                await press(ctx, "Space");
                await ctx.waitFor(() => ctx.app.settings.get("microphone.clean"), (value) => value === !clean, { timeout: 5000 });
                const prevented = await dom(ctx, `() => {
                    const event = new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true });
                    document.activeElement.dispatchEvent(event);
                    return event.defaultPrevented;
                }`);
                ctx.expect(prevented).toBe(true);
                ctx.expect(await ctx.app.settings.get("microphone.clean")).toBe(!clean);
                ctx.expect(await scrollTop()).toBe(before);
            } finally {
                await ctx.app.settings.set("microphone.clean", clean);
            }
        });
    }),

    test("US-2624: A snapshot lists a checkbox with its name and state", async (ctx) => {
        await withSetupDialog(ctx, async () => {
            const label = await dom(ctx, `() => ${query(CHECKBOX)}.textContent.trim()`);
            const snapshot = await ctx.callText("window.screen.snapshot", [], { dialog: true, maxLength: 200000 });
            ctx.expect(snapshot).toContain(`checkbox "${label}"`);
            ctx.expect(typeof await ctx.call("window.screen.isChecked", [CHECKBOX], { dialog: true })).toBe("boolean");
        });
    }),

    test("US-2624: Space on the notch checkbox keeps the keyboard on it", async (ctx) => {
        const selector = '[data-name="microphone.notches"] [data-type="checkbox"]';
        const notches = await ctx.app.settings.get("microphone.notches");
        await withSettings(ctx, async () => {
            try {
                ctx.expect(await tabTo(ctx, selector)).toBe(true);
                const before = (await activeState(ctx)).checked;
                await press(ctx, "Space");
                const after = await ctx.waitFor(() => activeState(ctx), (state) => state.type === "checkbox" && state.checked !== before, { timeout: 5000 });
                ctx.expect(await dom(ctx, `() => document.activeElement === ${query(selector)}`)).toBe(true);
                ctx.expect(after.outline).toBe("solid");
            } finally {
                await ctx.app.settings.set("microphone.notches", notches);
            }
        });
    }, { requires: ["launch"] }),

    test("US-2624: Tab to a button draws a ring that changes no size", async (ctx) => {
        const selector = '[data-name="settings-section-script-library"] [data-type="button"]';
        const rect = () => dom(ctx, `() => { const r = ${query(selector)}.getBoundingClientRect(); return [r.width, r.height, r.x]; }`);
        await withSettings(ctx, async () => {
            await dom(ctx, `() => { ${query(selector)}.scrollIntoView({ block: 'center' }); return true; }`);
            const before = await rect();
            ctx.expect(await tabTo(ctx, selector)).toBe(true);
            const state = await activeState(ctx);
            // The computed offset is snapped to device pixels (-1.6px at 125 %): only its direction is fixed.
            ctx.expect([state.outline, state.offset.startsWith("-")]).toEqual(["solid", true]);
            ctx.expect(await rect()).toEqual(before);
        });
    }),

    test("US-2624: The close button of a dialog shows the keyboard focus", async (ctx) => {
        await withOpenUrl(ctx, async () => {
            await press(ctx, "Shift+Tab");
            const state = await activeState(ctx);
            ctx.expect(state.type).toBe("icon-button");
            ctx.expect(state.outline).toBe("solid");
        });
    }),

    test("US-2624: A dialog opened and closed with the mouse leaves no ring on its button", async (ctx) => {
        const selector = '[data-name="settings-section-script-library"] [data-type="button"]';
        const onButton = `() => document.activeElement === ${query(selector)} && !document.querySelector('[data-type="dialog"]')`;
        const previousPath = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.settings.set("script-library.path", "");
            await withSettings(ctx, async () => {
                await dom(ctx, `() => { ${query(selector)}.scrollIntoView({ block: 'center' }); return true; }`);
                await click(ctx, selector);
                await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Link"), { timeout: 5000 });
                await click(ctx, '[data-name="library-setup-cancel"]');
                await waitDom(ctx, onButton);
                ctx.expect((await activeState(ctx)).outline).toBe("none");
                await press(ctx, "Escape");
                ctx.expect((await activeState(ctx)).outline).toBe("solid");
            });
        } finally {
            await ctx.app.settings.set("script-library.path", previousPath);
        }
    }),

    test("US-2624: A paste into a single-line field drops line breaks and Ctrl+Z takes it back", async (ctx) => {
        const selector = '[data-name="settings-section-file-search"] [data-type="textarea"][aria-label="Search extensions"]';
        const extensions = await ctx.app.settings.get("search-extensions");
        await withSettings(ctx, async () => {
            try {
                await waitDom(ctx, `() => Boolean(${query(selector)}?.textContent)`);
                await dom(ctx, `() => {
                    const field = ${query(selector)};
                    field.scrollIntoView({ block: 'center' });
                    field.focus();
                    const selection = getSelection();
                    selection.selectAllChildren(field);
                    selection.collapseToEnd();
                    return true;
                }`);
                const original = await fieldText(ctx);
                await paste(ctx, "one\r\ntwo");
                ctx.expect(await fieldText(ctx)).toBe(`${original}onetwo`);
                await press(ctx, "Control+z");
                ctx.expect(await fieldText(ctx)).toBe(original);
                await press(ctx, "Control+a");
                await press(ctx, "Backspace");
                ctx.expect(await fieldText(ctx)).toBe("");
                await press(ctx, "Control+z");
                ctx.expect(await fieldText(ctx)).toBe(original);
            } finally {
                await dom(ctx, "() => { document.activeElement.blur(); return true; }");
                await ctx.app.settings.set("search-extensions", extensions);
            }
        });
    }),

    test("US-2624: A multi-line field leaves a paste to the browser", async (ctx) => {
        await withOpenUrl(ctx, async () => {
            await press(ctx, "x");
            ctx.expect(await paste(ctx, "pasted")).toBe(false);
            ctx.expect(await fieldText(ctx)).toBe("x");
        });
    }),

    test("US-2624: The placeholder comes back when a field is emptied by hand", async (ctx) => {
        await withOpenUrl(ctx, async () => {
            const empty = await placeholder(ctx);
            ctx.expect(empty).toContain("URL");
            await press(ctx, "x");
            ctx.expect(await placeholder(ctx)).toBe("none");
            await press(ctx, "Backspace");
            ctx.expect(await placeholder(ctx)).toBe(empty);
            // The caret stays at the start of the field, not behind the placeholder.
            const caretOffset = await dom(ctx, `() => {
                const field = ${query(OPEN_URL)};
                const line = field.querySelector('br');
                return line ? line.getBoundingClientRect().x - field.getBoundingClientRect().x : 0;
            }`);
            ctx.expect(caretOffset < 20).toBe(true);
            await press(ctx, "Enter");
            ctx.expect(await placeholder(ctx)).toBe("none");
            await press(ctx, "Backspace");
            ctx.expect(await placeholder(ctx)).toBe(empty);
        });
    }),
];
