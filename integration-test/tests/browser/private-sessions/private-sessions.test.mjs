// A private session (Tor or Incognito partition) ends with its page or window, and a Tor page reaches the own
// machine only through Tor (US-2479). Every server is a loopback fake; main.script holds the old session.
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { activatePage, fixturePage, openBrowserPage } from "../helpers.mjs";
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

const browserPageIds = async (ctx) => (await ctx.app.pages.all)
    .filter((page) => page.editor === "browser-view").map((page) => page.id);

/** A Markdown page with two web links; `userOpen` opens one through its own "Open in Incognito" menu. */
async function withLinks(ctx, owned, body) {
    const base = fixturePage(ctx, "profiles", "storage.html");
    const urlA = `${base}?m=us2550-a`;
    const urlB = `${base}?m=us2550-b`;
    const file = ctx.fixture("us-2550/links.md");
    await ctx.app.fs.write(file, `[first](${urlA})\n\n[second](${urlB})\n`);
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.pages.openFile(file);
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id) && item.editor === "md-view"));
    const mdId = pages.find((item) => !known.has(item.id) && item.editor === "md-view").id;
    owned.pages.push(mdId);

    const userOpen = async (url) => {
        // The screen facade refuses while a private page is visible.
        await activatePage(ctx, mdId);
        const link = `[data-page-id="${mdId}"] [data-name="markdown-scroll"] a[href="${url}"]`;
        await ctx.waitFor((active) => active.app.window.screen.evaluate(
            `() => !!document.querySelector(${JSON.stringify(link)})`), Boolean);
        await ctx.call("window.screen.click", [link, { button: "right" }], { dialog: true });
        await ctx.call("menus[0].click", ["open-in-incognito"], { dialog: true });
    };

    /** Wait for a browser page that was not in `before`. */
    const newBrowserPage = async (before) => {
        const ids = await ctx.waitFor(() => browserPageIds(ctx),
            (items) => items.some((id) => !before.includes(id)), { timeout: 10000 });
        const id = ids.find((item) => !before.includes(item));
        owned.pages.push(id);
        return id;
    };

    try {
        await body({ urlA, urlB, userOpen, newBrowserPage });
    } finally {
        try { await ctx.call("menus[0].close", [], { dialog: true }); } catch { /* no open menu */ }
        owned.pages.push(...(await browserPageIds(ctx)));
    }
}

export default [
    test("a link the user opens in Incognito does not join an agent's page", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async ({ urlA, urlB, userOpen, newBrowserPage }) => {
                const agentPage = await openBrowserPage(ctx, fixturePage(ctx, "profiles", "storage.html"), { incognito: true });
                owned.pages.push(agentPage.id);
                const before = await browserPageIds(ctx);

                await userOpen(urlA);
                // Wait until the link has arrived somewhere: a new page, or a tab of the agent's page.
                const agentTabs = async () => (await ctx.app.pages[agentPage.id].editor.tabs).length;
                await ctx.waitFor(async () => (await browserPageIds(ctx)).length > before.length || (await agentTabs()) > 1,
                    Boolean, { timeout: 10000 });
                ctx.expect(await agentTabs()).toBe(1);
                const userPage = await newBrowserPage(before);
                // The new page is the user's: an agent may not read it.
                let refused = false;
                try { await ctx.app.pages[userPage].editor.tabs; } catch { refused = true; }
                ctx.expect(refused).toBe(true);

                await userOpen(urlB);
                const sessions = await ctx.waitFor(() => mainScript(ctx, `const guests = electron.webContents
                        .getAllWebContents().filter((c) => c.getType() === "webview");
                    const first = guests.find((c) => c.getURL().includes("us2550-a"));
                    const second = guests.find((c) => c.getURL().includes("us2550-b"));
                    const agent = guests.find((c) => c.getURL().endsWith("/storage.html"));
                    if (!first || !second || !agent) return null;
                    return {
                        shared: first.session === second.session,
                        apart: first.session !== agent.session,
                        inMemory: !first.session.storagePath,
                    };`), Boolean, { timeout: 15000 });
                ctx.expect(sessions).toEqual({ shared: true, apart: true, inMemory: true });
                ctx.expect((await browserPageIds(ctx)).length).toBe(before.length + 1);
            });
        });
    }, { requires: ["launch"] }),

    test("an agent's Incognito link does not join the user's page", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async ({ urlA, urlB, userOpen, newBrowserPage }) => {
                const start = await browserPageIds(ctx);
                await userOpen(urlA);
                const userPage = await newBrowserPage(start);
                const before = await browserPageIds(ctx);

                await ctx.script(`await app.events.openRawLink.sendAsync(io.createLinkData(${JSON.stringify(urlB)},
                    { target: "browser", browserMode: "incognito" })); return true;`);
                // Wait until the link is loading somewhere, then it must be in a page of its own.
                await ctx.waitFor(() => mainScript(ctx, `return electron.webContents.getAllWebContents()
                    .some((c) => c.getURL().includes("us2550-b"));`), Boolean, { timeout: 15000 });
                ctx.expect((await browserPageIds(ctx)).length).toBe(before.length + 1);
                const agentPage = await newBrowserPage(before);
                await ctx.waitFor((active) => active.app.pages[agentPage].editor.tabs,
                    (tabs) => tabs.some((tab) => tab.url === urlB), { timeout: 15000 });

                const count = (await ctx.app.pages.all).length;
                await ctx.script(`try { await app.events.openRawLink.sendAsync(io.createLinkData(
                    ${JSON.stringify(`${urlA}&n=2`)}, { target: "browser", browserPageId: ${JSON.stringify(userPage)} }));
                } catch { /* a refusal is expected */ } return true;`);
                // A negative result: give a wrongly added tab time to load.
                await mainScript(ctx, "await new Promise((resolve) => setTimeout(resolve, 2000)); return true;");
                ctx.expect(await mainScript(ctx, `return electron.webContents.getAllWebContents()
                    .filter((c) => c.getURL().includes("n=2")).length;`)).toBe(0);
                ctx.expect((await ctx.app.pages.all).length).toBe(count);
            });
        });
    }, { requires: ["launch"] }),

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
