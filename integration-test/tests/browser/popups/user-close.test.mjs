// What the user can do with a popup window: close it with the title-bar X, and allow a blocked one.
import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { closeWindowByTitle, mainProcessId, pressBoxButton } from "../../helpers/native-box.mjs";
import { activatePage, closeBrowserPage, openBrowserPage } from "../helpers.mjs";

export const alone = "native-dialog";

const GUARDED_TITLE = "US-2482 Guarded";
const BOX_TITLE = "Unsaved changes";
const POPUP_RATE_WINDOW_MS = 2100;
let lastPopupOpenedAt = 0;

const PAGES = {
    "/parent": `<title>US-2482 Parent</title><button id="open" onclick="window.open('/popup','_blank','width=640,height=520')">Open popup</button>`,
    "/popup": `<title>US-2482 Popup</title><button id="action">Run</button>`,
    "/leaf": `<title>US-2482 Leaf</title>Leaf`,
};

async function startServer() {
    const server = createServer((request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html>${PAGES[new URL(request.url, "http://127.0.0.1").pathname] ?? ""}`);
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections?.();
        }),
    };
}

const popupsOf = (ctx, page) => ctx.app.pages[page.id].editor.popups;

const waitForNoPopups = (ctx, page) => ctx.waitFor((active) => active.app.pages[page.id].editor.popups,
    (items) => items.length === 0, { timeout: 10000 });

/** Opens the parent page and its popup, and closes the tab (with any popup and box) afterwards. */
async function withPopup(ctx, run) {
    const server = await startServer();
    let page;
    try {
        page = await openBrowserPage(ctx, `${server.url}/parent`);
        const readyAt = lastPopupOpenedAt + POPUP_RATE_WINDOW_MS;
        await ctx.waitFor(() => Date.now() >= readyAt, Boolean);
        await page.editor.click("#open");
        const popups = await ctx.waitFor((active) => active.app.pages[page.id].editor.popups,
            (items) => items.some((item) => item.url.endsWith("/popup") && !item.loading), { timeout: 10000 });
        lastPopupOpenedAt = Date.now();
        await run(page, popups.find((item) => item.url.endsWith("/popup")));
    } finally {
        await closeBrowserPage(ctx, page);
        await server.close();
    }
}

/** Gives the popup a `beforeunload` handler and the user gesture Chromium needs to honour it. */
async function arm(page, popup) {
    await page.editor.evaluate(`document.title = '${GUARDED_TITLE}'; window.onbeforeunload = (e) => { e.preventDefault(); return 'x'; }; 1`, { tabId: popup.id });
    await page.editor.click("#action", { tabId: popup.id });
}

const options = { requires: ["windows", "launch"] };

export default [
    test("Leave closes a popup whose page guards unload", async (ctx) => {
        const processId = await mainProcessId(ctx);
        await withPopup(ctx, async (page, popup) => {
            await arm(page, popup);
            await closeWindowByTitle(GUARDED_TITLE, processId);
            await pressBoxButton(BOX_TITLE, processId, "first");
            await waitForNoPopups(ctx, page);
        });
    }, options),

    test("Cancel keeps a guarded popup and the next X closes it", async (ctx) => {
        const processId = await mainProcessId(ctx);
        await withPopup(ctx, async (page, popup) => {
            await arm(page, popup);
            await closeWindowByTitle(GUARDED_TITLE, processId);
            await pressBoxButton(BOX_TITLE, processId, "second");
            ctx.expect((await popupsOf(ctx, page)).some((item) => item.id === popup.id)).toBe(true);
            ctx.expect(await page.editor.evaluate("1", { tabId: popup.id })).toBe(1);
            await closeWindowByTitle(GUARDED_TITLE, processId);
            await waitForNoPopups(ctx, page);
        });
    }, options),

    test("closing the tab of a guarded popup asks nothing", async (ctx) => {
        await withPopup(ctx, async (page, popup) => {
            await arm(page, popup);
            await page.editor.closeTab(popup.openerId);
            await waitForNoPopups(ctx, page);
        });
    }, options),

    test("Allow works for a popup that was refused inside a popup", async (ctx) => {
        await withPopup(ctx, async (page, popup) => {
            const openLeaf = () => page.editor.evaluate(
                "window.open('/leaf', 'a', 'width=520,height=420'); 1", { tabId: popup.id });
            await openLeaf();
            await ctx.waitFor((active) => active.callText("window.screen.snapshot", [{ maxChars: 12000 }]),
                (screen) => screen.includes("blocked on this page"), { timeout: 10000 });
            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="popup-allow"]');
            await openLeaf();
            await ctx.waitFor((active) => active.app.pages[page.id].editor.popups,
                (items) => items.some((item) => item.url.endsWith("/leaf") && item.openerId === popup.id), { timeout: 10000 });
        });
    }),
];
