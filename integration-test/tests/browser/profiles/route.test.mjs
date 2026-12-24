// A browser page whose route is not ready loads nothing and draws nothing remote, and a site action result never
// leaves a routed page's route (US-2480). Every server is a loopback fake; `route-test.invalid` exists only for the proxy.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { duplicateTab } from "../../core/documents/helpers.mjs";
import { activatePage, openBrowserPage } from "../helpers.mjs";
import { installFakeTor, startFakeSocks, startRecordingServer } from "../tor/fake-tor.mjs";
import { deleteProfile } from "./helpers.mjs";

const PROXIED = "http://route-test.invalid";

async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}

/** Evaluate `js` in the app window. Used where `window.screen` is refused (a private page is visible). */
function inApp(ctx, js) {
    return mainScript(ctx, `let target = electron.BrowserWindow.getAllWindows()[0];
        for (const window of electron.BrowserWindow.getAllWindows()) {
            if (await window.webContents.executeJavaScript("!!document.querySelector('[data-name=page-tab]')")) target = window;
        }
        return await target.webContents.executeJavaScript(${JSON.stringify(js)});`);
}

const settle = (ctx) => inApp(ctx, "new Promise((resolve) => setTimeout(() => resolve(true), 2000))");

// Inactive pages stay mounted, so every DOM check looks only at what is laid out.
const VISIBLE = "const visible = (s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');";
const visibleCount = (ctx, selector) => inApp(ctx, `(() => { ${VISIBLE} return visible(${JSON.stringify(selector)}).length; })()`);

async function typeAddress(ctx, url) {
    const typed = await inApp(ctx, `(() => { ${VISIBLE}
        const input = visible('[data-name="url-bar"] input')[0];
        if (!input) return false;
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(url)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
        return true; })()`);
    ctx.expect(typed).toBe(true);
}

/** An HTTP proxy that answers only `route-test.invalid` itself and records every absolute request URL. */
async function startProxy(icon) {
    const requests = [];
    const server = createServer((request, response) => {
        requests.push(request.url);
        const url = new URL(request.url, "http://unknown.invalid");
        if (url.hostname !== "route-test.invalid") {
            response.writeHead(502);
            response.end();
            return;
        }
        response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        const link = url.pathname === "/page" && icon.url ? `<link rel="icon" href="${icon.url}">` : "";
        response.end(`<!doctype html><title>US-2480 ${url.pathname}</title>${link}<body>US-2480`);
    });
    server.on("connect", (_request, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        port: server.address().port,
        requests,
        close: () => new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

/** Scripting on, a proxy, a direct target and `finally` cleanup of every page the test added. */
async function withServers(ctx, body) {
    const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
    const icon = { url: "" };
    const target = await startRecordingServer((request, response) => {
        response.writeHead(200, { "content-type": request.url.startsWith("/icon") ? "image/png" : "text/plain", "cache-control": "no-store" });
        response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    });
    const proxy = await startProxy(icon);
    let anchor;
    let known = new Set();
    try {
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
        known = new Set((await ctx.app.pages.all).map((page) => page.id));
        anchor = (await ctx.app.pages.addEmptyPage()).id;
        await body({ proxy, target, icon, anchor, targetUrl: `http://127.0.0.1:${target.port}` });
    } finally {
        const added = (await ctx.app.pages.all).map((page) => page.id).filter((id) => !known.has(id));
        await closeOwnedPages(ctx, added);
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled);
        await proxy.close();
        await target.close();
    }
}

/** A profile behind the fake proxy; `setPort(0)` breaks it. */
async function withProfile(ctx, port, body) {
    const profiles = await ctx.app.settings.get("browser-profiles");
    const name = `US-2480 Route ${Date.now().toString(36)}`;
    const setPort = (value) => ctx.app.settings.set("browser-profiles", [
        ...profiles,
        { name, color: "Dodger Blue", network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port: value } },
    ]);
    try {
        await setPort(port);
        await body({ name, setPort });
    } finally {
        await ctx.app.settings.set("browser-profiles", profiles);
    }
}

const pageIds = async (ctx) => (await ctx.app.pages.all).map((page) => page.id);

export default [
    test("route state: site action results of a proxied page stay on its proxy", async (ctx) => {
        await withServers(ctx, async ({ proxy, target, targetUrl }) => {
            await withProfile(ctx, proxy.port, async ({ name }) => {
                const linkBehavior = await ctx.app.settings.get("link-open-behavior");
                try {
                    await ctx.app.settings.set("link-open-behavior", "internal-browser");
                    const page = await openBrowserPage(ctx, `${PROXIED}/page`, { profile: name });
                    const source = `window.__persephoneSiteRuntime.setActions([
                        { id: "url", label: "url", run: () => ({ kind: "url", url: "${PROXIED}/result" }) },
                        { id: "video", label: "video", run: () => ({ kind: "video", items: [{ label: "v", url: "${targetUrl}/video.mp4" }] }) },
                    ]);`;
                    const attached = await ctx.app.pages[page.id].editor.attachTestExtension({ host: "route-test.invalid", source });
                    ctx.expect(attached.targets[0].status).toBe("injected");
                    const hasActions = () => ctx.waitFor((active) => active.app.pages[page.id].editor.siteActions,
                        (items) => items.some((item) => item.id === "video"));
                    await hasActions();
                    const firstTab = (await ctx.app.pages[page.id].editor.tabs)[0].id;
                    const before = await pageIds(ctx);

                    ctx.expect((await ctx.app.pages[page.id].editor.runSiteAction("url")).status).toBe("opened");
                    await settle(ctx);
                    ctx.expect(await pageIds(ctx)).toEqual(before);
                    const tabs = await ctx.app.pages[page.id].editor.tabs;
                    ctx.expect(tabs.some((tab) => tab.url === `${PROXIED}/result`)).toBe(true);
                    await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/result`), Boolean);

                    await ctx.app.pages[page.id].editor.switchTab(firstTab);
                    await hasActions();
                    ctx.expect((await ctx.app.pages[page.id].editor.runSiteAction("video")).status).toBe("error");
                    await settle(ctx);
                    ctx.expect(await pageIds(ctx)).toEqual(before);
                    ctx.expect(target.hits.join(" ")).toBe("");
                } finally {
                    await ctx.app.settings.set("link-open-behavior", linkBehavior);
                }
            });
        });
    }),

    test("route state: a Tor page whose route fails loads nothing until Reconnect", async (ctx) => {
        await withServers(ctx, async ({ target, targetUrl, anchor }) => {
            const socks = await startFakeSocks((_request, response) => {
                response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
                response.end("ok");
            });
            const idle = () => ctx.waitFor("main.tor.status",
                (status) => !status.running && !status.pending && status.activePartitions.length === 0, { timeout: 15000 });
            const known = new Set(await pageIds(ctx));
            const restoreProxy = () => mainScript(ctx, `if (globalThis.__us2480) {
                Object.getPrototypeOf(electron.session.defaultSession).setProxy = globalThis.__us2480;
                delete globalThis.__us2480;
            } return true;`);
            let tor;
            try {
                await idle();
                tor = await installFakeTor(ctx, socks.port);
                await ctx.app.pages.showBrowserPage({ tor: true });
                await ctx.waitFor("main.tor.status", (status) => status.running, { timeout: 30000 });
                const first = (await pageIds(ctx)).find((id) => !known.has(id));
                await activatePage(ctx, anchor);
                await mainScript(ctx, `const proto = Object.getPrototypeOf(electron.session.defaultSession);
                    globalThis.__us2480 = proto.setProxy;
                    proto.setProxy = function (config) {
                        if (config.proxyRules === "socks5://127.0.0.1:${socks.port}") return Promise.reject(new Error("US-2480 injected"));
                        return globalThis.__us2480.call(this, config);
                    };
                    return true;`);
                // Duplicate groups the copy beside the original; close the original so only the copy is on screen.
                await duplicateTab(ctx, first);
                await ctx.app.pages.closePage(first);
                await ctx.waitFor(() => visibleCount(ctx, '[data-name="url-bar"] input'), (count) => count === 1);
                await settle(ctx);
                await typeAddress(ctx, `${targetUrl}/typed`);
                await settle(ctx);
                ctx.expect(target.hits.join(" ")).toBe("");
                ctx.expect(socks.hits.join(" ")).toBe("");
                ctx.expect(await visibleCount(ctx, "webview")).toBe(0);
                ctx.expect(await visibleCount(ctx, '[data-name="tor-overlay-retry"]')).toBe(1);

                await restoreProxy();
                await inApp(ctx, `(() => { ${VISIBLE} visible('[data-name="tor-overlay-retry"]')[0].click(); return true; })()`);
                await ctx.waitFor(() => visibleCount(ctx, "webview"), (count) => count === 1, { timeout: 30000 });
                await ctx.waitFor(() => socks.hits.includes("/typed"), Boolean, { timeout: 30000 });
                ctx.expect(target.hits.join(" ")).toBe("");
            } finally {
                try {
                    await restoreProxy();
                    await closeOwnedPages(ctx, (await pageIds(ctx)).filter((id) => !known.has(id)));
                    await idle();
                } finally {
                    try { await tor?.restore(); } finally { await socks.close(); }
                }
            }
        });
    }, { requires: ["launch"] }),

    test("route state: a restored page of a broken proxy draws no favicon and loads nothing", async (ctx) => {
        await withServers(ctx, async ({ proxy, target, icon, targetUrl }) => {
            icon.url = `${targetUrl}/icon.png`;
            await withProfile(ctx, proxy.port, async ({ name, setPort }) => {
                const page = await openBrowserPage(ctx, `${PROXIED}/page`, { profile: name });
                await activatePage(ctx, page.id);
                await ctx.waitFor(() => visibleCount(ctx, 'img[src^="profile-src:"]'), (count) => count > 0, { timeout: 15000 });
                await setPort(0);
                await ctx.waitFor(() => visibleCount(ctx, '[data-name="profile-network-error"]'), (count) => count === 1);
                await settle(ctx);
                target.hits.length = 0;

                // Duplicate groups the copy beside the original; close the original so only the copy is on screen.
                await duplicateTab(ctx, page.id);
                await ctx.app.pages.closePage(page.id);
                await ctx.waitFor(() => visibleCount(ctx, '[data-name="profile-network-error"]'), (count) => count === 1);
                await settle(ctx);
                ctx.expect(target.hits.join(" ")).toBe("");

                await ctx.app.ui.alerts.closeAll();
                proxy.requests.length = 0;
                await typeAddress(ctx, `${PROXIED}/typed`);
                await ctx.waitFor(async (active) => await active.app.ui.alerts.list(),
                    (alerts) => alerts.some((alert) => alert.message.includes("Nothing is loaded")));
                await settle(ctx);
                ctx.expect(proxy.requests.join(" ")).toBe("");
                ctx.expect(target.hits.join(" ")).toBe("");

                const fetched = await mainScript(ctx, `try {
                    await (await electron.session.fromPartition(${JSON.stringify(`persist:browser-${name}`)})
                        .fetch(${JSON.stringify(`${targetUrl}/session`)})).text();
                    return "answered";
                } catch { return "rejected"; }`);
                ctx.expect(fetched).toBe("rejected");
                ctx.expect(target.hits.join(" ")).toBe("");

                await setPort(proxy.port);
                await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/typed`), Boolean, { timeout: 15000 });
                ctx.expect(await visibleCount(ctx, '[data-name="profile-network-error"]')).toBe(0);
            });
        });
    }),

    test("route state: a deleted proxied profile's open page stays on its proxy", async (ctx) => {
        await withServers(ctx, async ({ proxy }) => {
            await withProfile(ctx, proxy.port, async ({ name }) => {
                const page = await openBrowserPage(ctx, `${PROXIED}/page`, { profile: name });
                await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/page`), Boolean, { timeout: 15000 });
                await deleteProfile(ctx, name);
                await settle(ctx);

                // Sends nothing: the made-up name must not be navigated to while the session would go direct.
                const resolved = await mainScript(ctx, `return await electron.session
                    .fromPartition(${JSON.stringify(`persist:browser-${name}`)})
                    .resolveProxy("${PROXIED}/after");`);
                ctx.expect(resolved).toBe(`PROXY 127.0.0.1:${proxy.port}`);

                await ctx.app.pages[page.id].editor.navigate(`${PROXIED}/after`);
                await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/after`), Boolean, { timeout: 15000 });
            });
        });
    }, { requires: ["launch"] }),

    test("route state: main refuses a webview on a partition without a route", async (ctx) => {
        await withServers(ctx, async ({ target, targetUrl }) => {
            await inApp(ctx, `(() => {
                const view = document.createElement("webview");
                view.id = "us2480-guard";
                view.setAttribute("partition", "browser-incognito-${randomUUID()}");
                view.setAttribute("src", "${targetUrl}/guard");
                view.style.cssText = "position:absolute;left:0;top:0;width:20px;height:20px";
                document.body.append(view);
                return true; })()`);
            try {
                await settle(ctx);
                ctx.expect(target.hits.join(" ")).toBe("");
            } finally {
                await inApp(ctx, "(() => { document.getElementById('us2480-guard')?.remove(); return true; })()");
            }
        });
    }),
];
