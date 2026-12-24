// The end of a private session ends its downloads and handles (US-2588). The native Save dialog is never
// opened: it is either the test instance's folder or a stand-in in main. Every server is on loopback.
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { profileFolder } from "../../helpers/profile-scan.mjs";
import { holdDownloadDialogs } from "../../helpers/save-dialog.mjs";
import { clickTabMenuItem, openTabMenu } from "../../helpers/shell-helpers.mjs";
import { moveToNewWindow } from "../../core/documents/helpers.mjs";
import { activatePage, fixturePage, openBrowserPage } from "../helpers.mjs";

const DOWNLOAD_LINE = "Persephone download fixture.\n";
const HELD = { dialog: true };
const QUESTION = "Downloads";
/** About 40 seconds: longer than every step of a test that needs a running download. */
const slowHref = (name) => `/download?name=${name}&bytes=65536&chunks=200&ms=200`;

const member = (prefix, pageId, path_) => `${prefix}pages[${JSON.stringify(pageId)}].${path_}`;

async function main(ctx, code) {
    const outcome = await ctx.call("main.script.execute", [code], HELD);
    ctx.expect({ isError: outcome.isError, error: outcome.isError ? outcome.result : undefined })
        .toEqual({ isError: false, error: undefined });
    return outcome.result;
}

async function withMainScripts(ctx, body) {
    const enabled = await ctx.app.settings.get("main.scripting.enabled");
    if (!enabled) await ctx.app.settings.set("main.scripting.enabled", true);
    try {
        await body();
    } finally {
        if (!enabled) await ctx.app.settings.set("main.scripting.enabled", enabled);
    }
}

/** Main's records of the downloads whose URL holds `name`; private ones are not in `app.downloads`. */
const records = (ctx, name) => main(ctx, `return [...downloadService.downloads.values()]
    .filter((r) => r.entry.url.includes(${JSON.stringify(name)}))
    .map((r) => ({ status: r.entry.status, private: r.entry.privateOwnerId !== undefined, temp: r.tempPath,
        transfer: r.item && [r.item.getState(), r.item.getReceivedBytes(), r.item.isPaused()] }));`);

const waitForRecords = (ctx, name, ready, timeout = 10000) =>
    ctx.waitFor(() => records(ctx, name), ready, { timeout });

/** Click a download link of the page, after pointing it at `href`. */
async function startDownload(ctx, pageId, href, { prefix = "", selector = "#download-slow" } = {}) {
    await ctx.call(member(prefix, pageId, "editor.waitFor"), [{ selector }], HELD);
    await ctx.call(member(prefix, pageId, "editor.evaluate"),
        [`() => { document.querySelector(${JSON.stringify(selector)}).href = ${JSON.stringify(href)}; }`], HELD);
    await ctx.call(member(prefix, pageId, "editor.click"), [selector], HELD);
}

/** A running download whose temp file exists. */
async function runningDownload(ctx, name) {
    const [record] = await waitForRecords(ctx, name,
        (items) => items.length === 1 && items[0].status === "downloading" && fs.existsSync(items[0].temp));
    return record;
}

const dialogTitle = (ctx, prefix = "") => ctx.call(`${prefix}dialogs[0].title`, undefined, HELD).catch(() => null);
const clickDialog = (ctx, button, prefix = "") => ctx.call(`${prefix}dialogs[0].click`, [button], HELD);

const pageExists = async (ctx, pageId, prefix = "") =>
    (await ctx.call(`${prefix}pages.all`, undefined, HELD)).some((page) => page.id === pageId);

/** Wait until the question is up, or until what it should have guarded is already gone. */
async function questionOr(ctx, gone, prefix = "") {
    const seen = await ctx.waitFor(async () => {
        const title = await dialogTitle(ctx, prefix);
        if (title) return { title };
        return (await gone()) ? { title: null } : null;
    }, (value) => value !== null, { timeout: 10000 });
    return seen.title;
}

/** Ask to close a page; returns the title of the question, or null when it closed without one. */
async function askToClose(ctx, pageId) {
    await ctx.call("pages.closePage", [pageId], HELD);
    return questionOr(ctx, async () => !(await pageExists(ctx, pageId)));
}

/** Cleanup: close a page and answer the question; never throws. */
async function forceClose(ctx, pageId, prefix = "") {
    if (!pageId) return;
    try {
        if (await dialogTitle(ctx, prefix)) await ctx.call(`${prefix}dialogs[0].cancel`, [], HELD);
        if (!(await pageExists(ctx, pageId, prefix))) return;
        await ctx.call(`${prefix}pages.closePage`, [pageId], HELD);
        if (await questionOr(ctx, async () => !(await pageExists(ctx, pageId, prefix)), prefix)) {
            await clickDialog(ctx, "Yes", prefix);
        }
    } catch { /* cleanup must not hide the test's own error */ }
}

/** Cleanup: stop what still runs, so that no download outlives its test. */
async function cancelDownloads(ctx, name) {
    try {
        await main(ctx, `for (const r of [...downloadService.downloads.values()]) {
            if (r.entry.url.includes(${JSON.stringify(name)})) downloadService.cancelDownload(r.entry.id);
        }
        return true;`);
    } catch { /* cleanup must not hide the test's own error */ }
}

const openPrivate = (ctx) => openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"), { incognito: true });

async function windowStatus(ctx, index) {
    try {
        return await ctx.call(`windows[${index}].status`, undefined, HELD);
    } catch {
        return "gone";
    }
}

/**
 * The runner stops on a dialog of any window but its own, so the question of a second window is read and answered
 * from main. `label` clicks that button; without it, returns the dialog's text, or null when there is none.
 */
const questionIn = (ctx, windowId, label) => main(ctx, `const target = electron.BrowserWindow.fromId(${windowId});
    if (!target || target.isDestroyed()) return null;
    return target.webContents.executeJavaScript(${JSON.stringify(`(() => {
        const dialog = document.querySelector("[data-name*=dialog], [role=dialog]");
        const label = ${JSON.stringify(label ?? null)};
        if (dialog && label) [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === label)?.click();
        return dialog ? dialog.textContent : null;
    })()`)});`);

async function targetFolder(ctx, name) {
    const folder = ctx.fixture(`us-2588/${name}`);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    return folder;
}

async function startServer(handle) {
    const server = createServer(handle);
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

export default [
    test("closing a private page with a running download asks", (ctx) => withMainScripts(ctx, async () => {
        const name = "us2588-close.txt";
        let page;
        try {
            page = await openPrivate(ctx);
            await startDownload(ctx, page.id, slowHref(name));
            const record = await runningDownload(ctx, name);
            ctx.expect(record.private).toBe(true);

            ctx.expect(await askToClose(ctx, page.id)).toBe(QUESTION);
            await clickDialog(ctx, "Cancel");
            ctx.expect(await pageExists(ctx, page.id)).toBe(true);
            ctx.expect((await records(ctx, name)).map((item) => item.status)).toEqual(["downloading"]);

            ctx.expect(await askToClose(ctx, page.id)).toBe(QUESTION);
            await clickDialog(ctx, "Yes");
            await ctx.waitFor(() => pageExists(ctx, page.id), (value) => value === false);
            await waitForRecords(ctx, name, (items) => items.length === 0);
            await ctx.waitFor(() => fs.existsSync(record.temp), (value) => value === false);
            ctx.expect(fs.existsSync(path.join(await profileFolder(ctx), "test-downloads", name))).toBe(false);
        } finally {
            await cancelDownloads(ctx, name);
            await forceClose(ctx, page?.id);
        }
    })),

    test("a queued private download gets no dialog after the page is closed", (ctx) => withMainScripts(ctx, async () => {
        const marker = "us2588-queued";
        const folder = await targetFolder(ctx, "queued");
        const target = path.join(folder, "first.txt");
        let page;
        let dialogs;
        try {
            page = await openPrivate(ctx);
            dialogs = await holdDownloadDialogs(ctx);
            await startDownload(ctx, page.id, `/download?name=${marker}-a.txt`, { selector: "#download-complete" });
            await ctx.waitFor(() => dialogs.calls(), (calls) => calls.length === 1);
            await startDownload(ctx, page.id, `/download?name=${marker}-b.txt`, { selector: "#download-open" });
            const both = await waitForRecords(ctx, marker, (items) => items.length === 2
                && items.every((item) => item.status === "awaitingPath" && fs.existsSync(item.temp)));
            const [queued] = await records(ctx, `${marker}-b.txt`);
            ctx.expect(both.every((item) => item.private)).toBe(true);

            const question = await askToClose(ctx, page.id);
            if (question) await clickDialog(ctx, "Yes");
            await ctx.waitFor(() => pageExists(ctx, page.id), (value) => value === false);
            const afterClose = {
                queuedRecords: (await records(ctx, `${marker}-b.txt`)).length,
                queuedTemp: fs.existsSync(queued.temp),
                openRecords: (await records(ctx, `${marker}-a.txt`)).length,
            };

            await dialogs.answer(0, target);
            await ctx.waitFor(() => fs.existsSync(target), Boolean);
            // Give a queued dialog the time to open.
            const from = Date.now();
            await ctx.waitFor(() => Date.now() - from > 1000, Boolean);
            const dialogCount = (await dialogs.calls()).length;
            ctx.expect({ question, ...afterClose, dialogCount })
                .toEqual({ question: QUESTION, queuedRecords: 0, queuedTemp: false, openRecords: 1, dialogCount: 1 });
            ctx.expect(fs.readFileSync(target, "utf8")).toBe(DOWNLOAD_LINE);
            await waitForRecords(ctx, marker, (items) => items.length === 0);
        } finally {
            await dialogs?.restore();
            await cancelDownloads(ctx, marker);
            await forceClose(ctx, page?.id);
        }
    })),

    test("a private Save dialog does not add to the recent files", (ctx) => withMainScripts(ctx, async () => {
        const marker = "us2588-recent";
        const url = fixturePage(ctx, "downloads", "index.html");
        let privatePage;
        let normalPage;
        let dialogs;
        try {
            privatePage = await openPrivate(ctx);
            normalPage = await openBrowserPage(ctx, url);
            dialogs = await holdDownloadDialogs(ctx);
            const skipsRecent = [];
            for (const [index, page] of [privatePage, normalPage].entries()) {
                await startDownload(ctx, page.id, `/download?name=${marker}-${index}.txt`, { selector: "#download-complete" });
                const calls = await ctx.waitFor(() => dialogs.calls(), (items) => items.length === index + 1);
                skipsRecent.push(Boolean(calls[index].options?.properties?.includes("dontAddToRecent")));
                await dialogs.answer(index);
                await waitForRecords(ctx, `${marker}-${index}.txt`, (items) => items.length === 0);
            }
            ctx.expect(skipsRecent).toEqual([true, false]);
        } finally {
            await dialogs?.restore();
            await cancelDownloads(ctx, marker);
            await forceClose(ctx, privatePage?.id);
            await forceClose(ctx, normalPage?.id);
        }
    })),

    test("a popup's download dialog belongs to the app window", (ctx) => withMainScripts(ctx, async () => {
        const name = "us2588-popup.txt";
        const server = await startServer((request, response) => {
            const { pathname } = new URL(request.url, "http://127.0.0.1");
            if (pathname === "/file") {
                response.writeHead(200, {
                    "content-type": "application/octet-stream",
                    "content-disposition": `attachment; filename="${name}"`,
                });
                return response.end("popup download");
            }
            response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            response.end(pathname === "/popup"
                ? `<!doctype html><title>US-2588 Popup</title><a id="file" href="/file?${name}">File</a>`
                : `<!doctype html><title>US-2588 Parent</title><button id="open" onclick="window.open('/popup','_blank','width=640,height=520')">Open popup</button>`);
        });
        let page;
        let dialogs;
        try {
            page = await openBrowserPage(ctx, `${server.url}/parent`);
            await page.editor.click("#open");
            const popups = await ctx.waitFor((active) => active.app.pages[page.id].editor.popups,
                (items) => items.some((item) => item.url.endsWith("/popup") && !item.loading), { timeout: 10000 });
            const popup = popups.find((item) => item.url.endsWith("/popup"));
            const appWindowId = await main(ctx,
                "return openWindows.windows.find((w) => !w.boardRoot && w.window).window.window.id;");
            dialogs = await holdDownloadDialogs(ctx);
            await ctx.call(member("", page.id, "editor.click"), ["#file", { tabId: popup.id }], HELD);
            const calls = await ctx.waitFor(() => dialogs.calls(), (items) => items.length === 1);
            ctx.expect(calls[0].parentId).toBe(appWindowId);
        } finally {
            await dialogs?.restore();
            await cancelDownloads(ctx, name);
            await forceClose(ctx, page?.id);
            await server.close();
        }
    })),

    test("a download that does not fit the Save dialog queue is reported", (ctx) => withMainScripts(ctx, async () => {
        const marker = "us2588-full";
        let page;
        let dialogs;
        try {
            await ctx.app.ui.alerts.closeAll();
            page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"));
            dialogs = await holdDownloadDialogs(ctx);
            for (let index = 1; index <= 3; index++) {
                await startDownload(ctx, page.id, `/download?name=${marker}-${index}.txt`, { selector: "#download-complete" });
                await waitForRecords(ctx, marker, (items) => items.length === index);
            }
            await startDownload(ctx, page.id, `/download?name=${marker}-4.txt`, { selector: "#download-complete" });
            await ctx.waitFor(() => ctx.call("ui.alerts.list", [], HELD),
                (alerts) => alerts.some((alert) => alert.message.includes("waiting for a Save dialog")), { timeout: 5000 });
            ctx.expect((await records(ctx, marker)).length).toBe(3);
        } finally {
            await dialogs?.restore();
            await cancelDownloads(ctx, marker);
            await forceClose(ctx, page?.id);
            try { await ctx.app.downloads.clearCompleted(); } catch { /* cleanup only */ }
        }
    })),

    test("closing a window with a private download asks", (ctx) => withMainScripts(ctx, async () => {
        const name = "us2588-window.txt";
        let anchor;
        let index;
        let pageId;
        try {
            anchor = (await ctx.app.pages.addEmptyPage()).id;
            index = await moveToNewWindow(ctx, anchor);
            const prefix = `windows[${index}].`;
            await ctx.call(`${prefix}pages.showBrowserPage`,
                [{ incognito: true, url: fixturePage(ctx, "downloads", "index.html") }]);
            const pages = await ctx.waitFor(() => ctx.call(`${prefix}pages.all`),
                (items) => items.some((item) => item.editor === "browser-view"), { timeout: 15000 });
            pageId = pages.find((item) => item.editor === "browser-view").id;
            await startDownload(ctx, pageId, slowHref(name), { prefix });
            const record = await runningDownload(ctx, name);
            const windowId = await ctx.call(`${prefix}windowId`);
            const closed = async () => (await windowStatus(ctx, index)) !== "open";
            const askToCloseWindow = async () => {
                await ctx.call(`${prefix}window.close`, [], HELD);
                const seen = await ctx.waitFor(async () => {
                    const text = await questionIn(ctx, windowId);
                    if (text) return { text };
                    return (await closed()) ? { text: null } : null;
                }, (value) => value !== null, { timeout: 10000 });
                return seen.text?.startsWith(QUESTION) ?? false;
            };

            ctx.expect(await askToCloseWindow()).toBe(true);
            await questionIn(ctx, windowId, "Cancel");
            await ctx.waitFor(() => questionIn(ctx, windowId), (text) => text === null);
            ctx.expect(await windowStatus(ctx, index)).toBe("open");
            ctx.expect((await records(ctx, name)).map((item) => item.status)).toEqual(["downloading"]);

            ctx.expect(await askToCloseWindow()).toBe(true);
            await questionIn(ctx, windowId, "Yes");
            await ctx.waitFor(closed, Boolean, { timeout: 10000 });
            await waitForRecords(ctx, name, (items) => items.length === 0);
            await ctx.waitFor(() => fs.existsSync(record.temp), (value) => value === false);
        } finally {
            await cancelDownloads(ctx, name);
            if (index !== undefined && (await windowStatus(ctx, index)) === "open") {
                // Without a download the window closes, and a question still open is answered first.
                try {
                    await questionIn(ctx, await ctx.call(`windows[${index}].windowId`), "Cancel");
                    await ctx.call(`windows[${index}].window.close`, [], HELD);
                } catch { /* already closed */ }
            }
            await forceClose(ctx, anchor);
        }
    })),

    test("moving a private page with a running download asks", (ctx) => withMainScripts(ctx, async () => {
        const name = "us2588-move.txt";
        let page;
        let anchor;
        try {
            anchor = (await ctx.app.pages.addEmptyPage()).id;
            page = await openPrivate(ctx);
            await startDownload(ctx, page.id, slowHref(name));
            await runningDownload(ctx, name);
            await activatePage(ctx, anchor);

            await openTabMenu(ctx, page.id);
            await clickTabMenuItem(ctx, "page-tab-open-in-new-window");
            ctx.expect(await questionOr(ctx, async () => !(await pageExists(ctx, page.id)))).toBe(QUESTION);
            await clickDialog(ctx, "Cancel");
            // The window that the move created is taken back.
            await ctx.waitFor(() => main(ctx,
                "return openWindows.windows.filter((w) => !w.boardRoot && w.window).length;"), (count) => count === 1,
                { timeout: 10000 });
            ctx.expect(await pageExists(ctx, page.id)).toBe(true);
            ctx.expect((await records(ctx, name)).map((item) => item.status)).toEqual(["downloading"]);
        } finally {
            await cancelDownloads(ctx, name);
            await forceClose(ctx, page?.id);
            // On a failure the page may be in the new window.
            for (let index = 1; page && index < 8; index++) {
                if ((await windowStatus(ctx, index)) !== "open") continue;
                await forceClose(ctx, page.id, `windows[${index}].`);
                try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* already closed */ }
            }
            await forceClose(ctx, anchor);
        }
    })),

    test("the end of a private session ends its session-src handles", async (ctx) => {
        // The one URL that the fixture board claims.
        const href = `/download?name=us2443-claim.txt&m=us2588-${Date.now()}`;
        const root = fixtureBoard(ctx, "download-claim");
        let page;
        let boardPageId;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openPrivate(ctx);
            await ctx.script(`
                const { ipcRenderer } = require("electron");
                const listener = (_event, data) => { window.__us2588 = data.sessionHandle; };
                window.__us2588Stop = () => ipcRenderer.removeListener("eOpenClaimedBrowserDownload", listener);
                ipcRenderer.on("eOpenClaimedBrowserDownload", listener);
                return true;
            `);
            const known = new Set((await ctx.app.pages.all).map((item) => item.id));
            await startDownload(ctx, page.id, href, { selector: "#download-open" });
            const pages = await ctx.waitFor((active) => active.app.pages.all,
                (items) => items.some((item) => !known.has(item.id)), { timeout: 15000 });
            boardPageId = pages.find((item) => !known.has(item.id)).id;
            const handle = await ctx.waitFor(() => ctx.script("return window.__us2588 || null;"), Boolean);
            const target = JSON.stringify(ctx.httpUrl(href));
            // A script result arrives as text.
            const status = async () => Number(await ctx.script(`
                const response = await window.fetch("session-src://${handle}/?u=" + encodeURIComponent(${target}));
                await response.text();
                return response.status;
            `));
            ctx.expect(await status()).toBe(200);

            await ctx.app.pages.closePage(page.id);
            let last;
            // The release reaches main after the page is gone.
            await ctx.waitFor(async () => (last = await status()), (value) => value === 403, { timeout: 5000 })
                .catch(() => {});
            ctx.expect(last).toBe(403);
        } finally {
            await ctx.script("window.__us2588Stop?.(); delete window.__us2588Stop; delete window.__us2588; return true;")
                .catch(() => {});
            if (boardPageId) { try { await ctx.app.pages.closePage(boardPageId); } catch { /* already closed */ } }
            await forceClose(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),
];
