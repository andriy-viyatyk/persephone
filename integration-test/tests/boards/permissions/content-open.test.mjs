// `persephone.content.open()` follows the board's permissions and the session of the link (US-2548). Every server is
// a loopback fake. `us2548.invalid` exists only for the fake proxy: a stand-in for `dns.lookup` in the app answers
// it, so no lookup of the name leaves the computer.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";
import { installFakeTor, startFakeSocks } from "../../browser/tor/fake-tor.mjs";

const ROUTED = "http://us2548.invalid";

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

/** Trust the named fixture boards, run `body` with their roots, close the pages they opened and untrust them. */
async function withBoards(ctx, names, body) {
    const roots = names.map((name) => fixtureBoard(ctx, `content-open/${name}`));
    const pages = [];
    try {
        for (const root of roots) await trustFixtureBoard(ctx, root);
        await body(roots, pages);
    } finally {
        for (const id of pages) await bestEffort(() => closeBoardPage(ctx, id));
        for (const root of roots) await bestEffort(() => untrustBoard(ctx, root));
    }
}

async function openOwnedBoard(ctx, root, pages) {
    const page = await openBoardPage(ctx, root);
    pages.push(page.id);
    return page.editor;
}

const pageIds = async (ctx) => (await ctx.app.pages.all).map((page) => page.id);

/** Run `open` and return the editor of the board page that it adds. */
async function newBoardPage(ctx, root, pages, open) {
    const known = new Set(await pageIds(ctx));
    await open();
    const all = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id)), { timeout: 15000 });
    const id = all.find((item) => !known.has(item.id)).id;
    pages.push(id);
    await activatePage(ctx, id);
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    ctx.expect((await ctx.app.pages[id].editor.boardRoot).toLowerCase()).toBe(root.toLowerCase());
    return ctx.handle(ctx.app.pages[id].editor);
}

/** `persephone.content.open(link)` in the board; the text it serves, or the error message. */
function openInBoard(editor, link) {
    return editor.evaluate(`async () => {
        try {
            const resource = await window.persephone.content.open(${JSON.stringify(link)});
            return { text: await (await fetch(resource.url)).text(), error: "" };
        } catch (error) { return { text: "", error: String(error?.message ?? error) }; }
    }`);
}

function fetchInBoard(editor, url, init) {
    return editor.evaluate(`async () => {
        try {
            const response = await window.persephone.fetch(${JSON.stringify(url)}, ${JSON.stringify(init)});
            return { text: await response.text(), error: "" };
        } catch (error) { return { text: "", error: String(error?.message ?? error) }; }
    }`);
}

async function guardedStats(ctx, marker) {
    return (await fetch(ctx.httpUrl(`/guarded/stats?m=${marker}`))).json();
}

async function mainScript(ctx, code) {
    const result = await ctx.app.main.script.execute(code);
    ctx.expect(result.isError ? result.text : "").toBe("");
    return result.result;
}

/** Evaluate `js` in every app window, from main; the values in window order. */
function inWindows(ctx, js) {
    return mainScript(ctx, `const values = [];
        for (const window of electron.BrowserWindow.getAllWindows()) {
            values.push(await window.webContents.executeJavaScript(${JSON.stringify(js)}));
        }
        return values;`);
}

// Answers every name that holds "us2548" itself and records it; other names go to the real lookup. The "private"
// name resolves to a private address, the rest are not found.
const INSTALL_LOOKUP = (dns) => `if (!globalThis.__us2548dns) {
    const dns = ${dns};
    const state = { calls: [], lookup: dns.lookup, promised: dns.promises.lookup };
    const refused = (name) => Object.assign(new Error("getaddrinfo ENOTFOUND " + name), { code: "ENOTFOUND", hostname: name });
    dns.lookup = function (name, options, callback) {
        if (!/us2548/i.test(name)) return state.lookup.apply(this, arguments);
        state.calls.push(name);
        setTimeout(typeof options === "function" ? options : callback, 0, refused(name));
        return {};
    };
    dns.promises.lookup = function (name) {
        if (!/us2548/i.test(name)) return state.promised.apply(this, arguments);
        state.calls.push(name);
        if (name === "us2548-private.invalid") return Promise.resolve([{ address: "192.168.0.10", family: 4 }]);
        return Promise.reject(refused(name));
    };
    state.restore = () => { dns.lookup = state.lookup; dns.promises.lookup = state.promised; };
    globalThis.__us2548dns = state;
}`;
const REMOVE_LOOKUP = "if (globalThis.__us2548dns) { globalThis.__us2548dns.restore(); delete globalThis.__us2548dns; }";

/** Every name under "us2548" that the main process or a window asked its resolver for. */
async function localLookups(ctx) {
    const main = await mainScript(ctx, "return [...globalThis.__us2548dns.calls];");
    const windows = await inWindows(ctx, "[...globalThis.__us2548dns.calls]");
    return [...main, ...windows.flat()];
}

/** Scripting on, the resolver stand-in in main and in the windows, and a proxy that alone knows `us2548.invalid`. */
async function withRoute(ctx, body) {
    const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
    const requests = [];
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://unknown.invalid");
        requests.push(`${url.hostname}${url.pathname}`);
        if (url.hostname !== "us2548.invalid") {
            response.writeHead(502);
            response.end();
        } else if (url.pathname === "/page") {
            response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            response.end('<!doctype html><title>US-2548</title><a id="download" href="/guarded?name=us2548-internet-routed.txt">Download</a>');
        } else {
            const attachment = url.pathname === "/guarded"
                ? { "content-disposition": 'attachment; filename="us2548-internet-routed.txt"' } : {};
            response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store", ...attachment });
            response.end(`proxied ${url.pathname}`);
        }
    });
    server.on("connect", (_request, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    try {
        if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
        await mainScript(ctx, `${INSTALL_LOOKUP('process.getBuiltinModule("node:dns")')} return true;`);
        await inWindows(ctx, `(() => { ${INSTALL_LOOKUP('require("dns")')} return true; })()`);
        // A `.localhost` probe: it proves that the stand-in sits in the resolver path, and nothing can leave.
        await inWindows(ctx, `new Promise((resolve) => require("http").get("http://us2548probe.localhost:1/")
            .on("error", () => resolve(true)).on("response", () => resolve(true)))`);
        ctx.expect((await localLookups(ctx)).join(" ")).toBe("us2548probe.localhost");
        await inWindows(ctx, "(() => { globalThis.__us2548dns.calls.length = 0; return true; })()");
        await body({ port: server.address().port, requests });
    } finally {
        await bestEffort(() => inWindows(ctx, `(() => { ${REMOVE_LOOKUP} return true; })()`));
        await bestEffort(() => mainScript(ctx, `${REMOVE_LOOKUP} return true;`));
        if (!scriptsEnabled) await bestEffort(() => ctx.app.settings.set("main.scripting.enabled", scriptsEnabled));
        await new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        });
    }
}

/** An Incognito page with the cookie clicks the guarded download that `board` claims; then the board opens the URL. */
async function claimFromIncognito(ctx, root, pages, name, marker) {
    const url = ctx.httpUrl(`/guarded?name=${name}&m=${marker}&cookie=1`);
    const page = await openBrowserPage(ctx, fixturePage(ctx, "downloads", "index.html"), { incognito: true });
    try {
        await page.editor.waitFor({ selector: "#download-open" });
        await page.editor.evaluate(`() => {
            document.cookie = "us2548=1; path=/";
            document.querySelector("#download-open").href = ${JSON.stringify(url)};
        }`);
        const board = await newBoardPage(ctx, root, pages, () => page.editor.click("#download-open"));
        ctx.expect(await guardedStats(ctx, marker)).toEqual({ requests: 1, withCookie: 1 });
        return await openInBoard(board, url);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

export default [
    test("content.open: an internet board cannot reach loopback, a full board can", async (ctx) => {
        await withBoards(ctx, ["internet", "full"], async ([internetRoot, fullRoot], pages) => {
            const refused = randomUUID();
            const allowed = randomUUID();
            const internet = await openOwnedBoard(ctx, internetRoot, pages);
            const denied = await openInBoard(internet, ctx.httpUrl(`/guarded?m=${refused}`));
            ctx.expect(denied.error).toContain('permission-denied: "network"');
            ctx.expect((await guardedStats(ctx, refused)).requests).toBe(0);

            const full = await openOwnedBoard(ctx, fullRoot, pages);
            const read = await openInBoard(full, ctx.httpUrl(`/guarded?m=${allowed}`));
            ctx.expect(read).toEqual({ text: `guarded ${allowed}\n`, error: "" });
            ctx.expect((await guardedStats(ctx, allowed)).requests).toBe(1);
        });
    }),

    test("content.open: a file link with a host is not read", async (ctx) => {
        // The share of this computer over the test's own file: no other computer is contacted.
        const file = path.resolve(ctx.fixture("us-2568/content-open/own.txt"));
        await ctx.app.fs.write(file, "shared text\n");
        ctx.expect(file.slice(0, 3).toUpperCase()).toBe("C:\\");
        const url = `file://127.0.0.1/${file[0]}$/${file.slice(3).split("\\").map(encodeURIComponent).join("/")}`;
        await withBoards(ctx, ["full"], async ([root], pages) => {
            const board = await openOwnedBoard(ctx, root, pages);
            const read = await openInBoard(board, url);
            ctx.expect(read.text).toBe("");
            ctx.expect(read.error !== "").toBe(true);
        });
    }, { requires: ["windows"] }),

    test("content.open: a claimed Incognito download is read through the page's session", async (ctx) => {
        await withBoards(ctx, ["claim-full"], async ([root], pages) => {
            const marker = randomUUID();
            const read = await claimFromIncognito(ctx, root, pages, "us2548-full.txt", marker);
            ctx.expect(read).toEqual({ text: `guarded ${marker}\n`, error: "" });
            ctx.expect(await guardedStats(ctx, marker)).toEqual({ requests: 2, withCookie: 2 });
        });
    }),

    test("content.open: the session path enforces the board's network permission", async (ctx) => {
        await withBoards(ctx, ["claim-internet"], async ([root], pages) => {
            const marker = randomUUID();
            const read = await claimFromIncognito(ctx, root, pages, "us2548-internet.txt", marker);
            ctx.expect(read.error !== "").toBe(true);
            ctx.expect((await guardedStats(ctx, marker)).requests).toBe(1);
        });
    }),

    test("content.open: a Mneme document needs full file access", async (ctx) => {
        await withBoards(ctx, ["none", "full"], async ([noneRoot, fullRoot], pages) => {
            const none = await openOwnedBoard(ctx, noneRoot, pages);
            const denied = await openInBoard(none, "mneme://us2548/secret.md");
            ctx.expect(denied.error).toContain('permission-denied: "fileSystem"');

            const full = await openOwnedBoard(ctx, fullRoot, pages);
            const passed = await openInBoard(full, "mneme://us2548/secret.md");
            // It gets as far as Mneme, which is not connected.
            ctx.expect(passed.error !== "" && !passed.error.includes("permission-denied")).toBe(true);
        });
    }),

    test("content.open: a board reads its own Mneme source and no other document", async (ctx) => {
        await withBoards(ctx, ["none"], async ([root], pages) => {
            const board = await newBoardPage(ctx, root, pages,
                () => ctx.app.pages.openUrl("mneme://us2548/own.us2548", { editor: `board-editor:${root}` }));
            const own = await openInBoard(board, "mneme://us2548/own.us2548#x");
            ctx.expect(own.error !== "" && !own.error.includes("permission-denied")).toBe(true);
            const other = await openInBoard(board, "mneme://us2548/other.us2548");
            ctx.expect(other.error).toContain('permission-denied: "fileSystem"');
        });
    }),

    test("content.open: a routed source is not looked up locally", async (ctx) => {
        await withRoute(ctx, async ({ port, requests }) => {
            await withBoards(ctx, ["claim-internet"], async ([root], pages) => {
                const profiles = await ctx.app.settings.get("browser-profiles");
                const linkBehavior = await ctx.app.settings.get("link-open-behavior");
                const name = `US-2548 Route ${Date.now().toString(36)}`;
                let page;
                try {
                    await ctx.app.settings.set("link-open-behavior", "internal-browser");
                    await ctx.app.settings.set("browser-profiles", [
                        ...profiles,
                        { name, color: "Dodger Blue", network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port } },
                    ]);
                    page = await openBrowserPage(ctx, `${ROUTED}/page`, { profile: name });
                    await page.editor.waitFor({ selector: "#download" });
                    const board = await newBoardPage(ctx, root, pages, () => page.editor.click("#download"));
                    const read = await openInBoard(board, `${ROUTED}/guarded?name=us2548-internet-routed.txt`);
                    ctx.expect((await localLookups(ctx)).join(" ")).toBe("");
                    ctx.expect(read).toEqual({ text: "proxied /guarded", error: "" });
                    ctx.expect(requests.filter((entry) => entry === "us2548.invalid/guarded").length).toBe(2);
                } finally {
                    await closeBrowserPage(ctx, page);
                    await bestEffort(() => ctx.app.settings.set("browser-profiles", profiles));
                    await bestEffort(() => ctx.app.settings.set("link-open-behavior", linkBehavior));
                }
            });
        });
    }),

    test("content.open: persephone.fetch looks a name up locally through a proxy, not through Tor", async (ctx) => {
        await withRoute(ctx, async ({ port, requests }) => {
            const socks = await startFakeSocks((request, response) => {
                response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
                response.end(`tor ${request.url}`);
            });
            const torIdle = () => ctx.waitFor("main.tor.status",
                (status) => !status.running && !status.pending && status.activePartitions.length === 0, { timeout: 15000 });
            let tor;
            try {
                await torIdle();
                tor = await installFakeTor(ctx, socks.port);
                await withBoards(ctx, ["internet"], async ([root], pages) => {
                    const board = await openOwnedBoard(ctx, root, pages);
                    const routed = await fetchInBoard(board, `${ROUTED}/fetch`, { tor: true });
                    ctx.expect((await localLookups(ctx)).join(" ")).toBe("");
                    ctx.expect(routed).toEqual({ text: "tor /fetch", error: "" });
                    // A literal and a localhost name are still checked on a Tor request.
                    for (const url of [ctx.httpUrl("/guarded?m=us2548-literal"), "http://app.localhost/x"]) {
                        const local = await fetchInBoard(board, url, { tor: true });
                        ctx.expect(local.error).toContain('permission-denied: "network"');
                    }
                    ctx.expect(socks.hits).toEqual(["/fetch"]);

                    // A proxy that the board names may reach the local network, so the name is checked here.
                    const named = await fetchInBoard(board, "http://us2548-private.invalid/x",
                        { proxy: `http://127.0.0.1:${port}` });
                    ctx.expect(named.error).toContain('permission-denied: "network"');
                    ctx.expect((await localLookups(ctx)).join(" ")).toBe("us2548-private.invalid");
                    ctx.expect(requests).toEqual([]);
                });
            } finally {
                // A fetch leaves the daemon running for a grace period; stop it before the settings go back.
                await bestEffort(() => mainScript(ctx, "torService.shutdown(); return true;"));
                try { await tor?.restore(); } finally { await socks.close(); }
            }
        });
    }, { requires: ["launch"] }),
];
