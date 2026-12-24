import { createServer } from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";
import { userData } from "../../boards/helpers.mjs";
import { moveToNewWindow } from "../../core/documents/helpers.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { clearProfileData, deleteProfile } from "./helpers.mjs";

const ADD_BOOKMARK_TITLE = "Add Bookmark";
const EDIT_BOOKMARK_TITLE = "Edit Bookmark";
const DELETE_LINK_TITLE = "Delete Link";
const STORAGE_KEY = "us2080-profile-storage";
const EMPTY_BOOKMARKS = '{"links":[],"state":{}}\n';
const STAR = '[data-name="url-bookmark-toggle"]';
const BOOKMARKS = '[data-name="toolbar-bookmarks"]';

function uniqueProfileName(profiles) {
    const names = new Set(profiles.map((profile) => profile.name));
    let suffix = 1;
    while (names.has(`US-2080 Browser Profile ${suffix}`)) suffix += 1;
    return `US-2080 Browser Profile ${suffix}`;
}

async function resetBookmarksFile(ctx, path) {
    await ctx.app.fs.write(path, EMPTY_BOOKMARKS);
}

async function readBookmarks(ctx, path, predicate = () => true) {
    return await ctx.waitFor(async (activeContext) => {
        // callText preserves the file string so JSON.parse reads the exact persisted document.
        const contents = await activeContext.callText("fs.read", [path]);
        // The app may be mid-write; an unparsable read is "not yet", not a failure.
        try { return JSON.parse(contents); } catch { return {}; }
    }, predicate, { timeout: 10000 });
}

async function dialogProperty(ctx, property) {
    return await ctx.call(`dialogs[0].${property}`, [], { dialog: true });
}

async function saveBookmarkDialog(ctx) {
    await ctx.call("dialogs[0].click", ["Save"], { dialog: true });
}

async function cancelPendingDialog(ctx) {
    try {
        await ctx.call("dialogs[0].cancel", [], { dialog: true });
    } catch {
        // No pending dialog is already clean.
    }
}

async function closePendingMenu(ctx) {
    try {
        await ctx.call("menus[0].close", [], { dialog: true });
    } catch {
        // No open popup menu is already clean.
    }
}

async function restoreSetting(ctx, key, value) {
    try {
        await ctx.app.settings.set(key, value);
    } catch {
        // Preserve the test result if settings cleanup cannot complete.
    }
}

async function openBookmark(ctx, page, title, url) {
    await activatePage(ctx, page.id);
    await ctx.call("window.screen.click", [STAR], { dialog: true });
    const dialogTitle = await ctx.waitFor(
        (activeContext) => dialogProperty(activeContext, "title").catch(() => ""),
        (value) => value === ADD_BOOKMARK_TITLE,
    );
    ctx.expect(dialogTitle).toBe(ADD_BOOKMARK_TITLE);
    ctx.expect(await dialogProperty(ctx, "linkTitle")).toBe(title);
    ctx.expect(await dialogProperty(ctx, "href")).toBe(url);
    await saveBookmarkDialog(ctx);
}

async function openBookmarksDrawer(ctx, page, expectedTitle) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.click(BOOKMARKS);
    await activatePage(ctx, page.id);
    await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.snapshot(),
        (snapshot) => snapshot.includes(expectedTitle),
    );
    await activatePage(ctx, page.id);
    return await ctx.app.window.screen.evaluate(
        // Inactive pages stay mounted; read the drawer of the visible (active) page only. innerText, not
        // textContent: the virtualized lists keep recycled rows attached but hidden.
        "() => [...document.querySelectorAll('[data-name=bookmarks-drawer-root]')].find((element) => element.offsetParent)?.innerText ?? ''",
    );
}

const PRIVATE_MARKER = "us2438-private";

async function startNetworkLogServer() {
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        const marker = url.searchParams.get("m") ?? "";
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        if (url.pathname === "/page") {
            response.end(`<!doctype html><title>US-2438 Page</title><body><button id="open" onclick="window.open('/popup?m=us2438-private-popup','_blank','width=400,height=300')">Open popup</button><output id="ready">${marker}</output></body>`);
        } else if (url.pathname === "/popup") {
            response.end("<!doctype html><title>US-2438 Popup</title><body><script>fetch('/echo?m=us2438-private-popup').then((r) => r.text()).then(() => { document.title = 'US-2438 Popup done'; });</script></body>");
        } else {
            response.end("echo");
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections?.();
        }),
    };
}

async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError).toBe(false);
    return result.result;
}

/** A proxy that lets nothing through, so a search records its text and never reaches the search engine. */
async function startDeadProxy() {
    const server = createServer((_request, response) => { response.writeHead(502); response.end(); });
    server.on("connect", (_request, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        port: server.address().port,
        close: () => new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

/** A made-up profile behind a dead proxy, its history file, and cleanup of the pages and windows the test added. */
async function withHistoryProfile(ctx, body) {
    const profiles = await ctx.app.settings.get("browser-profiles");
    const name = `US-2551 ${Date.now().toString(36)}`;
    const proxy = await startDeadProxy();
    const windows = new Set();
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    const addProfile = () => ctx.app.settings.set("browser-profiles", [
        ...profiles,
        { name, color: "Dodger Blue", network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port: proxy.port } },
    ]);
    const file = path.join(await userData(ctx), "data", `browserSearchHistory-${name}.txt`);
    const history = async () => (await ctx.app.fs.exists(file)) ? await ctx.callText("fs.read", [file]) : "";
    const waitForHistory = (...parts) => ctx.waitFor(history,
        (content) => parts.every((part) => content.includes(part)), { timeout: 15000 });
    try {
        await addProfile();
        await body({ name, file, addProfile, history, waitForHistory, windows });
    } finally {
        await cancelPendingDialog(ctx);
        for (const index of windows) {
            try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* already closed */ }
        }
        await closeOwnedPages(ctx, (await ctx.app.pages.all).map((page) => page.id).filter((id) => !known.has(id)));
        await restoreSetting(ctx, "browser-profiles", profiles);
        await proxy.close();
    }
}

export default [
    test("deleting a browser profile deletes its search history", async (ctx) => {
        await withHistoryProfile(ctx, async ({ name, file, addProfile, history, waitForHistory }) => {
            const url = fixturePage(ctx, "profiles", "storage.html");
            const page = await openBrowserPage(ctx, url, { profile: name });
            await waitForHistory("127.0.0.1");
            await page.editor.navigate("us2551 secret words");
            await waitForHistory("us2551 secret words", "127.0.0.1");
            await ctx.app.pages.closePage(page.id);

            await deleteProfile(ctx, name);
            await ctx.waitFor(() => ctx.app.fs.exists(file), (exists) => !exists);

            await addProfile();
            await openBrowserPage(ctx, url, { profile: name });
            await waitForHistory("127.0.0.1");
            ctx.expect((await history()).includes("us2551")).toBe(false);
        });
    }),

    test("clearing a profile's data clears its search history in every window", async (ctx) => {
        await withHistoryProfile(ctx, async ({ name, file, history, waitForHistory, windows }) => {
            const url = fixturePage(ctx, "profiles", "storage.html");
            const anchor = (await ctx.app.pages.addEmptyPage()).id;
            const page = await openBrowserPage(ctx, url, { profile: name });
            await waitForHistory("127.0.0.1");
            await page.editor.navigate("us2551 first window");
            await waitForHistory("us2551 first window");

            await activatePage(ctx, anchor);
            const index = await moveToNewWindow(ctx, anchor);
            windows.add(index);
            await ctx.call(`windows[${index}].pages.showBrowserPage`, [{ profileName: name, url }]);
            const pages = await ctx.waitFor(() => ctx.call(`windows[${index}].pages.all`),
                (items) => items.some((item) => item.editor === "browser-view"), { timeout: 15000 });
            const other = `windows[${index}].pages[${JSON.stringify(pages.find((item) => item.editor === "browser-view").id)}]`;
            const loaded = () => ctx.waitFor(() => ctx.call(`${other}.editor.tabs`),
                (tabs) => tabs.some((tab) => tab.url === url), { timeout: 15000 });
            await loaded();
            await ctx.call(`${other}.editor.navigate`, ["us2551 second window"]);
            await waitForHistory("us2551 first window", "us2551 second window");

            await clearProfileData(ctx, name);
            await ctx.waitFor(() => ctx.app.fs.exists(file), (exists) => !exists);

            await ctx.call(`${other}.editor.navigate`, [`${url}?after=1`]);
            await waitForHistory("127.0.0.1");
            ctx.expect((await history()).includes("us2551")).toBe(false);
        });
    }, { requires: ["launch"] }),

    test("main.networkLog never shows an Incognito page or its popup", async (ctx) => {
        const server = await startNetworkLogServer();
        const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
        let privatePage;
        let ordinaryPage;
        try {
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
            // Registration keys of private pages are not visible to agents, so capture them in main.
            await mainScript(ctx, `const keys = [];
                const listener = (_event, request) => keys.push(request.tabId + "/" + request.internalTabId);
                electron.ipcMain.on("browser:register", listener);
                globalThis.__us2438 = { keys, listener };
                return true;`);
            privatePage = await openBrowserPage(ctx, `${server.url}/page?m=${PRIVATE_MARKER}`, { incognito: true });
            await privatePage.editor.waitFor({ selector: "#open" });
            const captured = await mainScript(ctx, "[...new Set(globalThis.__us2438.keys)]");
            ctx.expect(captured.length).toBe(1);
            const privateKey = captured[0];
            await privatePage.editor.click("#open");
            // The popup's title changes only after its fetch finished, so its requests are logged.
            await ctx.waitFor(
                () => mainScript(ctx, "electron.BrowserWindow.getAllWindows().map((window) => window.getTitle())"),
                (titles) => titles.some((title) => title.includes("US-2438 Popup done")),
                { timeout: 10000 },
            );

            ordinaryPage = await openBrowserPage(ctx, `${server.url}/page?m=us2438-ordinary`);
            await ordinaryPage.editor.waitFor({ selector: "#open" });

            const readLogs = async () => {
                const logs = [];
                for (const { key } of await ctx.app.main.networkLog.keys) {
                    logs.push({ key, urls: JSON.stringify(await ctx.app.main.networkLog.get(key, 200)) });
                }
                return logs;
            };
            const logs = await ctx.waitFor(readLogs, (items) => items.some((item) => item.urls.includes("us2438-ordinary")));
            ctx.expect(logs.some((item) => item.key === privateKey)).toBe(false);
            ctx.expect(logs.some((item) => item.urls.includes(PRIVATE_MARKER))).toBe(false);
            ctx.expect(await ctx.app.main.networkLog.get(privateKey)).toEqual(await ctx.app.main.networkLog.get("no-such/key"));
            ctx.expect(await ctx.app.main.networkLog.clear(privateKey)).toEqual(await ctx.app.main.networkLog.clear("no-such/key"));
            // The private page's own reader is unaffected, and its log was not cleared.
            const own = await privatePage.editor.networkRequests();
            ctx.expect(JSON.stringify(own)).toContain(PRIVATE_MARKER);
        } finally {
            try {
                await ctx.app.main.script.execute(`if (globalThis.__us2438) {
                    electron.ipcMain.removeListener("browser:register", globalThis.__us2438.listener);
                    delete globalThis.__us2438;
                }`);
            } finally {
                if (!scriptsEnabled) await restoreSetting(ctx, "main.scripting.enabled", scriptsEnabled);
                await closeBrowserPage(ctx, privatePage);
                await closeBrowserPage(ctx, ordinaryPage);
                await server.close();
            }
        }
    }),

    test("browser profiles and Incognito isolate localStorage", async (ctx) => {
        const originalProfiles = await ctx.app.settings.get("browser-profiles");
        const originalDefaultProfile = await ctx.app.settings.get("browser-default-profile");
        const profileName = uniqueProfileName(originalProfiles);
        let defaultPage;
        let namedPage;
        let incognitoPage;
        let reopenedIncognitoPage;
        try {
            await ctx.app.settings.set("browser-profiles", [
                ...originalProfiles,
                { name: profileName, color: "Dodger Blue" },
            ]);
            await ctx.app.settings.set("browser-default-profile", "");

            const url = fixturePage(ctx, "profiles", "storage.html");
            defaultPage = await openBrowserPage(ctx, url);
            await defaultPage.editor.waitFor({ selector: "#ready" });
            await defaultPage.editor.evaluate(`() => {
                localStorage.removeItem(${JSON.stringify(STORAGE_KEY)});
                localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, "default profile");
            }`);

            namedPage = await openBrowserPage(ctx, url, { profile: profileName });
            await namedPage.editor.waitFor({ selector: "#ready" });
            const namedBeforeWrite = await namedPage.editor.evaluate(`() => {
                const value = localStorage.getItem(${JSON.stringify(STORAGE_KEY)});
                localStorage.removeItem(${JSON.stringify(STORAGE_KEY)});
                localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, "named profile");
                return value;
            }`);
            ctx.expect(namedBeforeWrite).toBe(null);
            ctx.expect(await defaultPage.editor.evaluate(`() => localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`)).toBe("default profile");

            incognitoPage = await openBrowserPage(ctx, url, { incognito: true });
            await incognitoPage.editor.waitFor({ selector: "#ready" });
            const incognitoBeforeWrite = await incognitoPage.editor.evaluate(`() => {
                const value = localStorage.getItem(${JSON.stringify(STORAGE_KEY)});
                localStorage.removeItem(${JSON.stringify(STORAGE_KEY)});
                localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, "incognito profile");
                return value;
            }`);
            ctx.expect(incognitoBeforeWrite).toBe(null);
            ctx.expect(await namedPage.editor.evaluate(`() => localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`)).toBe("named profile");
            await closeBrowserPage(ctx, incognitoPage);
            incognitoPage = undefined;

            reopenedIncognitoPage = await openBrowserPage(ctx, url, { incognito: true });
            await reopenedIncognitoPage.editor.waitFor({ selector: "#ready" });
            ctx.expect(await reopenedIncognitoPage.editor.evaluate(`() => localStorage.getItem(${JSON.stringify(STORAGE_KEY)})`)).toBe(null);
        } finally {
            await closeBrowserPage(ctx, reopenedIncognitoPage);
            await closeBrowserPage(ctx, incognitoPage);
            await closeBrowserPage(ctx, namedPage);
            await closeBrowserPage(ctx, defaultPage);
            await restoreSetting(ctx, "browser-default-profile", originalDefaultProfile);
            await restoreSetting(ctx, "browser-profiles", originalProfiles);
        }
    }),

    test("bookmark star adds or edits the current page and the drawer opens it in a new tab", async (ctx) => {
        const originalBookmarkFile = await ctx.app.settings.get("browser-default-bookmarks-file");
        const bookmarkFile = ctx.fixture("us-2080-bookmarks.link.json");
        const bookmarkTitle = "US-2080 Bookmark Fixture";
        const editedTitle = "US-2080 Edited Bookmark";
        const bookmarkUrl = fixturePage(ctx, "profiles", "bookmark.html");
        let page;
        try {
            await resetBookmarksFile(ctx, bookmarkFile);
            await ctx.app.settings.set("browser-default-bookmarks-file", bookmarkFile);
            page = await openBrowserPage(ctx, bookmarkUrl);
            await page.editor.waitFor({ selector: "#ready" });

            await activatePage(ctx, page.id);
            await ctx.call("window.screen.click", [STAR], { dialog: true });
            const addTitle = await ctx.waitFor(
                (activeContext) => dialogProperty(activeContext, "title").catch(() => ""),
                (value) => value === ADD_BOOKMARK_TITLE,
            );
            ctx.expect(addTitle).toBe(ADD_BOOKMARK_TITLE);
            ctx.expect(await dialogProperty(ctx, "linkTitle")).toBe(bookmarkTitle);
            ctx.expect(await dialogProperty(ctx, "href")).toBe(bookmarkUrl);
            await saveBookmarkDialog(ctx);

            await activatePage(ctx, page.id);
            await ctx.call("window.screen.click", [STAR], { dialog: true });
            const editTitle = await ctx.waitFor(
                (activeContext) => dialogProperty(activeContext, "title").catch(() => ""),
                (value) => value === EDIT_BOOKMARK_TITLE,
            );
            ctx.expect(editTitle).toBe(EDIT_BOOKMARK_TITLE);
            ctx.expect(await dialogProperty(ctx, "linkTitle")).toBe(bookmarkTitle);
            ctx.expect(await dialogProperty(ctx, "href")).toBe(bookmarkUrl);
            // The modal dialog is open, so no page activation here (a stand-in call would meet its attention).
            await ctx.call("window.screen.type", ['[data-name="edit-link-title"]', editedTitle], { dialog: true });
            await saveBookmarkDialog(ctx);

            const savedBookmarks = await readBookmarks(ctx, bookmarkFile, (data) => data.links?.length === 1 && data.links[0].title === editedTitle);
            ctx.expect(savedBookmarks.links.length).toBe(1);
            ctx.expect(savedBookmarks.links[0].title).toBe(editedTitle);
            ctx.expect(savedBookmarks.links[0].href).toBe(bookmarkUrl);

            await page.editor.navigateAndWait(fixturePage(ctx, "profiles", "bookmark-default.html"));
            const drawer = await openBookmarksDrawer(ctx, page, editedTitle);
            ctx.expect(drawer).toContain(editedTitle);
            await activatePage(ctx, page.id);
            // Double-click the link list's row. The title also shows in the drawer's category tree, where a
            // single click already opens the link, so a double-click there opens it twice.
            await ctx.app.window.screen.click('[data-name="bookmarks-drawer-root"] [data-name="link-row"]', { clickCount: 2 });

            const tabs = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.tabs,
                (items) => items.length === 2 && items.some((item) => item.url === bookmarkUrl),
            );
            ctx.expect(tabs.length).toBe(2);
            ctx.expect(tabs.some((item) => item.url === bookmarkUrl)).toBe(true);
            // The drawer stays open after a bookmark opens (the link editor's embedded open path); no
            // contract says otherwise, so the test does not check it.
            const bookmarkTab = tabs.find((item) => item.url === bookmarkUrl);
            await page.editor.switchTab(bookmarkTab.id);
            await page.editor.navigateAndWait(fixturePage(ctx, "profiles", "bookmark-default.html"));
            await openBookmarksDrawer(ctx, page, editedTitle);
            await activatePage(ctx, page.id);
            // Right-click the link row in the list (the category panel shows the title too, with a different menu).
            await ctx.call("window.screen.click", ['[data-name="link-row-wrapper"]', { button: "right" }], { dialog: true });
            const menuItems = await ctx.call("menus[0].items", [], { dialog: true });
            ctx.expect(menuItems.some((item) => item.id === "link-delete" && item.enabled)).toBe(true);
            await ctx.call("menus[0].click", ["link-delete"], { dialog: true });
            const deleteTitle = await ctx.waitFor(
                (activeContext) => dialogProperty(activeContext, "title").catch(() => ""),
                (value) => value === DELETE_LINK_TITLE,
            );
            ctx.expect(deleteTitle).toBe(DELETE_LINK_TITLE);
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            const afterRemoval = await readBookmarks(ctx, bookmarkFile, (data) => data.links?.length === 0);
            ctx.expect(afterRemoval.links).toEqual([]);
            await activatePage(ctx, page.id);
            const drawerAfterRemoval = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(
                    // Inactive pages stay mounted; read the drawer of the visible (active) page only. innerText
                    // skips the recycled rows a virtualized list keeps attached but hidden.
                    "() => [...document.querySelectorAll('[data-name=bookmarks-drawer-root]')].find((element) => element.offsetParent)?.innerText ?? ''",
                ),
                (text) => !String(text).includes(editedTitle),
            );
            ctx.expect(String(drawerAfterRemoval).includes(editedTitle)).toBe(false);
        } finally {
            await closePendingMenu(ctx);
            await cancelPendingDialog(ctx);
            await closeBrowserPage(ctx, page);
            await restoreSetting(ctx, "browser-default-bookmarks-file", originalBookmarkFile);
        }
    }),

    test("bookmarks are stored separately for the default and named profiles", async (ctx) => {
        const originalProfiles = await ctx.app.settings.get("browser-profiles");
        const originalDefaultProfile = await ctx.app.settings.get("browser-default-profile");
        const originalBookmarkFile = await ctx.app.settings.get("browser-default-bookmarks-file");
        const profileName = uniqueProfileName(originalProfiles);
        const defaultBookmarkFile = ctx.fixture("us-2080-default-bookmarks.link.json");
        const namedBookmarkFile = ctx.fixture("us-2080-named-bookmarks.link.json");
        const defaultTitle = "US-2080 Default Bookmark";
        const namedTitle = "US-2080 Named Bookmark";
        let defaultPage;
        let namedPage;
        try {
            await resetBookmarksFile(ctx, defaultBookmarkFile);
            await resetBookmarksFile(ctx, namedBookmarkFile);
            await ctx.app.settings.set("browser-profiles", [
                ...originalProfiles,
                { name: profileName, color: "Dodger Blue", bookmarksFile: namedBookmarkFile },
            ]);
            await ctx.app.settings.set("browser-default-profile", "");
            await ctx.app.settings.set("browser-default-bookmarks-file", defaultBookmarkFile);

            defaultPage = await openBrowserPage(ctx, fixturePage(ctx, "profiles", "bookmark-default.html"));
            await defaultPage.editor.waitFor({ selector: "#ready" });
            namedPage = await openBrowserPage(ctx, fixturePage(ctx, "profiles", "bookmark-named.html"), { profile: profileName });
            await namedPage.editor.waitFor({ selector: "#ready" });

            await openBookmark(ctx, defaultPage, defaultTitle, fixturePage(ctx, "profiles", "bookmark-default.html"));
            await openBookmark(ctx, namedPage, namedTitle, fixturePage(ctx, "profiles", "bookmark-named.html"));

            const defaultData = await readBookmarks(ctx, defaultBookmarkFile, (data) => data.links?.length === 1);
            const namedData = await readBookmarks(ctx, namedBookmarkFile, (data) => data.links?.length === 1);
            ctx.expect(defaultData.links[0].title).toBe(defaultTitle);
            ctx.expect(namedData.links[0].title).toBe(namedTitle);

            const defaultDrawer = await openBookmarksDrawer(ctx, defaultPage, defaultTitle);
            ctx.expect(defaultDrawer).toContain(defaultTitle);
            ctx.expect(defaultDrawer.includes(namedTitle)).toBe(false);
            const namedDrawer = await openBookmarksDrawer(ctx, namedPage, namedTitle);
            ctx.expect(namedDrawer).toContain(namedTitle);
            ctx.expect(namedDrawer.includes(defaultTitle)).toBe(false);
        } finally {
            await cancelPendingDialog(ctx);
            await closeBrowserPage(ctx, namedPage);
            await closeBrowserPage(ctx, defaultPage);
            await restoreSetting(ctx, "browser-default-bookmarks-file", originalBookmarkFile);
            await restoreSetting(ctx, "browser-default-profile", originalDefaultProfile);
            await restoreSetting(ctx, "browser-profiles", originalProfiles);
        }
    }),
];
