import { execFileSync } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { inMain } from "../../helpers/main-script.mjs";

const BOARD = "window-reload/reload-board";
const PROVIDER = "window-reload/echo-provider";
const DECLARED = "http://127.0.0.1";
const QUIET_MS = 1500;
const LAUNCH = { requires: ["launch"] };

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

async function withReloadBoard(ctx, run, { provider = false } = {}) {
    const root = fixtureBoard(ctx, BOARD);
    const providerRoot = provider ? fixtureBoard(ctx, PROVIDER) : undefined;
    let page;
    try {
        if (providerRoot) await trustFixtureBoard(ctx, providerRoot);
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await run({ root, page, evaluate: (body, ...args) => page.editor.evaluate(body, { args }) });
    } finally {
        await bestEffort(() => closeBoardPage(ctx, page?.id));
        await bestEffort(() => untrustBoard(ctx, root));
        await bestEffort(() => untrustBoard(ctx, providerRoot));
    }
}

/** The product path of a document replacement: the language reload. */
async function reloadWindow(ctx) {
    await ctx.app.window.screen.evaluate("() => { window.__beforeReload = true; }");
    await inMain(ctx, "openWindows.send(\"eReloadForLanguage\", undefined)");
    await ctx.waitFor(
        () => ctx.app.window.screen.evaluate("() => window.__beforeReload !== true"),
        Boolean, { retryErrors: true, timeout: 60000 },
    );
}

async function waitForFrame(ctx, pageId) {
    await ctx.waitFor(
        () => ctx.call(`pages[${JSON.stringify(pageId)}].editor.frameReady`),
        (value) => value === true, { retryErrors: true, timeout: 30000 },
    );
}

/** Resolves when the value did not change for QUIET_MS. */
async function waitForQuiet(ctx, read) {
    let last;
    let since = Date.now();
    await ctx.waitFor(async () => {
        const value = await read();
        if (value !== last) { last = value; since = Date.now(); }
        return Date.now() - since;
    }, (quiet) => quiet >= QUIET_MS, { timeout: 10000 });
}

async function waitForGrowth(ctx, read) {
    const start = await read();
    await ctx.waitFor(read, (value) => value > start + 5, { timeout: 10000 });
}

/** Starts the heartbeat script and returns a reader of its file's size. */
async function startHeartbeat(ctx, board, file, busy) {
    await resetBoardFile(ctx, board.root, file, "");
    await board.evaluate(`(file, busy) => {
        window.persephone.execute("node scripts/heartbeat.js " + file, busy ? { name: "beat" } : undefined);
        if (busy) window.persephone.setBoardBusy(true);
    }`, file, busy);
    const read = async () => (await ctx.app.fs.read(path.join(board.root, file))).length;
    await waitForGrowth(ctx, read);
    return read;
}

async function startServer() {
    let pings = 0;
    const server = http.createServer((request, response) => {
        if (request.url === "/ping") pings += 1;
        const script = request.url === "/page" ? "setInterval(() => fetch(\"/ping\"), 100);" : "";
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
            .end(`<!doctype html><title>Reload fixture</title><p>fixture</p><script>${script}</script>`);
    });
    await new Promise((resolve, reject) => {
        server.once("error", (error) => reject(new Error(`Port 80 on 127.0.0.1 is needed for this test: ${error.message}`)));
        server.listen(80, "127.0.0.1", resolve);
    });
    return {
        pings: () => pings,
        close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
    };
}

export default [
    test("a reload ends the old frame's watches and its host registration", async (ctx) => {
        await withReloadBoard(ctx, async ({ page, evaluate }) => {
            const refCount = async () => (await inMain(ctx, "boardProtocol.getRegistrations()")).registrations
                .find((entry) => /reload-board$/i.test(entry.root))?.refCount;
            ctx.expect(await refCount()).toBe(1);
            await evaluate(`async () => {
                await Promise.all(Array.from({ length: 64 }, () => window.persephone.watch("data/watched.txt", () => {})));
            }`);
            await reloadWindow(ctx);
            await waitForFrame(ctx, page.id);
            ctx.expect(await evaluate(`async () => {
                try { await window.persephone.watch("data/watched.txt", () => {}); return "watching"; }
                catch (error) { return error.code; }
            }`)).toBe("watching");
            ctx.expect(await refCount()).toBe(1);
        });
    }, LAUNCH),

    test("a reload ends a job of a board that is not busy", async (ctx) => {
        await withReloadBoard(ctx, async (board) => {
            const size = await startHeartbeat(ctx, board, "data/idle.txt", false);
            await reloadWindow(ctx);
            await waitForFrame(ctx, board.page.id);
            await waitForQuiet(ctx, size);
        });
    }, LAUNCH),

    test("a busy board keeps its job and stays busy over a reload", async (ctx) => {
        await withReloadBoard(ctx, async (board) => {
            const size = await startHeartbeat(ctx, board, "data/busy.txt", true);
            await reloadWindow(ctx);
            await waitForFrame(ctx, board.page.id);
            await waitForGrowth(ctx, size);
            ctx.expect(await board.evaluate("async () => await window.persephone.getBoardBusy()")).toBe(true);
            ctx.expect(await board.evaluate("async () => (await window.persephone.getJobs()).map((job) => job.name)"))
                .toEqual(["beat"]);
            await closeBoardPage(ctx, board.page.id);
            await waitForQuiet(ctx, size);
        });
    }, LAUNCH),

    test("a hidden busy board keeps its job until its page closes", async (ctx) => {
        await withReloadBoard(ctx, async (board) => {
            const textFile = ctx.fixture("boards/window-reload/other.txt");
            await ctx.app.fs.write(textFile, "other");
            const size = await startHeartbeat(ctx, board, "data/hidden.txt", true);
            ctx.expect(await ctx.app.pages.navigatePageTo(board.page.id, textFile)).toBe(true);
            await reloadWindow(ctx);
            await ctx.waitFor(() => ctx.app.pages[board.page.id].content, (value) => value === "other",
                { retryErrors: true, timeout: 30000 });
            await waitForGrowth(ctx, size);
            await closeBoardPage(ctx, board.page.id);
            await waitForQuiet(ctx, size);
        });
    }, LAUNCH),

    test("a reload closes the frame's browser session", async (ctx) => {
        const server = await startServer();
        try {
            await withReloadBoard(ctx, async ({ page, evaluate }) => {
                await evaluate(`async (url) => { await window.persephone.browserSession.open("fixture", { url }); }`,
                    `${DECLARED}/page`);
                await ctx.waitFor(async () => server.pings(), (count) => count > 2);
                await reloadWindow(ctx);
                await waitForFrame(ctx, page.id);
                await waitForQuiet(ctx, async () => server.pings());
            });
        } finally {
            await bestEffort(() => server.close());
        }
    }, { requires: ["launch", "windows"] }),

    test("a resumable provider sees a detach and the page attaches again", async (ctx) => {
        await withReloadBoard(ctx, async ({ page, evaluate }) => {
            const open = `async () => {
                window.echo = await window.persephone.getCapability("fixture.reload-echo", { version: 1 });
                window.channel = await window.echo.open();
                await new Promise((resolve) => window.channel.onMessage(resolve));
            }`;
            const log = () => evaluate("async () => await window.echo.log()");
            await evaluate(open);
            await reloadWindow(ctx);
            await waitForFrame(ctx, page.id);
            await evaluate(open);
            const events = await ctx.waitFor(log, (value) => value.some((event) => event.type === "close"));
            ctx.expect(events.filter((event) => event.type !== "open"))
                .toEqual([{ type: "close", code: "channel-detached" }]);
            ctx.expect(events.filter((event) => event.type === "open").length).toBe(2);
            await evaluate("() => window.channel.close()");
        }, { provider: true });
    }, LAUNCH),

    // Guard: passes with and without the reap at a reload.
    test("a terminal session survives a reload", async (ctx) => {
        await withReloadBoard(ctx, async ({ page, evaluate }) => {
            // Node is the shell: a console program, unlike the Electron binary that runs the tests.
            const options = {
                shell: execFileSync("where.exe", ["node.exe"], { encoding: "utf8" }).split(/\r?\n/)[0],
                args: ["-e", "setTimeout(() => process.exit(0), 60000);"],
                cols: 80, rows: 24, shellIntegration: false,
            };
            const connect = `window.terminal = await window.persephone.getCapability("terminal", { version: 1 });`;
            const opened = `await new Promise((resolve) => window.channel.onMessage((message) => {
                if (message.type === "opened") resolve(message);
            }))`;
            const sessionId = await evaluate(`async (options) => {
                ${connect}
                window.channel = await window.terminal.open(options);
                return (${opened}).sessionId;
            }`, options);
            await reloadWindow(ctx);
            await waitForFrame(ctx, page.id);
            const result = await evaluate(`async (sessionId) => {
                ${connect}
                const listed = (await window.terminal.sessions()).sessions.map((session) => session.id);
                window.channel = await window.terminal.attach({ sessionId, cols: 80, rows: 24 });
                const resumed = (${opened}).resumed;
                window.channel.close();
                return { listed, resumed };
            }`, sessionId);
            ctx.expect(result).toEqual({ listed: [sessionId], resumed: true });
        });
    }, { requires: ["launch", "windows"] }),
];
