// The Excalidraw library is shared by every drawing and is never replaced when it cannot be read (US-2556).
// Every test points `library-path` at its own folder before a drawing opens. The "web" is a loopback server:
// `us2556.invalid` exists only for a stand-in in the app's windows, so nothing leaves the computer.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, closeSettingsIfNew, selectBoardSettings, settingsFilePath } from "../../helpers/boards.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { closeBrowserPage, openBrowserPage } from "../../browser/helpers.mjs";

const NAMESPACE = "Persephone/Excalidraw";
const LIBRARY_FILE = "library.excalidrawlib";
const RETRY_MS = 5000;
const HOST = "us2556.invalid";
const DIALOG = { dialog: true };

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

function settle(ctx, ms) {
    const started = Date.now();
    return ctx.waitFor(() => Date.now() - started, (elapsed) => elapsed >= ms, { timeout: ms + 10000 });
}

function rectangle(id) {
    let nonce = 0;
    for (const character of id) nonce = (nonce * 31 + character.charCodeAt(0)) % 1000000;
    return {
        id, type: "rectangle", x: 300, y: 300, width: 120, height: 80, angle: 0,
        strokeColor: "#1e1e1e", backgroundColor: "#ffffff", fillStyle: "solid", strokeWidth: 2,
        strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0",
        roundness: { type: 3 }, seed: nonce + 1, version: 1, versionNonce: nonce + 1, isDeleted: false,
        boundElements: [], updated: 1, link: null, locked: false,
    };
}

const libraryItem = (id) => ({ id: `item-${id}`, status: "unpublished", created: 1, elements: [rectangle(id)] });
const libraryText = (...ids) => JSON.stringify({ libraryItems: ids.map(libraryItem) }, null, 2);

/** The first element id of every item in the library file, sorted; null while the file cannot be read. */
async function fileIds(folder) {
    try {
        const data = JSON.parse(await readFile(path.join(folder, LIBRARY_FILE), "utf8"));
        const items = data.libraryItems ?? data.library ?? [];
        return items.map((item) => (Array.isArray(item) ? item : item.elements)[0].id).sort();
    } catch { return null; }
}

function waitForIds(ctx, folder, ids) {
    const expected = JSON.stringify([...ids].sort());
    return ctx.waitFor(async () => JSON.stringify(await fileIds(folder)), (value) => value === expected,
        { timeout: 15000 });
}

const expectIds = async (ctx, folder, ids) => ctx.expect(await fileIds(folder)).toEqual([...ids].sort());

async function writeLibrary(folder, text) {
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, LIBRARY_FILE), text);
}

/** Write the board's `library-path` and wait until the app shows it, so no drawing reads another folder. */
async function setLibraryFolder(ctx, folder) {
    const file = await settingsFilePath(ctx);
    let settings = {};
    try { settings = JSON.parse(await readFile(file, "utf8")); } catch { /* No settings yet. */ }
    settings[NAMESPACE] = { ...settings[NAMESPACE], "library-path": folder };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(settings, null, 2));
    const before = await ctx.app.pages.all;
    const section = await selectBoardSettings(ctx, NAMESPACE);
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(
        `${section} [data-name="board-setting-library-path"]`)})?.textContent ?? ""`),
    (text) => text.includes(folder), { timeout: 15000 });
    await closeSettingsIfNew(ctx, before);
}

/** A library folder of the test's own, set before `body` opens anything; the settings file is put back after. */
async function withLibrary(ctx, slug, body, folderName = "lib") {
    const base = ctx.fixture(`excalidraw-library/${slug}`);
    await rm(base, { recursive: true, force: true });
    await mkdir(base, { recursive: true });
    const folder = path.join(base, folderName);
    const settingsFile = await settingsFilePath(ctx);
    let original;
    try { original = await readFile(settingsFile, "utf8"); } catch { original = undefined; }
    const pages = [];
    const open = async (name, rectId) => {
        const filePath = path.join(base, `${name}.excalidraw`);
        await writeFile(filePath, JSON.stringify({
            type: "excalidraw", version: 2, source: "https://excalidraw.com", elements: [rectangle(rectId)],
            appState: { viewBackgroundColor: "#ffffff" }, files: {},
        }));
        const id = (await ctx.app.pages.openFile(filePath)).id;
        pages.push(id);
        await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
        await ctx.waitFor(async (active) => {
            try { return await active.app.pages[id].editor.app.editorIsMounted; } catch { return false; }
        }, (value) => value === true, { timeout: 15000 });
        const editor = ctx.handle(ctx.app.pages[id].editor);
        await editor.waitFor({ selector: ".default-sidebar-trigger" });
        return { id, editor };
    };
    try {
        await setLibraryFolder(ctx, folder);
        await body({ base, folder, open, pages });
    } finally {
        for (const id of pages) await bestEffort(() => closeBoardPage(ctx, id));
        await bestEffort(() => original === undefined ? rm(settingsFile, { force: true }) : writeFile(settingsFile, original));
        await bestEffort(() => ctx.app.ui.alerts.closeAll());
    }
}

async function show(ctx, page) {
    await ctx.app.pages.showPage(page.id);
    await ctx.waitFor("pages.activePage.id", (value) => value === page.id);
}

/** Right-click the drawing's rectangle and add it to the library, as a user does. */
async function addToLibrary(ctx, page) {
    await show(ctx, page);
    await page.editor.evaluate(`() => {
        const canvas = document.querySelector("canvas.excalidraw__canvas.interactive");
        const box = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new MouseEvent("contextmenu",
            { bubbles: true, cancelable: true, button: 2, clientX: box.left + 360, clientY: box.top + 340 }));
    }`);
    // The menu scrolls in a small window, where a pointer click on a clipped entry is refused: click the element.
    await page.editor.waitFor({ selector: '[data-testid="addToLibrary"] button' });
    await page.editor.evaluate(`() => document.querySelector('[data-testid="addToLibrary"] button').click()`);
}

// The "add the selection" tile is a unit too; it is not an item of the library.
const shownItems = (page) => page.editor.evaluate(`() => [...document.querySelectorAll(".library-unit__active")]
    .filter((unit) => !unit.querySelector(".library-unit__adder")).length`);

async function openLibrary(ctx, page) {
    await show(ctx, page);
    await page.editor.evaluate(`() => {
        if (!document.querySelector(".library-menu-items-container")) document.querySelector(".default-sidebar-trigger").click();
    }`);
    await page.editor.waitFor({ selector: ".library-menu-dropdown-container" });
}

const waitForShown = (ctx, page, count) => ctx.waitFor(() => shownItems(page), (value) => value === count,
    { timeout: 15000 });

async function resetLibrary(ctx, page) {
    await openLibrary(ctx, page);
    await page.editor.click('.library-menu-dropdown-container [data-testid="dropdown-menu-button"]');
    const clickByText = (text) => ctx.waitFor(() => page.editor.evaluate(`() => {
        const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === ${JSON.stringify(text)}
            || item.getAttribute("aria-label") === ${JSON.stringify(text)});
        button?.click();
        return !!button;
    }`), Boolean, { timeout: 10000 });
    await clickByText("Reset library");
    await clickByText("Confirm");
}

const alertWith = (ctx, text) => ctx.waitFor(
    async (active) => (await active.app.ui.alerts.list()).map((alert) => alert.message).filter((message) => message.includes(text)),
    (messages) => messages.length > 0,
    { timeout: 15000 },
);

// ── The library website ──────────────────────────────────────────────────

async function mainScript(ctx, code) {
    return inMain(ctx, code);
}

/** Evaluate `js` in every app window, from main. */
function inWindows(ctx, js) {
    return mainScript(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
            await window.webContents.executeJavaScript(${JSON.stringify(js)});
        }
        return true;`);
}

// `node-fetch.ts` reads both from these module objects at call time.
const INSTALL_HOST = `(() => {
    if (globalThis.__us2556) return true;
    const dns = require("dns").promises;
    const agent = require("http").Agent.prototype;
    const lookup = dns.lookup;
    const createConnection = agent.createConnection;
    dns.lookup = function (name) {
        // TEST-NET: not a private address, so the network guard passes it and pins it.
        return name === "${HOST}" ? Promise.resolve([{ address: "203.0.113.7", family: 4 }]) : lookup.apply(this, arguments);
    };
    agent.createConnection = function (options, callback) {
        const target = options.host === "${HOST}" ? { ...options, host: "127.0.0.1", lookup: undefined } : options;
        return createConnection.call(this, target, callback);
    };
    globalThis.__us2556 = () => { dns.lookup = lookup; agent.createConnection = createConnection; };
    return true;
})()`;
const REMOVE_HOST = "(() => { globalThis.__us2556?.(); delete globalThis.__us2556; return true; })()";

/** A loopback server for the library file and for the page that returns from the "library website". */
async function withSite(ctx, serveLibrary, body) {
    const requests = [];
    const server = createServer((request, response) => {
        response.on("error", () => {});
        if (request.url === "/return") {
            response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            response.end('<!doctype html><title>US-2556</title><a id="back" target="_blank" href="/">Add to library</a>');
        } else if (request.url === "/lib.excalidrawlib") {
            requests.push(request.url);
            serveLibrary(response);
        } else {
            response.writeHead(404);
            response.end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    try {
        await inWindows(ctx, INSTALL_HOST);
        await body({ port: server.address().port, requests });
    } finally {
        await bestEffort(() => inWindows(ctx, REMOVE_HOST));
        await new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        });
    }
}

/** The popup route of the real site: a link to the board's return address with `#addLibrary=<url>`. */
async function returnFromLibrarySite(ctx, page, port, url, pages) {
    await openLibrary(ctx, page);
    const referrer = await ctx.waitFor(() => page.editor.evaluate(`() => {
        const link = document.querySelector("a.library-menu-browse-button");
        return link ? new URL(link.href).searchParams.get("referrer") : null;
    }`), Boolean, { timeout: 10000 });
    ctx.expect(new URL(referrer).hostname.endsWith(".invalid")).toBe(true);
    const site = await openBrowserPage(ctx, `http://127.0.0.1:${port}/return`);
    pages.push(site.id);
    await site.editor.waitFor({ selector: "#back" });
    await site.editor.evaluate(`() => { document.querySelector("#back").href = ${JSON.stringify(
        `${referrer}#addLibrary=${encodeURIComponent(url)}`)}; }`);
    await site.editor.click("#back");
}

const serveItems = (...ids) => (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: ids.map(libraryItem) }));
};

export default [
    test("library: two drawings each add an item, then nothing more is written", async (ctx) => {
        await withLibrary(ctx, "two", async ({ folder, open }) => {
            const a = await open("a", "rect-a");
            const b = await open("b", "rect-b");
            await addToLibrary(ctx, a);
            await waitForIds(ctx, folder, ["rect-a"]);
            await addToLibrary(ctx, b);
            await waitForIds(ctx, folder, ["rect-a", "rect-b"]);
            for (const page of [a, b]) {
                await openLibrary(ctx, page);
                await waitForShown(ctx, page, 2);
            }
            const written = (await stat(path.join(folder, LIBRARY_FILE))).mtimeMs;
            await settle(ctx, RETRY_MS + 1500);
            ctx.expect((await stat(path.join(folder, LIBRARY_FILE))).mtimeMs).toBe(written);
        });
    }),

    test("library: a removed item stays removed, and emptying works", async (ctx) => {
        await withLibrary(ctx, "removed", async ({ folder, open }) => {
            await writeLibrary(folder, libraryText("rect-x"));
            const a = await open("a", "rect-a");
            const b = await open("b", "rect-y");
            for (const page of [a, b]) {
                await openLibrary(ctx, page);
                await waitForShown(ctx, page, 1);
            }
            await resetLibrary(ctx, a);
            await waitForIds(ctx, folder, []);
            await addToLibrary(ctx, b);
            await waitForIds(ctx, folder, ["rect-y"]);
            await settle(ctx, 1500);
            await expectIds(ctx, folder, ["rect-y"]);
            await resetLibrary(ctx, b);
            await waitForIds(ctx, folder, []);
        });
    }),

    test("library: a locked library is not overwritten", async (ctx) => {
        await withLibrary(ctx, "locked", async ({ folder, open }) => {
            await writeLibrary(folder, libraryText("rect-x"));
            let unlock = await lockFile(path.join(folder, LIBRARY_FILE), "None");
            try {
                const page = await open("a", "rect-y");
                await addToLibrary(ctx, page);
                await alertWith(ctx, folder);
                await settle(ctx, 1500);
                await unlock();
                unlock = undefined;
                await waitForIds(ctx, folder, ["rect-x", "rect-y"]);
            } finally {
                await unlock?.();
            }
        });
    }, { requires: ["windows"] }),

    test("library: a damaged library is not overwritten", async (ctx) => {
        await withLibrary(ctx, "damaged", async ({ folder, open }) => {
            await writeLibrary(folder, "{ not json");
            const page = await open("a", "rect-y");
            await addToLibrary(ctx, page);
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 1);
            await settle(ctx, 1500);
            ctx.expect(await readFile(path.join(folder, LIBRARY_FILE), "utf8")).toBe("{ not json");
            await alertWith(ctx, folder);
            await writeLibrary(folder, libraryText("rect-x"));
            await waitForIds(ctx, folder, ["rect-x", "rect-y"]);
            await waitForShown(ctx, page, 2);
        });
    }),

    test("library: an unreachable folder is not empty", async (ctx) => {
        await withLibrary(ctx, "unreachable", async ({ base, folder, open }) => {
            const page = await open("a", "rect-y");
            await addToLibrary(ctx, page);
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 1);
            await settle(ctx, 1500);
            ctx.expect(existsSync(path.join(base, "missing"))).toBe(false);
            await alertWith(ctx, folder);
            await mkdir(folder, { recursive: true });
            await waitForIds(ctx, folder, ["rect-y"]);
        }, path.join("missing", "parent", "lib"));
    }),

    test("library: a new folder never gets the old library", async (ctx) => {
        await withLibrary(ctx, "folders", async ({ base, folder, open }) => {
            const second = path.join(base, "lib2");
            await writeLibrary(folder, libraryText("rect-x"));
            await writeLibrary(second, libraryText("rect-w"));
            const page = await open("a", "rect-y");
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 1);
            await setLibraryFolder(ctx, second);
            await show(ctx, page);
            // Give the drawing time to follow the setting; the files below say whether it did.
            await settle(ctx, 2000);
            await addToLibrary(ctx, page);
            await ctx.waitFor(async () => (await fileIds(second))?.includes("rect-y"), Boolean, { timeout: 15000 });
            await settle(ctx, 1000);
            await expectIds(ctx, second, ["rect-w", "rect-y"]);
            await expectIds(ctx, folder, ["rect-x"]);
        });
    }),

    test("library: the older `library` key loads once", async (ctx) => {
        await withLibrary(ctx, "older", async ({ folder, open }) => {
            await writeLibrary(folder, JSON.stringify({ type: "excalidrawlib", version: 1, library: [[rectangle("rect-x")]] }));
            const first = await open("a", "rect-y");
            await openLibrary(ctx, first);
            await waitForShown(ctx, first, 1);
            await addToLibrary(ctx, first);
            await waitForIds(ctx, folder, ["rect-x", "rect-y"]);
            await closeBoardPage(ctx, first.id);
            const second = await open("b", "rect-z");
            await openLibrary(ctx, second);
            await waitForShown(ctx, second, 2);
            await addToLibrary(ctx, second);
            await waitForIds(ctx, folder, ["rect-x", "rect-y", "rect-z"]);
            await settle(ctx, 1500);
            await expectIds(ctx, folder, ["rect-x", "rect-y", "rect-z"]);
        });
    }),

    test("library: an item appears in the other drawing", async (ctx) => {
        await withLibrary(ctx, "appears", async ({ folder, open }) => {
            const a = await open("a", "rect-a");
            const b = await open("b", "rect-b");
            await openLibrary(ctx, b);
            await waitForShown(ctx, b, 0);
            await addToLibrary(ctx, a);
            await waitForIds(ctx, folder, ["rect-a"]);
            await waitForShown(ctx, b, 1);
        });
    }),

    test("library: an item written by another drawing survives a setting changed and set back", async (ctx) => {
        await withLibrary(ctx, "stale", async ({ base, folder, open }) => {
            await writeLibrary(folder, libraryText("rect-x"));
            const page = await open("a", "rect-y");
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 1);
            // The first write meets a file that another writer changed, so the second one merges an item that the
            // drawing does not hold; the answer to that write is held back until the setting has changed twice.
            await page.editor.evaluate(`() => {
                const real = persephone.writeFile.bind(persephone);
                let calls = 0;
                window.__us2556 = { changes: 0, written: false };
                persephone.settings.onChange(() => { window.__us2556.changes++; });
                const released = new Promise((resolve) => { window.__us2556.release = resolve; });
                persephone.writeFile = async (file, data, options) => {
                    calls++;
                    if (calls === 1) await real(file, ${JSON.stringify(libraryText("rect-x", "rect-w"))});
                    await real(file, data, options);
                    if (calls === 2) {
                        window.__us2556.written = true;
                        await released;
                    }
                };
            }`);
            const state = (member) => page.editor.evaluate(`() => window.__us2556.${member}`);
            await addToLibrary(ctx, page);
            await ctx.waitFor(() => state("written"), Boolean, { timeout: 15000 });
            await setLibraryFolder(ctx, path.join(base, "other"));
            await ctx.waitFor(() => state("changes"), (changes) => changes === 1, { timeout: 15000 });
            await setLibraryFolder(ctx, folder);
            await ctx.waitFor(() => state("changes"), (changes) => changes === 2, { timeout: 15000 });
            await show(ctx, page);
            await page.editor.evaluate("() => window.__us2556.release()");
            await settle(ctx, 2000);
            await expectIds(ctx, folder, ["rect-w", "rect-x", "rect-y"]);
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 3);
        });
    }),

    test("library: an item that Excalidraw drops stays in the file", async (ctx) => {
        await withLibrary(ctx, "dropped", async ({ folder, open }) => {
            const emptyText = {
                ...rectangle("text-empty"), type: "text", text: "", originalText: "", fontSize: 20, fontFamily: 1,
                textAlign: "left", verticalAlign: "top", containerId: null, lineHeight: 1.25, width: 10, height: 25,
            };
            await writeLibrary(folder, JSON.stringify({ libraryItems: [
                { id: "item-empty", status: "unpublished", created: 1, elements: [emptyText] },
                libraryItem("rect-x"),
            ] }));
            const page = await open("a", "rect-y");
            await openLibrary(ctx, page);
            await waitForShown(ctx, page, 1);
            await addToLibrary(ctx, page);
            await ctx.waitFor(async () => (await fileIds(folder))?.includes("rect-y"), Boolean, { timeout: 15000 });
            await settle(ctx, 1500);
            await expectIds(ctx, folder, ["rect-x", "rect-y", "text-empty"]);
        });
    }),

    test("library: install from the web", async (ctx) => {
        await withLibrary(ctx, "install", async ({ folder, open, pages }) => {
            await withSite(ctx, serveItems("web-1", "web-2"), async ({ port }) => {
                const page = await open("a", "rect-a");
                await returnFromLibrarySite(ctx, page, port, `http://${HOST}:${port}/lib.excalidrawlib`, pages);
                const outcome = await ctx.waitFor(async (active) => ({
                    buttons: await active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
                    alerts: (await active.call("ui.alerts.list", [], DIALOG)).map((alert) => alert.message),
                }), (state) => Array.isArray(state.buttons) || state.alerts.length > 0, { timeout: 20000, dialog: true });
                ctx.expect(outcome.alerts).toEqual([]);
                await ctx.call("dialogs[0].click", ["Add"], DIALOG);
                await waitForIds(ctx, folder, ["web-1", "web-2"]);
            });
        });
    }),

    test("library: a too large download is refused", async (ctx) => {
        await withLibrary(ctx, "large", async ({ folder, open, pages }) => {
            await writeLibrary(folder, libraryText("rect-x"));
            const original = await readFile(path.join(folder, LIBRARY_FILE), "utf8");
            const chunk = Buffer.alloc(1024 * 1024, " ");
            const serve = (response) => {
                response.writeHead(200, { "content-type": "application/json" });
                for (let sent = 0; sent < 11; sent++) response.write(chunk);
                response.end();
            };
            await withSite(ctx, serve, async ({ port }) => {
                const page = await open("a", "rect-a");
                await returnFromLibrarySite(ctx, page, port, `http://${HOST}:${port}/lib.excalidrawlib`, pages);
                const [message] = await alertWith(ctx, "Excalidraw library");
                ctx.expect(message).toContain("larger than 10 MB");
                const dialog = await ctx.callText("dialogs[0].title", undefined, DIALOG).catch(() => null);
                ctx.expect(dialog).toBe(null);
                ctx.expect(await readFile(path.join(folder, LIBRARY_FILE), "utf8")).toBe(original);
            });
        });
    }),

    test("library: a loopback library URL is refused", async (ctx) => {
        await withLibrary(ctx, "loopback", async ({ open, pages }) => {
            await withSite(ctx, serveItems("web-1"), async ({ port, requests }) => {
                const page = await open("a", "rect-a");
                await returnFromLibrarySite(ctx, page, port, `http://127.0.0.1:${port}/lib.excalidrawlib`, pages);
                const [message] = await alertWith(ctx, "Failed to install");
                ctx.expect(message).toContain('permission-denied: "network"');
                ctx.expect(requests).toEqual([]);
            });
        });
    }),
];
