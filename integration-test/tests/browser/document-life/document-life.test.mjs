import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { pressLayoutKey, UKRAINIAN } from "../../helpers/layout-keys.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { menuRow } from "../../helpers/ui-parts.mjs";
import { activatePage, closeBrowserPage, openBrowserPage } from "../helpers.mjs";

// US-2587: a tab's per-document state ends when its document is gone, not when a navigation starts.

const ACTION = "us2587-run";
const DOWNLOAD_NAME = "us2587-keep.txt";

const PAGE = `<!doctype html><title>US-2587 page</title><body><h1 id="heading">US-2587 ready</h1>
<a id="download" href="/file">download</a> <a id="nothing" href="/204">nothing</a> <a id="broken" href="/broken">broken</a>
<p>needle one, needle two, needle three</p></body>`;

async function startServer() {
    const hits = [];
    let broken = true;
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        hits.push(request.url);
        if (url.pathname === "/broken" && broken) { request.socket.destroy(); return; }
        if (url.pathname === "/204") { response.writeHead(204).end(); return; }
        if (url.pathname === "/file") {
            response.writeHead(200, {
                "content-type": "application/octet-stream",
                "content-disposition": `attachment; filename="${DOWNLOAD_NAME}"`,
            });
            response.end("US-2587 download\n");
            return;
        }
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        response.end(PAGE);
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const host = `127.0.0.1:${server.address().port}`;
    return {
        host,
        url: (marker) => `http://${host}/page?m=${marker}`,
        /** Lets `/broken` answer from now on. */
        repair: () => { broken = false; },
        count: (path) => hits.filter((hit) => hit === path).length,
        close: () => new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

/** A server and a page on it; both are closed after `body`. */
async function withPage(ctx, marker, body) {
    const server = await startServer();
    let page;
    try {
        page = await openBrowserPage(ctx, server.url(marker));
        await page.editor.waitFor({ selector: "#heading" });
        await body(page, server);
    } finally {
        await closeBrowserPage(ctx, page);
        await server.close();
    }
}

async function attachAction(ctx, page, server) {
    const attached = await page.editor.attachTestExtension({
        host: server.host,
        source: `window.__persephoneSiteRuntime.setActions([{ id: '${ACTION}', label: 'US-2587 action', run: () => ({ kind: 'message', text: 'action ran' }) }]);`,
    });
    ctx.expect(attached.targets[0].status).toBe("injected");
    await waitForActions(ctx, page, (actions) => actions.some((action) => action.id === ACTION), "the action is published");
}

function waitForActions(ctx, page, predicate, message) {
    return ctx.waitFor((active) => active.app.pages[page.id].editor.siteActions, predicate, { message, timeout: 10000 });
}

async function expectActionKept(ctx, page) {
    ctx.expect((await page.editor.siteActions).map((action) => action.id)).toEqual([ACTION]);
    ctx.expect(await page.editor.runSiteAction(ACTION)).toEqual({ status: "message", text: "action ran" });
}

async function crash(ctx, marker) {
    ctx.expect(await inMain(ctx, `const guest = electron.webContents.getAllWebContents()
        .find((contents) => contents.getType() === "webview" && contents.getURL().includes(${JSON.stringify(`m=${marker}`)}));
        if (!guest) return false;
        return new Promise((resolve) => {
            guest.once("render-process-gone", () => resolve(true));
            guest.forcefullyCrashRenderer();
        });`)).toBe(true);
}

const slot = (page) => `[data-page-id="${page.id}"]`;

function screenCount(ctx, selector) {
    return ctx.app.window.screen.count(selector);
}

async function waitForCount(ctx, selector, expected, message) {
    await ctx.waitFor((active) => screenCount(active, selector), (count) => count === expected, { message, timeout: 8000 });
}

async function waitForHeading(ctx, page) {
    await ctx.waitFor(
        (active) => active.app.withOptions({ timeout: 5000 }).pages[page.id].editor
            .evaluate("document.querySelector('#heading')?.textContent ?? ''"),
        (text) => text === "US-2587 ready",
        { message: "the page is back", timeout: 20000, retryErrors: true },
    );
}

async function searchNeedle(ctx, page) {
    await activatePage(ctx, page.id);
    await pressLayoutKey(ctx, `${slot(page)} [data-name="toolbar-home"]`, "KeyF", UKRAINIAN.KeyF);
    await waitForCount(ctx, `${slot(page)} [data-name="find-bar"]`, 1, "the find bar opens");
    await ctx.app.window.screen.type(`${slot(page)} [data-name="find-input"] input`, "needle");
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(
            `() => document.querySelector(${JSON.stringify(`${slot(page)} [data-name="find-match-counter"]`)})?.textContent ?? ""`),
        // Which match is current depends on how the keystrokes reach the search; the total is what matters.
        (text) => /^[1-3] of 3$/.test(text),
        { message: "the find counter shows the three matches", timeout: 8000 },
    );
}

export default [
    test("a download link and a 204 keep the site's actions", async (ctx) => {
        await ctx.app.downloads.clearCompleted();
        try {
            await withPage(ctx, "keep", async (page, server) => {
                await attachAction(ctx, page, server);
                await page.editor.click("#download");
                await ctx.waitFor(
                    (active) => active.app.downloads.downloads,
                    (items) => items.some((item) => item.filename === DOWNLOAD_NAME && item.status === "completed"),
                    { message: "the download completes", timeout: 30000 },
                );
                await expectActionKept(ctx, page);

                await page.editor.click("#nothing");
                await ctx.waitFor(() => server.count("/204"), (count) => count > 0, { message: "the 204 address is asked" });
                await ctx.waitFor((active) => active.app.pages[page.id].editor.tabs, (tabs) => !tabs[0].loading);
                await expectActionKept(ctx, page);
            });
        } finally {
            await ctx.app.downloads.clearCompleted();
        }
    }),

    test("a failed load ends the site's actions", async (ctx) => {
        await withPage(ctx, "broken", async (page, server) => {
            await attachAction(ctx, page, server);
            await page.editor.click("#broken");
            await ctx.waitFor(() => server.count("/broken"), (count) => count > 0);
            await waitForActions(ctx, page, (actions) => actions.length === 0, "the error page has no actions");
            await ctx.waitFor((active) => active.app.pages[page.id].editor.tabs, (tabs) => !tabs[0].loading);

            // The same address again, as typed after the server is back.
            server.repair();
            await page.editor.navigate(`http://${server.host}/broken`);
            await waitForHeading(ctx, page);
        });
    }),

    test("a crashed page says so, refuses reads, and Reload brings it back", async (ctx) => {
        await withPage(ctx, "crash-reload", async (page, server) => {
            await attachAction(ctx, page, server);
            await activatePage(ctx, page.id);
            await crash(ctx, "crash-reload");

            const panel = `${slot(page)} [data-name="browser-page-crashed"]`;
            await waitForCount(ctx, panel, 1, "the crashed page shows its panel");
            await waitForActions(ctx, page, (actions) => actions.length === 0, "a crashed page has no actions");
            const read = await ctx.app.withOptions({ timeout: 10000 }).pages[page.id].editor.evaluate("1")
                .then(() => "answered", (error) => error.message);
            ctx.expect(read).toContain("crashed");

            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click(`${slot(page)} [data-name="toolbar-more"]`);
            await ctx.app.window.screen.waitFor({ selector: '[data-name="page-menu"]' });
            ctx.expect(await ctx.app.window.screen.evaluate(
                `() => document.querySelector('[data-name="page-menu"] ${menuRow("view-actual-dom")}')?.getAttribute("aria-disabled")`,
            )).toBe("true");
            await ctx.app.window.screen.pressKey("Escape");

            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click(`${slot(page)} [data-name="browser-page-crashed-reload"]`);
            await waitForHeading(ctx, page);
            await waitForCount(ctx, panel, 0, "the panel is gone");
            ctx.expect(await page.editor.evaluate("1 + 1")).toBe(2);
            await waitForActions(ctx, page, (actions) => actions.some((action) => action.id === ACTION), "the new document has the action");
        });
    }),

    test("an agent's navigate and reload recover a crashed page", async (ctx) => {
        await withPage(ctx, "crash-agent", async (page, server) => {
            const url = server.url("crash-agent");
            await crash(ctx, "crash-agent");
            const loads = server.count("/page?m=crash-agent");
            const navigation = ctx.app.withOptions({ timeout: 15000 }).pages[page.id].editor.navigate(url)
                .then(() => undefined, (error) => error.message);
            await ctx.waitFor(() => server.count("/page?m=crash-agent"), (count) => count > loads,
                { message: "navigate to the same address loads the crashed page again", timeout: 10000 });
            ctx.expect(await navigation).toBe(undefined);
            await waitForHeading(ctx, page);

            await crash(ctx, "crash-agent");
            const reloaded = await ctx.app.withOptions({ timeout: 20000 }).pages[page.id].editor.reload();
            ctx.expect(reloaded.status).toBe(200);
            await waitForHeading(ctx, page);
        });
    }),

    test("the find bar closes when another tab is shown", async (ctx) => {
        await withPage(ctx, "find", async (page, server) => {
            const bar = `${slot(page)} [data-name="find-bar"]`;
            const firstTab = (await page.editor.activeTab).id;
            await searchNeedle(ctx, page);
            // An address that answers 204 never commits, so only the change of the shown tab can close the bar.
            await page.editor.addTab(`http://${server.host}/204`);
            await waitForCount(ctx, bar, 0, "a new tab closes the find bar");

            await page.editor.switchTab(firstTab);
            await searchNeedle(ctx, page);
            await page.editor.closeTab();
            await waitForCount(ctx, bar, 0, "closing the tab closes the find bar");
        });
    }),

    test("the find counter works in a restored tab", async (ctx) => {
        await withPage(ctx, "restored", async (page, server) => {
            await page.editor.addTab(server.url("restored-second"));
            await ctx.waitFor((active) => active.app.pages[page.id].editor.tabs,
                (tabs) => tabs.length === 2 && tabs.every((tab) => !tab.loading && tab.title));

            await ctx.restartApp();
            await activatePage(ctx, page.id);
            // Tab ids are new after a restart. The second tab was the active one, so only its view exists.
            const tabs = await ctx.waitFor((active) => active.app.pages[page.id].editor.tabs,
                (items) => items.length === 2 && items.some((tab) => tab.active && tab.url.includes("restored-second")));
            // An agent's read of a background tab builds its view while another tab is shown.
            const hidden = tabs.find((tab) => !tab.active).id;
            ctx.expect(await page.editor.evaluate("document.querySelector('#heading').textContent", { tabId: hidden })).toBe("US-2587 ready");
            await page.editor.switchTab(hidden);
            await waitForHeading(ctx, page);
            await searchNeedle(ctx, page);
        });
    }, { requires: ["launch"] }),
];
