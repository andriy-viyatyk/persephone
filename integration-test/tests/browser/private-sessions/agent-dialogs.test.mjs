// US-2591: an agent does not read the dialogs and notifications of a user's private page. The pages are
// loopback fixtures; main.script makes the input events that window.screen refuses over a private page.
import { test } from "../../../lib/context.mjs";
import { McpClient } from "../../../lib/client.mjs";
import { createTimeouts, MCP_URL } from "../../../lib/config.mjs";
import { pressNativeShortcut } from "../../helpers/shell-helpers.mjs";
import { activatePage, fixturePage, openBrowserPage } from "../helpers.mjs";
import { startRecordingServer } from "../tor/fake-tor.mjs";
import { mainScript, withLinks, withServers } from "./helpers.mjs";

const DIALOG = { dialog: true };
const STAR = '[data-name="url-bookmark-toggle"]';
const EMPTY_BOOKMARKS = '{"links":[],"state":{}}\n';
const BOOKMARKS_SETTING = "browser-incognito-bookmarks-file";
const FIXTURE_TITLE = "US-2080 Storage Fixture";

const slot = (pageId) => `[data-name="page-slot"][data-page-id="${pageId}"]`;
const linkUrls = (ctx) => {
    const base = fixturePage(ctx, "profiles", "storage.html");
    return [`${base}?m=us2591-a`, `${base}?m=us2591-b`];
};

/** DOM work through a script: `window.screen` is refused while a private browser page is visible. */
const dom = (ctx, code) => ctx.call("script.execute", [code], DIALOG);

/** Everything an agent's `call` returns, attention included, as one string. */
async function agentReply(path, args) {
    const client = new McpClient(MCP_URL, createTimeouts());
    await client.connect();
    try {
        const result = await client.rawCall(path, args);
        return JSON.stringify(result.content);
    } finally {
        await client.close();
    }
}

const leaked = (reply, secrets) => secrets.filter((secret) => reply.includes(secret));

async function refusal(operation) {
    try { await operation(); return ""; }
    catch (error) { return String(error.message); }
}

/** A toast that names no page, sent the way the main process sends one. */
async function notify(ctx, message) {
    const payload = JSON.stringify({ message, type: "warning", persistent: true });
    await mainScript(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
        window.webContents.send("eBoardNotify", ${payload});
    }
    return true;`);
}

const alertList = (ctx) => ctx.call("ui.alerts.list", [], DIALOG);
const waitForAlert = (ctx, predicate) => ctx.waitFor(() => alertList(ctx), (items) => items.some(predicate));

async function clearAlerts(ctx) {
    try {
        for (const alert of await alertList(ctx)) await ctx.call("ui.alerts.close", [alert.key], DIALOG);
    } catch { /* cleanup must not hide the test's own error */ }
}

const waitForDialogs = (ctx, count) => ctx.waitFor("dialogs.count", (value) => value === count, DIALOG);

async function clearDialogs(ctx) {
    try {
        for (let attempt = 0; attempt < 5 && await ctx.call("dialogs.count", undefined, DIALOG); attempt += 1) {
            await ctx.call("dialogs[0].cancel", [], DIALOG);
        }
    } catch { /* cleanup must not hide the test's own error */ }
}

/** Wait until the webview that shows `url` has finished loading. */
async function waitForGuest(ctx, url) {
    await ctx.waitFor(() => mainScript(ctx, `return electron.webContents.getAllWebContents()
        .some((c) => c.getURL() === ${JSON.stringify(url)} && !c.isLoading());`), Boolean, { timeout: 15000 });
}

/** The user's own Incognito page on `url`. */
async function userPageOn(ctx, links, url) {
    const before = (await ctx.app.pages.all).filter((page) => page.editor === "browser-view").map((page) => page.id);
    await links.userOpen(url);
    const id = await links.newBrowserPage(before);
    await waitForGuest(ctx, url);
    return id;
}

async function withIncognitoBookmarks(ctx, body) {
    const file = ctx.fixture("us-2591/bookmarks.link.json");
    await ctx.app.fs.write(file, EMPTY_BOOKMARKS);
    const previous = await ctx.app.settings.get(BOOKMARKS_SETTING);
    try {
        await ctx.app.settings.set(BOOKMARKS_SETTING, file);
        await body(file);
    } finally {
        await ctx.app.settings.set(BOOKMARKS_SETTING, previous ?? "");
    }
}

async function clickStar(ctx, pageId) {
    await ctx.waitFor((active) => active.script(`
        const star = document.querySelector('${slot(pageId)} ${STAR}');
        star?.click();
        return Boolean(star);`), (text) => text === "true");
    await waitForDialogs(ctx, 1);
}

/** Run a row of the page menu by DOM clicks and return the text page that it opens. */
async function viewSource(ctx, pageId, owned) {
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.pages.showPage(pageId);
    // The row is disabled until the browser tab knows its address, and an open menu keeps that state: reopen it.
    await ctx.waitFor((active) => active.script(`
        const row = document.querySelector('[data-name="page-menu"] [data-name="view-source"]');
        const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
        (enabled ? row : document.querySelector('${slot(pageId)} [data-name="toolbar-more"]'))?.click();
        return enabled;`), (text) => text === "true");
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id)));
    const id = pages.find((item) => !known.has(item.id)).id;
    owned.pages.push(id);
    return id;
}

/** Click into the text editor of a page with a real input event. */
async function clickEditor(ctx, pageId) {
    const rect = `(() => {
        const lines = document.querySelector('${slot(pageId)} .view-lines');
        if (!lines || !lines.textContent) return null;
        const box = lines.getBoundingClientRect();
        return { x: Math.round(box.x + 80), y: Math.round(box.y + 10) };
    })()`;
    await ctx.waitFor(() => mainScript(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
        const contents = window.webContents;
        const point = await contents.executeJavaScript(${JSON.stringify(rect)});
        if (!point) continue;
        contents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
        contents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
        await new Promise((resolve) => setTimeout(resolve, 200));
        return true;
    }
    return false;`), Boolean);
}

/** Change the text of a text page the way a user does. */
async function typeIntoPage(ctx, pageId) {
    await clickEditor(ctx, pageId);
    await mainScript(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
        const contents = window.webContents;
        if (!await contents.executeJavaScript(${JSON.stringify(`!!document.querySelector('${slot(pageId)}')`)})) continue;
        for (let i = 0; i < 2; i += 1) {
            contents.sendInputEvent({ type: "keyDown", keyCode: "Q" });
            contents.sendInputEvent({ type: "char", keyCode: "Q" });
            contents.sendInputEvent({ type: "keyUp", keyCode: "Q" });
        }
    }
    return true;`);
    await ctx.waitFor((active) => active.script(`return document.querySelector('${slot(pageId)} .view-lines')
        ?.textContent.includes("QQ") === true;`), (text) => text === "true");
}

/** Answer the close question by a DOM click: the user's own answer. */
async function discardAndClose(ctx, pageId) {
    try {
        await clearDialogs(ctx);
        if (!(await ctx.app.pages.all).some((page) => page.id === pageId)) return;
        await ctx.call("pages.closePage", [pageId], DIALOG);
        await dom(ctx, `await new Promise((resolve) => setTimeout(resolve, 500));
            [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Don't Save")?.click();
            return true;`);
        await waitForDialogs(ctx, 0);
    } catch { /* cleanup must not hide the test's own error */ }
}

/** The page's own context menu, opened by a right click in the webview; its items hold page actions. */
async function checkPrivatePageMenu(ctx, url) {
    await mainScript(ctx, `const guest = electron.webContents.getAllWebContents()
            .find((c) => c.getURL() === ${JSON.stringify(url)});
        const point = { x: 30, y: 30, button: "right", clickCount: 1 };
        guest.sendInputEvent({ type: "mouseDown", ...point });
        guest.sendInputEvent({ type: "mouseUp", ...point });
        return true;`);
    try {
        await ctx.waitFor("menus.count", (count) => count === 1, DIALOG);
        const listed = await agentReply("pages.all");
        ctx.expect(leaked(listed, ["Inspect", url])).toEqual([]);
        ctx.expect(listed).toContain("private page");
        ctx.expect(await ctx.call("menus[0].items", undefined, DIALOG)).toEqual([]);
        ctx.expect(await refusal(() => ctx.call("menus[0].click", ["inspect-element"], DIALOG)))
            .toContain("private page");
    } finally {
        await ctx.call("menus[0].close", [], DIALOG);
    }
    await ctx.waitFor("menus.count", (count) => count === 0, DIALOG);
}

export default [
    test("the bookmark dialog of the user's Incognito page is hidden from an agent", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withIncognitoBookmarks(ctx, async (file) => {
                await withLinks(ctx, owned, async (links) => {
                    try {
                        const pageId = await userPageOn(ctx, links, links.urlA);
                        await clickStar(ctx, pageId);
                        const secrets = [links.urlA, "Add Bookmark"];

                        const listed = await agentReply("pages.all");
                        ctx.expect(leaked(listed, secrets)).toEqual([]);
                        ctx.expect(listed).toContain("private page");
                        const dialog = await agentReply("dialogs[0]");
                        ctx.expect(leaked(dialog, secrets)).toEqual([]);
                        ctx.expect(dialog).toContain("private page");
                        ctx.expect(leaked(await agentReply("dialogs[0].href"), [links.urlA])).toEqual([]);
                        ctx.expect(leaked(await agentReply("dialogs[0].linkTitle"), [FIXTURE_TITLE])).toEqual([]);
                        ctx.expect(Boolean(await refusal(() => ctx.call("dialogs[0].click", ["Save"], DIALOG)))).toBe(true);

                        await ctx.app.withOptions(DIALOG).pages.showPage(links.mdId);
                        ctx.expect(await refusal(() => ctx.call("window.screen.snapshot", [], DIALOG)))
                            .toContain("private page");
                        await ctx.call("dialogs[0].cancel", [], DIALOG);
                        await waitForDialogs(ctx, 0);
                        ctx.expect(await ctx.app.fs.read(file)).toBe(EMPTY_BOOKMARKS);
                    } finally {
                        await clearDialogs(ctx);
                    }
                }, linkUrls(ctx));
            });
        });
    }, { requires: ["launch"] }),

    test("the Save changes question of a page taken out of an Incognito page is hidden", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async (links) => {
                let textId;
                try {
                    const pageId = await userPageOn(ctx, links, links.urlA);
                    textId = await viewSource(ctx, pageId, owned);
                    await typeIntoPage(ctx, textId);
                    await ctx.call("pages.closePage", [textId], DIALOG);
                    await waitForDialogs(ctx, 1);
                    const secrets = ["Unsaved", "save the changes"];

                    ctx.expect(leaked(await agentReply("pages.all"), secrets)).toEqual([]);
                    ctx.expect(leaked(await agentReply("dialogs[0]"), secrets)).toEqual([]);
                    ctx.expect(Boolean(await refusal(() => ctx.call("dialogs[0].click", ["Don't Save"], DIALOG)))).toBe(true);
                    await ctx.call("dialogs[0].cancel", [], DIALOG);
                    await waitForDialogs(ctx, 0);
                    ctx.expect((await ctx.app.pages.all).some((page) => page.id === textId)).toBe(true);
                } finally {
                    if (textId) await discardAndClose(ctx, textId);
                }
            }, linkUrls(ctx));
        });
    }, { requires: ["launch"] }),

    test("a notification over the user's private page reaches no agent reader", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async (links) => {
                const marker = "us2591-secret";
                try {
                    await ctx.call("ui.alerts.closeAll", []);
                    await userPageOn(ctx, links, links.urlA);
                    await checkPrivatePageMenu(ctx, links.urlA);
                    await notify(ctx, marker);
                    const list = await ctx.waitFor(() => alertList(ctx), (items) => items.length > 0);
                    await ctx.app.pages.showPage(links.mdId);

                    ctx.expect(leaked(await agentReply("ui.alerts.list", []), [marker])).toEqual([]);
                    ctx.expect(leaked(await agentReply("script.execute",
                        ["return JSON.stringify(app.ui.alerts.list());"]), [marker])).toEqual([]);
                    ctx.expect(leaked(await agentReply("events.recent", [50]), [marker])).toEqual([]);
                    ctx.expect(list.map((alert) => alert.hidden)).toEqual([true]);
                    ctx.expect(await refusal(() => ctx.call("window.screen.snapshot", []))).toContain("private page");
                    await ctx.call("ui.alerts.closeAll", []);
                    ctx.expect((await alertList(ctx)).length).toBe(1);
                    await ctx.call("ui.alerts.close", [list[0].key]);
                    ctx.expect((await alertList(ctx)).length).toBe(0);
                    await ctx.call("window.screen.snapshot", []);
                } finally {
                    await clearAlerts(ctx);
                }
            }, linkUrls(ctx));
        });
    }, { requires: ["launch"] }),

    test("a user's own script still reads a hidden notification", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withLinks(ctx, owned, async (links) => {
                const marker = "us2591-own-script";
                const script = ctx.fixture("us-2591/read-alerts.js");
                const output = ctx.fixture("us-2591/read-alerts.json");
                await ctx.app.fs.write(output, "");
                await ctx.app.fs.write(script, `await app.fs.write(${JSON.stringify(output)},
                    JSON.stringify(app.ui.alerts.list()));\n`);
                let known;
                try {
                    await userPageOn(ctx, links, links.urlA);
                    await notify(ctx, marker);
                    await ctx.waitFor(() => alertList(ctx), (items) => items.length > 0);
                    known = new Set((await ctx.app.pages.all).map((page) => page.id));
                    await ctx.app.pages.openFile(script);
                    const pages = await ctx.waitFor((active) => active.app.pages.all,
                        (items) => items.some((item) => !known.has(item.id)));
                    const scriptPage = pages.find((item) => !known.has(item.id)).id;
                    await ctx.app.pages.showPage(scriptPage);
                    await clickEditor(ctx, scriptPage);
                    await pressNativeShortcut(ctx, "F5", []);
                    await ctx.waitFor(() => ctx.app.fs.read(output), (text) => text.includes(marker));
                } finally {
                    await clearAlerts(ctx);
                    if (known) {
                        owned.pages.push(...(await ctx.app.pages.all)
                            .filter((page) => !known.has(page.id)).map((page) => page.id));
                    }
                }
            }, linkUrls(ctx));
        });
    }, { requires: ["launch"] }),

    test("dialogs and notifications of normal and agent pages stay visible", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            await withIncognitoBookmarks(ctx, async () => {
                await withLinks(ctx, owned, async (links) => {
                    let textId;
                    try {
                        const url = fixturePage(ctx, "profiles", "storage.html");
                        const agentPage = await openBrowserPage(ctx, url, { incognito: true });
                        owned.pages.push(agentPage.id);
                        await activatePage(ctx, agentPage.id);
                        await clickStar(ctx, agentPage.id);
                        ctx.expect(await ctx.call("dialogs[0].href", undefined, DIALOG)).toBe(url);
                        await ctx.call("dialogs[0].cancel", [], DIALOG);
                        await waitForDialogs(ctx, 0);

                        await userPageOn(ctx, links, links.urlA);
                        await dom(ctx, `app.ui.notify("us2591-mine", "warning");
                            app.ui.confirm("us2591-question");
                            return true;`);
                        await waitForDialogs(ctx, 1);
                        await waitForAlert(ctx, (alert) => alert.message === "us2591-mine");
                        ctx.expect(await ctx.call("dialogs[0].message", undefined, DIALOG)).toBe("us2591-question");
                        await ctx.call("dialogs[0].cancel", [], DIALOG);
                        await waitForDialogs(ctx, 0);
                        await clearAlerts(ctx);

                        textId = await viewSource(ctx, agentPage.id, owned);
                        await typeIntoPage(ctx, textId);
                        await ctx.call("pages.closePage", [textId], DIALOG);
                        await waitForDialogs(ctx, 1);
                        ctx.expect(await ctx.call("dialogs[0].title", undefined, DIALOG)).toBe("Unsaved Changes");
                        await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
                        await waitForDialogs(ctx, 0);
                        textId = undefined;
                    } finally {
                        await clearDialogs(ctx);
                        await clearAlerts(ctx);
                        if (textId) await discardAndClose(ctx, textId);
                    }
                }, linkUrls(ctx));
            });
        });
    }, { requires: ["launch"] }),

    test("a notification of a normal page stays visible", async (ctx) => {
        await withServers(ctx, async ({ owned }) => {
            const anchor = await ctx.app.pages.addEmptyPage();
            owned.pages.push(anchor.id);
            try {
                await activatePage(ctx, anchor.id);
                await notify(ctx, "us2591-plain");
                const list = await waitForAlert(ctx, (alert) => alert.message === "us2591-plain");
                ctx.expect(Boolean(list.find((alert) => alert.message === "us2591-plain").hidden)).toBe(false);
            } finally {
                await clearAlerts(ctx);
            }
        });
    }, { requires: ["launch"] }),

    test("the native alert of a user's Incognito page has no title for an agent", async (ctx) => {
        const server = await startRecordingServer((request, response) => {
            response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            response.end(`<!doctype html><title>US-2591</title><body style="margin:0">
                <button style="width:200px;height:100px" onclick="alert('us2591-native')">alert</button></body>`);
        });
        const host = `127.0.0.1:${server.port}`;
        const url = `http://${host}/alert`;
        try {
            await withServers(ctx, async ({ owned }) => {
                await withLinks(ctx, owned, async (links) => {
                    try {
                        await userPageOn(ctx, links, url);
                        await mainScript(ctx, `const guest = electron.webContents.getAllWebContents()
                                .find((c) => c.getURL() === ${JSON.stringify(url)});
                            const point = { x: 50, y: 50, button: "left", clickCount: 1 };
                            guest.sendInputEvent({ type: "mouseDown", ...point });
                            guest.sendInputEvent({ type: "mouseUp", ...point });
                            return true;`);
                        await ctx.waitFor("windows[0].nativeDialog.open", (open) => open === true, DIALOG);
                        ctx.expect(leaked(await agentReply("windows[0].nativeDialog.title"), [host])).toEqual([]);
                        ctx.expect(leaked(await agentReply("pages.all"), [host])).toEqual([]);
                    } finally {
                        try {
                            if (await ctx.call("windows[0].nativeDialog.open", undefined, DIALOG)) {
                                await ctx.call("windows[0].nativeDialog.dismiss", [], DIALOG);
                            }
                        } catch { /* cleanup must not hide the test's own error */ }
                    }
                }, [url, `${url}?b`]);
            });
        } finally {
            await server.close();
        }
    }, { requires: ["windows", "launch"] }),
];
