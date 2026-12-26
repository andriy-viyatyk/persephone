// Shared by the private-session test modules: loopback servers, main scripts and a user's own Incognito links.
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { activatePage, fixturePage } from "../helpers.mjs";
import { startRecordingServer } from "../tor/fake-tor.mjs";
import { mainScript } from "../../helpers/main-script.mjs";

export const MARKER = "us2479-marker";
export const HELD = "globalThis.__us2479";

/** `/page` sets a cookie and loads the machine's own address twice; every other path is an empty answer. */
export { mainScript };

export function pageHandler(state) {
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
export async function withServers(ctx, body) {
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

export async function anchorPage(ctx, owned) {
    const anchor = await ctx.app.pages.addEmptyPage();
    owned.pages.push(anchor.id);
    return anchor.id;
}

export const browserPageIds = async (ctx) => (await ctx.app.pages.all)
    .filter((page) => page.editor === "browser-view").map((page) => page.id);

/** A Markdown page with two web links; `userOpen` opens one through its own "Open in Incognito" menu. */
export async function withLinks(ctx, owned, body, urls) {
    const base = fixturePage(ctx, "profiles", "storage.html");
    const [urlA, urlB] = urls ?? [`${base}?m=us2550-a`, `${base}?m=us2550-b`];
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
        await body({ urlA, urlB, mdId, userOpen, newBrowserPage });
    } finally {
        try { await ctx.call("menus[0].close", [], { dialog: true }); } catch { /* no open menu */ }
        owned.pages.push(...(await browserPageIds(ctx)));
    }
}

/** The page menu "View Source" of a browser page; returns the new session-only text page. */
export async function viewSource(ctx, owned, browserId) {
    // Not activatePage: `pages.activePage` is refused while a user's private page is the active one.
    await ctx.app.pages.showPage(browserId);
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    // The rows are disabled until the browser tab knows its address, and an open menu keeps that state: reopen it.
    await ctx.waitFor((active) => active.script(`
        const row = document.querySelector('[data-name="page-menu"] [data-name="view-source"]');
        const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
        (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${browserId}"] [data-name="toolbar-more"]'))?.click();
        return enabled;`), (text) => text === "true");
    const pages = await ctx.waitFor((active) => active.app.pages.all, (items) => items.some((page) => !before.has(page.id)));
    const id = pages.find((page) => !before.has(page.id)).id;
    owned.pages.push(id);
    return id;
}
