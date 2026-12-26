import { test } from "../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { installClipboardStandIn, lastWrite, removeClipboardStandIn } from "../../helpers/clipboard-stand-in.mjs";
import {
    installWatchStandIn,
    removeWatchStandIn,
    sendCopy,
    watchStandInStarted,
} from "../../helpers/clipboard-watch-stand-in.mjs";

// Nothing here reads, writes or clears the system clipboard: both the clipboard of the test app and its history
// watcher are stand-ins in its main process.

const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';

async function pageIds(ctx) {
    return (await ctx.app.pages.all).map((page) => page.id);
}

async function withStandIns(ctx, run) {
    ctx.expect(await ctx.app.settings.get("clipboard.enabled")).toBe(false);
    const initialPageIds = new Set(await pageIds(ctx));
    // Both throw unless every replacement is in place; nothing may be copied before that.
    await installClipboardStandIn(ctx);
    await installWatchStandIn(ctx);
    try {
        await run();
    } finally {
        for (const id of await pageIds(ctx)) {
            if (!initialPageIds.has(id)) await closeBrowserPage(ctx, { id });
        }
        try { await ctx.app.clipboard.clear(); } catch { /* the node is absent while history is off */ }
        await ctx.app.settings.set("clipboard.enabled", false);
        await removeWatchStandIn(ctx);
        await removeClipboardStandIn(ctx);
    }
}

async function enableHistory(ctx) {
    await ctx.app.settings.set("clipboard.enabled", true);
    await ctx.waitFor((c) => watchStandInStarted(c), Boolean);
    await ctx.app.clipboard.clear();
}

async function openPage(ctx, marker, options) {
    const page = await openBrowserPage(ctx, `${fixturePage(ctx, "private-copies", "page.html")}?m=${marker}`, options);
    await page.editor.waitFor({ selector: "#ready" });
    await activatePage(ctx, page.id);
    return page;
}

/** Open the context menu of the web page as a right click on a link does, and choose a row. */
async function chooseFromPageMenu(ctx, marker, linkURL, row) {
    // With nothing focused in the app, the popup menu has no editable field to offer Paste for.
    await ctx.script("document.activeElement?.blur(); return true;");
    await ctx.waitFor((c) => inMain(c, `
        const guest = electron.webContents.getAllWebContents()
            .find((contents) => contents.getType() === "webview" && contents.getURL().includes(${JSON.stringify(`m=${marker}`)}));
        if (!guest) return false;
        guest.emit("context-menu", { preventDefault() {} },
            { linkURL: ${JSON.stringify(linkURL)}, mediaType: "none", editFlags: {}, x: 100, y: 100 });
        return true;
    `), Boolean);
    await ctx.waitFor(
        (c) => c.call("menus[0].items", undefined, { dialog: true }),
        (items) => Array.isArray(items) && items.some((item) => item.id === row),
    );
    await ctx.call("menus[0].click", [row], { dialog: true });
}

async function copyLinkAddress(ctx, marker) {
    const link = `${fixturePage(ctx, "private-copies", "target.html")}?from=${marker}`;
    await chooseFromPageMenu(ctx, marker, link, "copy-link-address");
    const write = await ctx.waitFor((c) => lastWrite(c), (last) => last?.text === link);
    return write.types;
}

export default [
    test("Private copies: a copy in a private or session-only page is not stored", async (ctx) => {
        const stamp = Date.now();
        const privateText = `made-up private copy ${stamp}`;
        const sessionText = `made-up session copy ${stamp}`;
        const normalText = `made-up normal copy ${stamp}`;
        await withStandIns(ctx, async () => {
            await enableHistory(ctx);
            await openPage(ctx, "private", { incognito: true });
            await sendCopy(ctx, privateText);

            const before = new Set(await pageIds(ctx));
            await chooseFromPageMenu(ctx, "private", "", "view-source");
            const pages = await ctx.waitFor((c) => c.app.pages.all, (all) => all.some((page) => !before.has(page.id)));
            const source = pages.find((page) => !before.has(page.id));
            await ctx.waitFor((c) => c.script("app.pages.activePage?.id"), (id) => id === source.id);
            await sendCopy(ctx, sessionText);

            await openPage(ctx, "normal");
            await sendCopy(ctx, normalText);
            const items = await ctx.waitFor(
                (c) => c.app.clipboard.items,
                (current) => current.some((item) => item.preview === normalText),
                { timeout: 15000 },
            );
            const stored = items.map((item) => item.preview);
            ctx.expect([privateText, sessionText].map((text) => stored.includes(text))).toEqual([false, false]);
        });
    }, { requires: ["windows"] }),

    test("Private copies: copy link address of a private page is marked", async (ctx) => {
        await withStandIns(ctx, async () => {
            await openPage(ctx, "private", { incognito: true });
            const privateTypes = await copyLinkAddress(ctx, "private");

            await openPage(ctx, "normal");
            const normalTypes = await copyLinkAddress(ctx, "normal");

            ctx.expect({
                private: privateTypes.includes(EXCLUDE_TYPE),
                normal: normalTypes.includes(EXCLUDE_TYPE),
            }).toEqual({ private: true, normal: false });
        });
    }),

    test("Clipboard watcher: a write to a dead watcher does not raise an error in main", async (ctx) => {
        const text = `made-up text after the error ${Date.now()}`;
        await withStandIns(ctx, async () => {
            await enableHistory(ctx);
            const listeners = await inMain(ctx,
                "return globalThis.__clipboardWatch.child.stdin.listenerCount('error');");
            // Stop here without a listener: the emit below would open a native error box.
            ctx.expect(listeners > 0).toBe(true);
            await inMain(ctx, `globalThis.__clipboardWatch.child.stdin.emit('error',
                Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); return true;`);
            await sendCopy(ctx, text);
            await ctx.waitFor(
                (c) => c.app.clipboard.items,
                (items) => items.some((item) => item.preview === text),
                { timeout: 15000 },
            );
        });
    }, { requires: ["windows"] }),
];
