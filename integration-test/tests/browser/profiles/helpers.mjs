// Profile actions of the Settings page and the loopback fakes of the routed-page tests, shared by the profile test files.
import { createServer } from "node:http";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { startRecordingServer } from "../tor/fake-tor.mjs";

const SECTION = '[data-name="settings-section-browser-profiles"]';

/** Script text: the row root of the profile `name` in the Browser Profiles section, as `row`. */
function profileRow(name) {
    return `const label = Array.from(document.querySelectorAll('${SECTION} span'))
        .find((node) => node.textContent === ${JSON.stringify(name)});
    const row = label?.parentElement?.parentElement?.parentElement;`;
}

/** Open Settings, press a button of the profile's row and confirm the question with `answer`. */
async function askProfile(ctx, name, find, answer) {
    await ctx.app.pages.showSettingsPage();
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => { ${profileRow(name)} return Boolean(row); }`),
        Boolean,
    );
    // The reply may arrive with the confirmation already open.
    await ctx.call("window.screen.evaluate", [`() => { ${profileRow(name)}
        const buttons = Array.from(row.firstElementChild.querySelectorAll("button"));
        (${find})(buttons).click(); }`], { dialog: true });
    await ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => []),
        (buttons) => buttons.includes(answer),
        { dialog: true },
    );
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
}

/** "Remove profile", the last button of the row's header; returns when the profile is out of the list. */
export async function deleteProfile(ctx, name) {
    await askProfile(ctx, name, "(buttons) => buttons.at(-1)", "Delete");
    await ctx.waitFor((active) => active.app.settings.get("browser-profiles"),
        (profiles) => !profiles.some((profile) => profile.name === name), { timeout: 15000 });
}

export function clearProfileData(ctx, name) {
    return askProfile(ctx, name, `(buttons) => buttons.find((button) => button.textContent === "clear data")`, "Clear");
}

export async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}

/** Evaluate `js` in the app window. Used where `window.screen` is refused (a private page is visible). */
export function inApp(ctx, js) {
    return mainScript(ctx, `let target = electron.BrowserWindow.getAllWindows()[0];
        for (const window of electron.BrowserWindow.getAllWindows()) {
            if (await window.webContents.executeJavaScript("!!document.querySelector('[data-name=page-tab]')")) target = window;
        }
        return await target.webContents.executeJavaScript(${JSON.stringify(js)});`);
}

export const settle = (ctx) => inApp(ctx, "new Promise((resolve) => setTimeout(() => resolve(true), 2000))");

// Inactive pages stay mounted, so every DOM check looks only at what is laid out.
export const VISIBLE = "const visible = (s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');";
export const visibleCount = (ctx, selector) => inApp(ctx, `(() => { ${VISIBLE} return visible(${JSON.stringify(selector)}).length; })()`);

/** An HTTP proxy that answers only `route-test.invalid` itself and records every absolute request URL. */
export async function startProxy(icon) {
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
export async function withServers(ctx, body) {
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
export async function withProfile(ctx, port, body) {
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
