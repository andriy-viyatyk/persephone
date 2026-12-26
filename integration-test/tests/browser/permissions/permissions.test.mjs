import { HTTP_FIXTURE_URL } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";

const permissionsPopover = '[data-type="browser-site-permissions"]';
const permissionsButton = '[data-name="url-site-permissions"]';
const resetButton = '[data-name="site-permissions-reset"]';

async function waitForScreen(ctx, page, selector, state = "visible") {
    await activatePage(ctx, page.id);
    await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(
            `() => { const element = document.querySelector(${JSON.stringify(selector)}); return Boolean(element && element.getClientRects().length); }`,
        ),
        (visible) => state === "visible" ? visible : !visible,
    );
}

async function clickScreen(ctx, page, selector) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.click(selector);
}

const promptBar = '[data-name="browser-permission-prompt"]';

/** Answer only after the load finished: the prompt must outlive `dom-ready`, not merely be clicked before it. */
async function allowPrompt(ctx, page) {
    await waitForScreen(ctx, page, promptBar);
    await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.evaluate("() => document.readyState"),
        (state) => state === "complete",
    );
    await clickScreen(ctx, page, '[data-name="permission-allow"]');
    await page.editor.waitFor({ text: "granted" });
    await waitForScreen(ctx, page, promptBar, "hidden");
}

/**
 * Open a fixture in a throwaway profile, so no saved decision exists, run `body`, and close the page.
 * Not Incognito: `window.screen`, which reaches the prompt bar, is refused while a private page is visible.
 */
async function withFreshPage(ctx, file, body) {
    const profiles = await ctx.app.settings.get("browser-profiles");
    const name = `us2478-${Date.now()}`;
    let page;
    try {
        await ctx.app.settings.set("browser-profiles", [...profiles, { name, color: "Dodger Blue" }]);
        page = await openBrowserPage(ctx, fixturePage(ctx, "permissions", file), { profile: name });
        await body(page);
    } finally {
        await closeBrowserPage(ctx, page);
        try { await ctx.app.settings.set("browser-profiles", profiles); } catch { /* keep the test result */ }
    }
}

async function openPermissions(ctx, page, state) {
    await clickScreen(ctx, page, permissionsButton);
    await waitForScreen(ctx, page, permissionsPopover);
    state.open = true;
}

async function closePermissions(ctx, page, state) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.pressKey("Escape");
    await waitForScreen(ctx, page, permissionsPopover, "hidden");
    state.open = false;
}

async function resetPermissions(ctx, page, state) {
    if (!state.open) await openPermissions(ctx, page, state);
    await clickScreen(ctx, page, resetButton);
}

async function cleanupPermissions(ctx, page, state) {
    if (!page?.id) return;
    try {
        await activatePage(ctx, page.id);
        if (!state.open) {
            await ctx.app.window.screen.click(permissionsButton);
            state.open = true;
        }
        await activatePage(ctx, page.id);
        await ctx.app.window.screen.click(resetButton);
    } catch {
        // Best-effort permission reset must not replace the test result.
    }
    try {
        await activatePage(ctx, page.id);
        await ctx.app.window.screen.pressKey("Escape");
        await waitForScreen(ctx, page, permissionsPopover, "hidden");
        state.open = false;
    } catch {
        // Best-effort popover cleanup must not replace the test result.
    }
}

async function waitForPermissionRow(ctx, page, expected) {
    await activatePage(ctx, page.id);
    return await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(`() => {
            const row = document.querySelector('button[data-name="site-permission-notifications"]');
            const ask = row?.closest('[data-part="permission-row"]')?.querySelector('[data-part="permission-ask"]');
            return {
                checked: row?.getAttribute("aria-checked"),
                askVisible: Boolean(ask && ask.getClientRects().length),
            };
        }`),
        (row) => row.checked === expected.checked && row.askVisible === expected.askVisible,
    );
}

export default [
    test("browser controls are declared and titled icon buttons have snapshot names", async (ctx) => {
        const url = fixturePage(ctx, "permissions", "notifications.html");
        const page = await openBrowserPage(ctx, url);
        try {
            const names = (await page.editor.elements).map((element) => element.name);
            for (const name of ["toolbar-translate", "url-site-permissions", "browser-permission-prompt", "permission-allow", "permission-block", "permission-origin", "site-extension-trust"]) {
                ctx.expect(names).toContain(name);
            }
            const snapshot = await ctx.app.window.screen.snapshot({ interactive: true, root: '[data-name="toolbar-home"]' });
            // The first page opened in the tab is its home URL, so the title is "Go to {url}" (browser.toolbarGoToHome).
            ctx.expect(snapshot).toContain(`button ${JSON.stringify(`Go to ${url}`)}`);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
    test("notification prompt remembers Allow, reports granted, and Reset returns Ask", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "permissions", "notifications.html"));
        const permissionsState = { open: false };
        try {
            await page.editor.waitFor({ selector: "#request-notification" });
            await resetPermissions(ctx, page, permissionsState);
            await closePermissions(ctx, page, permissionsState);

            await page.editor.click("#request-notification");
            await waitForScreen(ctx, page, '[data-name="browser-permission-prompt"]');
            await activatePage(ctx, page.id);
            const origin = await ctx.app.window.screen.evaluate(
                '() => document.querySelector("[data-name=permission-origin]")?.textContent?.trim()',
            );
            ctx.expect(origin).toContain(new URL(HTTP_FIXTURE_URL).host);
            await clickScreen(ctx, page, '[data-name="permission-allow"]');

            await page.editor.waitFor({ text: "granted" });
            ctx.expect(await page.editor.evaluate("() => document.querySelector('#permission-result').textContent.trim()")).toBe("granted");

            await openPermissions(ctx, page, permissionsState);
            ctx.expect(await waitForPermissionRow(ctx, page, { checked: "true", askVisible: false })).toEqual({ checked: "true", askVisible: false });
            await clickScreen(ctx, page, resetButton);
            ctx.expect(await waitForPermissionRow(ctx, page, { checked: "false", askVisible: true })).toEqual({ checked: "false", askVisible: true });
            await closePermissions(ctx, page, permissionsState);
        } finally {
            await cleanupPermissions(ctx, page, permissionsState);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("notification prompt remembers Block, reports denied, and Reset returns Ask", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "permissions", "notifications.html"));
        const permissionsState = { open: false };
        try {
            await page.editor.waitFor({ selector: "#request-notification" });
            await resetPermissions(ctx, page, permissionsState);
            await closePermissions(ctx, page, permissionsState);

            await page.editor.click("#request-notification");
            await waitForScreen(ctx, page, '[data-name="browser-permission-prompt"]');
            await activatePage(ctx, page.id);
            const origin = await ctx.app.window.screen.evaluate(
                '() => document.querySelector("[data-name=permission-origin]")?.textContent?.trim()',
            );
            ctx.expect(origin).toContain(new URL(HTTP_FIXTURE_URL).host);
            await clickScreen(ctx, page, '[data-name="permission-block"]');

            await page.editor.waitFor({ text: "denied" });
            ctx.expect(await page.editor.evaluate("() => document.querySelector('#permission-result').textContent.trim()")).toBe("denied");

            await openPermissions(ctx, page, permissionsState);
            ctx.expect(await waitForPermissionRow(ctx, page, { checked: "false", askVisible: false })).toEqual({ checked: "false", askVisible: false });
            await clickScreen(ctx, page, resetButton);
            ctx.expect(await waitForPermissionRow(ctx, page, { checked: "false", askVisible: true })).toEqual({ checked: "false", askVisible: true });
            await closePermissions(ctx, page, permissionsState);
        } finally {
            await cleanupPermissions(ctx, page, permissionsState);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a request during the first load of a new tab keeps its prompt", async (ctx) => {
        await withFreshPage(ctx, "early-request.html", (page) => allowPrompt(ctx, page));
    }),

    test("a request during a later load keeps its prompt", async (ctx) => {
        await withFreshPage(ctx, "notifications.html", async (page) => {
            await page.editor.waitFor({ selector: "#request-notification" });
            await page.editor.navigate(fixturePage(ctx, "permissions", "early-request.html"));
            await allowPrompt(ctx, page);
        });
    }),

    test("a same-document navigation keeps the prompt", async (ctx) => {
        await withFreshPage(ctx, "prompt-life.html", async (page) => {
            await page.editor.waitFor({ selector: "#request-then-replace" });
            await page.editor.click("#request-then-replace");
            await ctx.waitFor((active) => active.app.pages[page.id].editor.url, (url) => url.includes("replaced"));
            await allowPrompt(ctx, page);
        });
    }),

    test("a new document removes the prompt", async (ctx) => {
        await withFreshPage(ctx, "prompt-life.html", async (page) => {
            await page.editor.waitFor({ selector: "#request" });
            await page.editor.click("#request");
            await waitForScreen(ctx, page, promptBar);
            await page.editor.click("#leave");
            await waitForScreen(ctx, page, promptBar, "hidden");
            await page.editor.waitFor({ selector: "#request-notification" });
        });
    }),

    test("main takes down the prompt of a crashed page", async (ctx) => {
        const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
        try {
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
            await withFreshPage(ctx, "prompt-life.html?crash=us2478", async (page) => {
                await page.editor.waitFor({ selector: "#request" });
                await page.editor.click("#request");
                await waitForScreen(ctx, page, promptBar);
                const crashed = await ctx.app.main.script.execute(`const c = electron.webContents.getAllWebContents()
                    .find((w) => w.getType() === "webview" && w.getURL().includes("crash=us2478"));
                    c.forcefullyCrashRenderer(); return !!c;`);
                ctx.expect(crashed.isError).toBe(false);
                await waitForScreen(ctx, page, promptBar, "hidden");
            });
        } finally {
            if (!scriptsEnabled) {
                try { await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled); } catch { /* keep the test result */ }
            }
        }
    }),

    // US-2587: a download starts a navigation but keeps the document, so its request stays open.
    test("a download link keeps the permission request", async (ctx) => {
        await ctx.app.downloads.clearCompleted();
        try {
            await withFreshPage(ctx, "prompt-life.html", async (page) => {
                await page.editor.waitFor({ selector: "#request" });
                await page.editor.click("#request");
                await waitForScreen(ctx, page, promptBar);
                await page.editor.click("#download");
                await ctx.waitFor(
                    (active) => active.app.downloads.downloads,
                    (items) => items.some((item) => item.filename === "keep.txt" && item.status === "completed"),
                    { message: "the download completes", timeout: 30000 },
                );
                ctx.expect(await page.editor.evaluate("() => document.querySelector('#permission-result').textContent")).toBe("waiting");
                await allowPrompt(ctx, page);
            });
        } finally {
            await ctx.app.downloads.clearCompleted();
        }
    }),

    // Allow changes the app-wide popup limiter state, so this must remain the final test in the module.
    test("blocked popup bar can be dismissed and Allow opens later tabs", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "permissions", "popups.html"));
        try {
            await page.editor.waitFor({ selector: "#burst" });
            await page.editor.waitFor({ selector: "#single" });
            const tabsBeforeBurst = await page.editor.tabs;
            const originTabId = tabsBeforeBurst.find((tab) => tab.active).id;
            const targetCount = (tabs) => tabs.filter((tab) => tab.url?.includes("/browser/permissions/popup-target.html")).length;
            await page.editor.click("#burst");

            try {
                await waitForScreen(ctx, page, '[data-name="popup-blocked-bar"]');
            } catch {
                throw new Error("Blocked pop-ups bar did not appear after the five-window burst.");
            }
            await activatePage(ctx, page.id);
            const blockedMessage = await ctx.app.window.screen.evaluate(
                '() => document.querySelector("[data-name=popup-blocked-bar]")?.textContent?.trim()',
            );
            ctx.expect(blockedMessage.toLowerCase()).toContain("blocked");
            const tabsAfterBurst = await page.editor.tabs;
            ctx.expect(tabsAfterBurst.length - tabsBeforeBurst.length <= 3).toBe(true);

            await clickScreen(ctx, page, '[data-name="popup-dismiss"]');
            await waitForScreen(ctx, page, '[data-name="popup-blocked-bar"]', "hidden");

            // An allowed pop-up becomes the active tab; go back to the fixture tab. A second burst
            // trips the limiter again without depending on the first burst's time window.
            await page.editor.switchTab(originTabId);
            await page.editor.click("#burst");
            await waitForScreen(ctx, page, '[data-name="popup-blocked-bar"]');
            await clickScreen(ctx, page, '[data-name="popup-allow"]');
            await waitForScreen(ctx, page, '[data-name="popup-blocked-bar"]', "hidden");

            // After Allow, a whole burst opens: all five pop-ups become tabs and no bar appears.
            const allowedBefore = targetCount(await page.editor.tabs);
            await page.editor.switchTab(originTabId);
            await page.editor.click("#burst");
            const tabsAfterAllowedBurst = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.tabs,
                (tabs) => targetCount(tabs) >= allowedBefore + 5,
            );
            ctx.expect(targetCount(tabsAfterAllowedBurst)).toBe(allowedBefore + 5);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
];
