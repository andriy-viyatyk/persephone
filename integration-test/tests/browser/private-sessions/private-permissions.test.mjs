// Protected media and notifications by session kind (US-2589): Tor is refused without a bar, Incognito asks,
// profiles keep what they had. Every server is a loopback stand-in; main.script reads the guests and clicks
// the app's bars, because `window.screen` is refused while a private page is visible.
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { activatePage, fixturePage, openBrowserPage } from "../helpers.mjs";
import { installFakeTor, startFakeSocks } from "../tor/fake-tor.mjs";
import { mainScript } from "./helpers.mjs";

// The fake proxy answers without connecting; a loopback address makes the page a secure context.
const TOR_ORIGIN = "http://127.0.0.1:17999";
const PROMPT = '[data-name="browser-permission-prompt"]';

const protectedMedia = (navigatorExpression) => `${navigatorExpression}.requestMediaKeySystemAccess("org.w3.clearkey",
    [{ initDataTypes: ["webm"], videoCapabilities: [{ contentType: 'video/webm;codecs="vp8"' }] }])
    .then(() => "granted", (error) => error.name)`;
const PROTECTED = protectedMedia("navigator");

const torHandler = (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
    if (pathname === "/bad-policy") headers["permissions-policy"] = "!!!";
    if (pathname === "/own-policy") headers["permissions-policy"] = "encrypted-media=*";
    const frames = pathname === "/frames" ? `<iframe id="same" src="/inner"></iframe><script>
        const blank = document.createElement("iframe"); blank.id = "blank"; document.body.append(blank);</script>` : "";
    response.writeHead(200, headers);
    response.end(`<!doctype html><title>US-2589</title><body>${pathname}${frames}</body>`);
};

/** Scripting on for `body`; the pages it opened are closed afterwards. */
async function withScripting(ctx, body) {
    const enabled = await ctx.app.settings.get("main.scripting.enabled");
    const owned = [];
    try {
        if (!enabled) await ctx.app.settings.set("main.scripting.enabled", true);
        await body(owned);
    } finally {
        try { await closeOwnedPages(ctx, owned); } finally {
            if (!enabled) await ctx.app.settings.set("main.scripting.enabled", enabled);
        }
    }
}

const waitForTorIdle = (ctx) => ctx.waitFor("main.tor.status",
    (status) => !status.running && !status.pending && status.activePartitions.length === 0, { timeout: 15000 });

/** The fake Tor and SOCKS proxy around `body`. The daemon is gone before the settings are restored. */
async function withTor(ctx, body) {
    await withScripting(ctx, async (owned) => {
        const socks = await startFakeSocks(torHandler);
        let tor;
        try {
            await waitForTorIdle(ctx);
            tor = await installFakeTor(ctx, socks.port);
            await body(owned);
        } finally {
            try {
                await closeOwnedPages(ctx, owned);
                owned.length = 0;
                await waitForTorIdle(ctx);
            } finally {
                try { await tor?.restore(); } finally { await socks.close(); }
            }
        }
    });
}

/** A new browser page of its own (so its own private session), loaded and complete. */
async function openPrivatePage(ctx, options, url, marker, owned) {
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.pages.showBrowserPage({ ...options, url });
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id) && item.editor === "browser-view"), { timeout: 15000 });
    const id = pages.find((item) => !known.has(item.id) && item.editor === "browser-view").id;
    owned.push(id);
    await waitForLoaded(ctx, marker);
    return id;
}

const openTorPage = (ctx, path, marker, owned) =>
    openPrivatePage(ctx, { tor: true }, `${TOR_ORIGIN}${path}?m=${marker}`, marker, owned);

/** Run `code` in the page whose address holds `marker`; null while there is none or it loads. */
const guestEval = (ctx, marker, code) => mainScript(ctx, `const guest = electron.webContents.getAllWebContents()
    .find((c) => c.getType() === "webview" && c.getURL().includes(${JSON.stringify(marker)}));
    if (!guest || guest.isLoading()) return null;
    return await guest.executeJavaScript(${JSON.stringify(code)}, true);`);

const waitForLoaded = (ctx, marker) => ctx.waitFor(() => guestEval(ctx, marker, "document.readyState"),
    (state) => state === "complete", { timeout: 30000 });

/** Run `code` in every app window and return the first answer that is not null. */
const appEval = (ctx, code) => mainScript(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
        const answer = await window.webContents.executeJavaScript(${JSON.stringify(code)});
        if (answer !== null && answer !== undefined) return answer;
    }
    return null;`);

const visible = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((element) => element.getClientRects().length)`;

const appClick = (ctx, selector) => ctx.waitFor(() => appEval(ctx,
    `(() => { const element = ${visible(selector)}; if (!element) return null; element.click(); return true; })()`),
Boolean, { timeout: 15000 });

const visiblePrompt = (ctx) => appEval(ctx, `(() => { const bar = ${visible(PROMPT)}; return bar ? {
    text: bar.textContent, origin: bar.querySelector('[data-name="permission-origin"]')?.textContent?.trim() } : null; })()`);

const waitForPrompt = (ctx) => ctx.waitFor(() => visiblePrompt(ctx), Boolean, { timeout: 8000 });

/** A negative result: give a wrong bar or load time to appear. */
const settle = (ctx) => mainScript(ctx, "await new Promise((resolve) => setTimeout(resolve, 2000)); return true;");

/** A profile with no saved decision, removed afterwards. */
async function withFreshProfile(ctx, body) {
    const profiles = await ctx.app.settings.get("browser-profiles");
    const name = `us2589-${Date.now()}`;
    try {
        await ctx.app.settings.set("browser-profiles", [...profiles, { name, color: "Dodger Blue" }]);
        await body(name);
    } finally {
        try { await ctx.app.settings.set("browser-profiles", profiles); } catch { /* keep the test result */ }
    }
}

export default [
    test("a Tor page is refused notifications without a bar", async (ctx) => {
        await withTor(ctx, async (owned) => {
            await openTorPage(ctx, "/page", "us2589-notify", owned);
            const answer = await guestEval(ctx, "us2589-notify", `(async () => ({
                secure: isSecureContext,
                permission: Notification.permission,
                query: (await navigator.permissions.query({ name: "notifications" })).state,
                request: await Promise.race([Notification.requestPermission(),
                    new Promise((resolve) => setTimeout(() => resolve("pending"), 3000))]),
            }))()`);
            ctx.expect(answer).toEqual({ secure: true, permission: "denied", query: "denied", request: "denied" });
        });
    }, { requires: ["launch"] }),

    test("a Tor page has no protected media", async (ctx) => {
        await withTor(ctx, async (owned) => {
            const answers = {};
            for (const path of ["/page", "/bad-policy", "/own-policy"]) {
                const marker = `us2589-eme${path.slice(1)}`;
                await openTorPage(ctx, path, marker, owned);
                answers[path] = await guestEval(ctx, marker, PROTECTED);
            }
            await openTorPage(ctx, "/frames", "us2589-frames", owned);
            await ctx.waitFor(() => guestEval(ctx, "us2589-frames",
                `document.getElementById("same").contentDocument.body?.textContent`),
            (text) => text === "/inner", { timeout: 15000 });
            [answers.sameOriginFrame, answers.blankFrame] = await guestEval(ctx, "us2589-frames",
                `Promise.all(["same", "blank"].map((id) =>
                    ${protectedMedia('document.getElementById(id).contentWindow.navigator')}))`);
            ctx.expect(answers).toEqual({
                "/page": "SecurityError", "/bad-policy": "SecurityError", "/own-policy": "SecurityError",
                sameOriginFrame: "SecurityError", blankFrame: "SecurityError",
            });
        });
    }, { requires: ["launch"] }),

    test("Tor site permissions offer no notifications", async (ctx) => {
        await withTor(ctx, async (owned) => {
            await openTorPage(ctx, "/page", "us2589-popover", owned);
            await appClick(ctx, '[data-name="url-site-permissions"]');
            const rows = await ctx.waitFor(() => appEval(ctx, `(() => {
                const names = [...document.querySelectorAll('button[data-name^="site-permission-"]')]
                    .map((element) => element.dataset.name);
                return names.includes("site-permission-camera") ? names : null;
            })()`), Boolean, { timeout: 15000 });
            ctx.expect(rows.filter((name) => name === "site-permission-notifications"
                || name === "site-permission-mediaKeySystem")).toEqual([]);
        });
    }, { requires: ["launch"] }),

    test("Incognito asks for protected media", async (ctx) => {
        await withScripting(ctx, async (owned) => {
            const url = fixturePage(ctx, "permissions", "notifications.html");

            await openPrivatePage(ctx, { incognito: true }, `${url}?m=us2589-allow`, "us2589-allow", owned);
            await guestEval(ctx, "us2589-allow", "window.__us2589Before = true");
            ctx.expect(await guestEval(ctx, "us2589-allow", PROTECTED)).toBe("SecurityError");
            const prompt = await waitForPrompt(ctx);
            ctx.expect(prompt.origin).toContain(new URL(url).host);
            ctx.expect(prompt.text).toContain("protected content");
            await appClick(ctx, '[data-name="permission-allow"]');
            // Allow reloads the tab: the mark of the old document is gone.
            await ctx.waitFor(() => guestEval(ctx, "us2589-allow",
                "document.readyState === 'complete' && !window.__us2589Before"), (done) => done === true, { timeout: 15000 });
            ctx.expect(await guestEval(ctx, "us2589-allow", PROTECTED)).toBe("granted");

            // Another Incognito page of the same origin has its own session and asks again.
            await openPrivatePage(ctx, { incognito: true }, `${url}?m=us2589-block`, "us2589-block", owned);
            ctx.expect(await guestEval(ctx, "us2589-block", PROTECTED)).toBe("SecurityError");
            await waitForPrompt(ctx);
            await appClick(ctx, '[data-name="permission-block"]');
            await ctx.waitFor(() => visiblePrompt(ctx), (bar) => !bar);
            await guestEval(ctx, "us2589-block", "window.__us2589Before = true; setTimeout(() => location.reload(), 0); true");
            await ctx.waitFor(() => guestEval(ctx, "us2589-block",
                "document.readyState === 'complete' && !window.__us2589Before"), (done) => done === true, { timeout: 15000 });
            ctx.expect(await guestEval(ctx, "us2589-block", PROTECTED)).toBe("SecurityError");
            await settle(ctx);
            ctx.expect(await visiblePrompt(ctx)).toBe(null);
        });
    }, { requires: ["launch"] }),

    test("a profile page keeps protected media, and Incognito still asks for notifications", async (ctx) => {
        await withScripting(ctx, async (owned) => {
            const url = fixturePage(ctx, "permissions", "notifications.html");
            await withFreshProfile(ctx, async (profile) => {
                const page = await openBrowserPage(ctx, `${url}?m=us2589-profile`, { profile });
                owned.push(page.id);
                await waitForLoaded(ctx, "us2589-profile");
                ctx.expect(await guestEval(ctx, "us2589-profile", PROTECTED)).toBe("granted");

                await openPrivatePage(ctx, { incognito: true }, `${url}?m=us2589-incognito`, "us2589-incognito", owned);
                await guestEval(ctx, "us2589-incognito", "document.querySelector('#request-notification').click(); true");
                await appClick(ctx, '[data-name="permission-allow"]');
                await ctx.waitFor(() => guestEval(ctx, "us2589-incognito",
                    "document.querySelector('#permission-result').textContent.trim()"), (text) => text === "granted");
            });
        });
    }, { requires: ["launch"] }),

    test("a site permission is not stored for an origin the popover did not show", async (ctx) => {
        await withScripting(ctx, async (owned) => {
            await withFreshProfile(ctx, async (profile) => {
                const url = `${fixturePage(ctx, "permissions", "notifications.html")}?m=us2589-origin`;
                const page = await openBrowserPage(ctx, url, { profile });
                owned.push(page.id);
                await activatePage(ctx, page.id);
                await waitForLoaded(ctx, "us2589-origin");
                // Learn the registration key from the popover's own request, then send the app's own message.
                const ipc = `require("electron").ipcRenderer`;
                await appEval(ctx, `(() => { const ipc = ${ipc}; const invoke = ipc.invoke;
                    window.__us2589 = { invoke };
                    ipc.invoke = function (channel, request) {
                        if (channel === "browser:get-site-permissions" && ${visible('[data-name="url-site-permissions"]')}) {
                            window.__us2589.key = request.registrationKey;
                        }
                        return invoke.apply(this, arguments);
                    }; return null; })()`);
                try {
                    await appClick(ctx, '[data-name="url-site-permissions"]');
                    const key = await ctx.waitFor(() => appEval(ctx, "window.__us2589?.key ?? null"), Boolean);
                    const stored = await appEval(ctx, `window.__us2589?.key ? ${ipc}.invoke("browser:set-site-permission",
                        { registrationKey: ${JSON.stringify(key)}, origin: "http://other.invalid",
                          key: "notifications", decision: "allow" }) : null`);
                    const permission = await guestEval(ctx, "us2589-origin", "Notification.permission");
                    ctx.expect({ stored, granted: permission === "granted" }).toEqual({ stored: false, granted: false });
                } finally {
                    await appEval(ctx, `(() => { if (!window.__us2589) return null; const ipc = ${ipc};
                        ipc.invoke = window.__us2589.invoke;
                        if (window.__us2589.key) void ipc.invoke("browser:reset-site-permissions",
                            { registrationKey: window.__us2589.key });
                        delete window.__us2589; return null; })()`);
                }
            });
        });
    }, { requires: ["launch"] }),
];
