// A private session (Tor or Incognito partition) ends with its page or window, and a Tor page reaches the own
// machine only through Tor (US-2479). Every server is a loopback fake; main.script holds the old session.
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { activatePage, openBrowserPage } from "../helpers.mjs";
import { moveToNewWindow } from "../../core/documents/helpers.mjs";
import { installFakeTor, startFakeSocks, startRecordingServer } from "../tor/fake-tor.mjs";

const MARKER = "us2479-marker";
const HELD = "globalThis.__us2479";

async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}

/** `/page` sets a cookie and loads the machine's own address twice; every other path is an empty answer. */
function pageHandler(state) {
    return (request, response) => {
        const url = new URL(request.url, "http://localhost");
        if (url.pathname !== "/page") {
            response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
            response.end("ok");
            return;
        }
        response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "set-cookie": "us2479=1; Max-Age=3600",
            "cache-control": "no-store",
        });
        response.end(`<!doctype html><title>US-2479</title><body>${MARKER}
            <img src="http://127.0.0.1:${state.directPort}/a"><img src="http://localhost:${state.directPort}/b"></body>`);
    };
}

/** Run `body` with scripting on, a recording direct server, and `finally` cleanup of the held session and windows. */
async function withServers(ctx, body) {
    const state = { directPort: 0 };
    const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
    const direct = await startRecordingServer(pageHandler(state));
    state.directPort = direct.port;
    const owned = { pages: [], windows: new Set() };
    try {
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
        const pageUrl = `http://127.0.0.1:${direct.port}/page?m=${MARKER}`;
        await body({ state, direct, pageUrl, owned });
    } finally {
        for (const index of owned.windows) {
            try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* already closed */ }
        }
        await closeOwnedPages(ctx, owned.pages);
        try { await ctx.app.main.script.execute(`delete ${HELD}; return true;`); } catch { /* cleanup */ }
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled);
        await direct.close();
    }
}

async function waitForTorIdle(ctx) {
    await ctx.waitFor("main.tor.status",
        (status) => !status.running && !status.pending && status.activePartitions.length === 0, { timeout: 15000 });
}

/** A Tor page on the fake Tor and SOCKS proxy. The daemon is gone before the settings are restored. */
async function withTor(ctx, body) {
    await withServers(ctx, async (servers) => {
        const socks = await startFakeSocks(pageHandler(servers.state));
        let tor;
        try {
            await waitForTorIdle(ctx);
            tor = await installFakeTor(ctx, socks.port);
            await body({ ...servers, socks });
        } finally {
            try {
                // Closing the pages (and their windows) stops the fake daemon.
                for (const index of servers.owned.windows) {
                    try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* already closed */ }
                }
                servers.owned.windows.clear();
                await closeOwnedPages(ctx, servers.owned.pages);
                await waitForTorIdle(ctx);
            } finally {
                try { await tor?.restore(); } finally { await socks.close(); }
            }
        }
    });
}

async function openTorPage(ctx, url, owned) {
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.pages.showBrowserPage({ tor: true, url });
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id) && item.editor === "browser-view"), { timeout: 15000 });
    const id = pages.find((item) => !known.has(item.id) && item.editor === "browser-view").id;
    owned.pages.push(id);
    return id;
}

/** Keep the webview's session object in main, so it can be read after the page is gone. */
async function holdSession(ctx) {
    await ctx.waitFor(() => mainScript(ctx, `const guest = electron.webContents.getAllWebContents()
        .find((c) => c.getType() === "webview" && c.getURL().includes(${JSON.stringify(MARKER)}));
        if (!guest) return false;
        ${HELD} = guest.session;
        return true;`), Boolean, { timeout: 15000 });
}

const cookieCount = (ctx) => mainScript(ctx, `return (await ${HELD}.cookies.get({})).length;`);

async function anchorPage(ctx, owned) {
    const anchor = await ctx.app.pages.addEmptyPage();
    owned.pages.push(anchor.id);
    return anchor.id;
}

/** Move through the tab menu; the screen is usable because the anchor page hides the private one. */
async function movePage(ctx, pageId, owned) {
    await activatePage(ctx, await anchorPage(ctx, owned));
    const index = await moveToNewWindow(ctx, pageId);
    owned.windows.add(index);
    return index;
}

export default [
    test("a Tor page's loopback requests go to the Tor proxy", async (ctx) => {
        await withTor(ctx, async ({ direct, socks, pageUrl, owned }) => {
            await openTorPage(ctx, pageUrl, owned);
            const seen = (path) => socks.hits.includes(path) || direct.hits.includes(path);
            await ctx.waitFor(() => seen("/page") && seen("/a") && seen("/b"), Boolean, { timeout: 30000 });
            ctx.expect(direct.hits.join(" ")).toBe("");
            const hosts = socks.targets.filter((target) => target.port === direct.port).map((target) => target.host);
            ctx.expect(hosts).toContain("127.0.0.1");
            ctx.expect(hosts).toContain("localhost");
        });
    }, { requires: ["launch"] }),

    test("a closed Tor page's session stays on the proxy and is emptied", async (ctx) => {
        await withTor(ctx, async ({ direct, socks, pageUrl, owned }) => {
            const pageId = await openTorPage(ctx, pageUrl, owned);
            await holdSession(ctx);
            await ctx.app.pages.closePage(pageId);
            await waitForTorIdle(ctx);
            const results = await mainScript(ctx, `const results = [];
                for (const url of ["http://127.0.0.1:${direct.port}/retired", "http://retired.invalid/x"]) {
                    try { await (await ${HELD}.fetch(url)).text(); results.push("answered"); }
                    catch (error) { results.push(String(error.message)); }
                }
                return results;`);
            ctx.expect(direct.hits.filter((path) => path === "/retired").join(" ")).toBe("");
            ctx.expect(results).toEqual(["answered", "answered"]);
            ctx.expect(socks.hits).toContain("/retired");
            ctx.expect(socks.hits).toContain("/x");
            ctx.expect(direct.hits.join(" ")).toBe("");
            ctx.expect(await cookieCount(ctx)).toBe(0);
        });
    }, { requires: ["launch"] }),

    test("moving a Tor page to another window ends the old session", async (ctx) => {
        await withTor(ctx, async ({ pageUrl, owned }) => {
            const pageId = await openTorPage(ctx, pageUrl, owned);
            const before = await ctx.waitFor("main.tor.status",
                (status) => status.running && status.activePartitions.length === 1, { timeout: 30000 });
            const old = before.activePartitions[0];
            const index = await movePage(ctx, pageId, owned);
            await ctx.waitFor("main.tor.status",
                (status) => !status.activePartitions.includes(old) && !status.running, { timeout: 15000 });

            // The moved page only armed. The screen facade refuses a visible Tor page, so click in main.
            await ctx.waitFor(() => mainScript(ctx, `let clicked = false;
                for (const window of electron.BrowserWindow.getAllWindows()) {
                    clicked = await window.webContents.executeJavaScript(
                        "(() => { const b = document.querySelector('[data-name=tor-overlay-retry]'); b?.click(); return !!b; })()",
                    ) || clicked;
                }
                return clicked;`), Boolean, { timeout: 15000 });
            const after = await ctx.waitFor("main.tor.status",
                (status) => status.running && status.activePartitions.length === 1, { timeout: 30000 });
            ctx.expect(after.activePartitions[0] === old).toBe(false);
            await ctx.call(`windows[${index}].pages.closePage`, [pageId]);
            await waitForTorIdle(ctx);
        });
    }, { requires: ["launch"] }),

    test("a moved Incognito page leaves no cookie in its old session", async (ctx) => {
        await withServers(ctx, async ({ pageUrl, owned }) => {
            const page = await openBrowserPage(ctx, pageUrl, { incognito: true });
            owned.pages.push(page.id);
            await holdSession(ctx);
            ctx.expect(await cookieCount(ctx)).toBe(1);
            await movePage(ctx, page.id, owned);
            await ctx.waitFor(() => cookieCount(ctx), (count) => count === 0, { timeout: 10000 });
        });
    }, { requires: ["launch"] }),

    test("a closed window leaves no cookie in its Incognito session", async (ctx) => {
        await withServers(ctx, async ({ pageUrl, owned }) => {
            const anchor = await anchorPage(ctx, owned);
            await activatePage(ctx, anchor);
            const index = await moveToNewWindow(ctx, anchor);
            owned.windows.add(index);
            await ctx.call(`windows[${index}].pages.showBrowserPage`, [{ incognito: true, url: pageUrl }]);
            await holdSession(ctx);
            await ctx.waitFor(() => cookieCount(ctx), (count) => count === 1, { timeout: 15000 });
            await ctx.call(`windows[${index}].window.close`, []);
            owned.windows.delete(index);
            await ctx.waitFor(() => cookieCount(ctx), (count) => count === 0, { timeout: 10000 });
        });
    }, { requires: ["launch"] }),
];
