import { test } from "../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";

const URL_INPUT = '[data-name="url-input"] input';
const START_URL = (ctx) => fixturePage(ctx, "navigation", "start.html");

// Answers locally, with no DNS lookup, so no typed address or search reaches a public network.
const STUB_PAGE = { status: 200, contentType: "text/html", body: '<link rel="icon" href="data:,">ok' };

async function typeAddress(ctx, page, text) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.click(URL_INPUT);
    await ctx.app.window.screen.clear(URL_INPUT);
    await ctx.app.window.screen.type(URL_INPUT, text);
    await ctx.app.window.screen.pressKey("Enter");
}

async function expectUrl(ctx, page, text, expected) {
    await typeAddress(ctx, page, text);
    await waitForAddress(ctx, page, text, expected);
}

async function waitForAddress(ctx, page, text, expected) {
    const href = new URL(expected).href;
    let last;
    try {
        await ctx.waitFor(
            (activeContext) => activeContext.app.pages[page.id].editor.url,
            (value) => { last = value; return value === href; },
            { timeout: 5000 },
        );
    } catch {
        throw new Error(`Typed "${text}": expected ${href}, got ${last}`);
    }
}

function suggestionRows(ctx) {
    return ctx.app.window.screen.evaluate(
        "() => Array.from(document.querySelectorAll('[data-name=\"url-suggestions\"] [role=\"option\"]')).filter((row) => row.offsetParent !== null).map((row) => row.textContent.trim())",
    );
}

/** Presses a key where the focus is: a click or `type` with a selector would give the field the focus anew. */
async function waitForTypedRow(ctx, key, row) {
    await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(`() => document.activeElement === document.querySelector('${URL_INPUT}')`),
        Boolean,
    );
    await ctx.app.window.screen.pressKey(key);
    await ctx.waitFor(suggestionRows, (rows) => rows.includes(row));
}

/** The search-query rows: what the URL bar lists once its field was edited to empty. */
async function searchHistoryRows(ctx, page) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.click(URL_INPUT);
    await ctx.app.window.screen.clear(URL_INPUT);
    return ctx.waitFor(suggestionRows, (rows) => rows.length > 0);
}

async function closeRoutedPage(ctx, page) {
    if (!page) return;
    try {
        await activatePage(ctx, page.id);
        await ctx.app.window.screen.pressKey("Escape");
    } catch { /* Suggestions may already be closed. */ }
    try { await page.editor.unrouteAll(); } catch { /* Cleanup must not hide the test's own error. */ }
    await closeBrowserPage(ctx, page);
}

export default [
    test("typing opens the suggestions in a new tab and after Escape", async (ctx) => {
        let page;
        try {
            page = await openBrowserPage(ctx, START_URL(ctx));
            await page.editor.route({ regex: "^https?://" }, STUB_PAGE);
            await typeAddress(ctx, page, "seed 2709");
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.url,
                (value) => value.includes("q=seed%202709"),
            );

            await ctx.app.window.screen.click('[data-name="browser-tabs-root"] [data-name="add-tab"]', { position: { x: 12, y: 12 } }); // a narrow list cuts off its end
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.url,
                (value) => value === "about:blank",
            );
            // The blank page reports its address a moment after the field got the focus, which closes the list.
            await new Promise((resolve) => { setTimeout(resolve, 700); });
            await waitForTypedRow(ctx, "s", "seed 2709");

            await ctx.app.window.screen.pressKey("Escape");
            await ctx.waitFor(suggestionRows, (rows) => rows.length === 0);
            await waitForTypedRow(ctx, "e", "seed 2709");

            await ctx.app.window.screen.pressKey("#");
            await ctx.waitFor(suggestionRows, (rows) => rows.length === 0);
        } finally {
            await closeRoutedPage(ctx, page);
        }
    }),

    test("localhost with a port typed in the URL bar opens the local page", async (ctx) => {
        let page;
        try {
            page = await openBrowserPage(ctx, START_URL(ctx));
            // Only HTTPS is stubbed, so the loopback fixture server answers over HTTP.
            await page.editor.route({ regex: "^https://" }, STUB_PAGE);
            const typed = `localhost:${new URL(START_URL(ctx)).port}/echo`;
            await expectUrl(ctx, page, typed, `http://${typed}`);

            const rows = await searchHistoryRows(ctx, page);
            ctx.expect(rows).toContain("localhost");
            ctx.expect(rows.includes(typed)).toBe(false);
        } finally {
            await closeRoutedPage(ctx, page);
        }
    }),

    test("host and port forms open as addresses and searches stay searches", async (ctx) => {
        const previousEngine = await ctx.app.settings.get("browser-search-engine");
        let page;
        try {
            await ctx.app.settings.set("browser-search-engine", "google");
            page = await openBrowserPage(ctx, START_URL(ctx));
            await page.editor.route({ regex: "^https?://" }, STUB_PAGE);

            for (const text of [
                "localhost", "localhost:3000", "localhost?x=1", "[::1]:3000", "127.0.0.1:8080",
                "app.localhost:3000", "myserver:8080", "myserver:8080/path",
            ]) {
                await expectUrl(ctx, page, text, `http://${text}`);
            }
            for (const text of ["myserver:443", "192.168.1.5:8006"]) {
                await expectUrl(ctx, page, text, `https://${text}`);
            }
            // A scheme name is not a host name, so the last two keep their earlier handling too.
            for (const text of ["python:3", "tel:911", "ratio 4:3", "myserver:99999", "tel:5551", "javascript:80/x"]) {
                await expectUrl(ctx, page, text, `https://www.google.com/search?q=${encodeURIComponent(text)}`);
            }
            const requests = await page.editor.networkRequests();
            ctx.expect(requests.some((request) => request.statusLine === "HTTP/1.1 200 (routed)")).toBe(true);
        } finally {
            await closeRoutedPage(ctx, page);
            await ctx.app.settings.set("browser-search-engine", previousEngine);
        }
    }),

    test("a local address typed in an Incognito page stays out of search history", async (ctx) => {
        let privatePage;
        let page;
        try {
            privatePage = await openBrowserPage(ctx, START_URL(ctx), { incognito: true });
            await privatePage.editor.route({ regex: "^https?://" }, STUB_PAGE);
            const typed = "myserver:8080/private-2455";
            // `navigate` takes the URL bar's path, without input into the app window.
            await privatePage.editor.navigate(typed);
            await waitForAddress(ctx, privatePage, typed, `http://${typed}`);

            // A search in a normal page gives the history a row, which proves the list was read.
            page = await openBrowserPage(ctx, START_URL(ctx));
            await page.editor.route({ regex: "^https://" }, STUB_PAGE);
            await typeAddress(ctx, page, "seed 2455");
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.url,
                (value) => value.includes("q=seed%202455"),
            );
            const rows = await searchHistoryRows(ctx, page);
            ctx.expect(rows).toContain("seed 2455");
            ctx.expect(rows.some((row) => row.includes("private-2455"))).toBe(false);
        } finally {
            await closeRoutedPage(ctx, page);
            try { await privatePage?.editor.unrouteAll(); } catch { /* Cleanup must not hide the test's own error. */ }
            await closeBrowserPage(ctx, privatePage);
        }
    }),
];
