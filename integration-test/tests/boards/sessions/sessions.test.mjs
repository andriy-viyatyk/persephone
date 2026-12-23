import http from "node:http";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

// A session host matches the default port only (no host:port can be declared), so the fixture server takes
// port 80 on the loopback address. Binding port 80 needs privileges outside Windows.
const OPTIONS = { requires: ["windows"] };
const DECLARED = "http://127.0.0.1";
const UNDECLARED = "http://localhost";
const QUIET_MS = 1500;

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

async function startServer() {
    const seen = [];
    let leave = false;
    const server = http.createServer((request, response) => {
        const { pathname } = new URL(request.url, DECLARED);
        seen.push(`${request.headers.host}${pathname}`);
        if (pathname === "/redirect") {
            response.writeHead(302, { Location: `${UNDECLARED}/landed` }).end();
            return;
        }
        if (pathname === "/leave") {
            response.writeHead(200, { "Cache-Control": "no-store" }).end(leave ? "yes" : "no");
            return;
        }
        // "/page" keeps pinging, so the test can see whether the page is still alive. "/landed" leaves on request.
        const script = pathname === "/landed"
            ? `const timer = setInterval(async () => { if ((await (await fetch("/leave")).text()) === "yes") { clearInterval(timer); location.href = "/off-host"; } }, 100);`
            : pathname === "/page" ? `setInterval(() => fetch("/ping"), 100);` : "";
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
            .end(`<!doctype html><title>Session fixture ${pathname}</title><p>fixture</p><script>${script}</script>`);
    });
    await new Promise((resolve, reject) => {
        server.once("error", (error) => reject(new Error(`Port 80 on 127.0.0.1 is needed for this test: ${error.message}`)));
        server.listen(80, "127.0.0.1", resolve);
    });
    return {
        seen,
        count: (entry) => seen.filter((item) => item === entry).length,
        allowLeave: () => { leave = true; },
        close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
    };
}

/** Trust and open the fixture board, run the body, and always close the board (which closes its sessions). */
async function withSessionBoard(ctx, run) {
    const root = fixtureBoard(ctx, "sessions/session-board");
    const server = await startServer();
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await run(server, (body, ...args) => page.editor.evaluate(body, { args }));
    } finally {
        await bestEffort(() => closeBoardPage(ctx, page?.id));
        await bestEffort(() => untrustBoard(ctx, root));
        await bestEffort(() => server.close());
    }
}

const openSession = `async (options) => {
    const session = await window.persephone.browserSession.open("fixture", options);
    window.__session = session;
    window.__attention = [];
    session.onAttention((attention) => window.__attention.push(attention ?? null));
    return { visible: session.state.visible, url: session.state.url };
}`;

export default [
    test("a hidden browser session opens its page, answers a site script call and closes", async (ctx) => {
        await withSessionBoard(ctx, async (server, evaluate) => {
            const opened = await evaluate(openSession, { url: `${DECLARED}/page` });
            ctx.expect(opened.visible).toBe(false);
            const info = await evaluate("async () => await window.__session.app.info()");
            ctx.expect(info.title).toBe("Session fixture /page");
            ctx.expect(info.href).toBe(`${DECLARED}/page`);
            await ctx.waitFor(async () => server.count("127.0.0.1/ping"), (count) => count > 2);

            const after = await evaluate(`async () => {
                await window.__session.close();
                try { await window.__session.app.info(); return "no error"; }
                catch (error) { return error.code; }
            }`);
            ctx.expect(after).toBe("not-found");
            // The page itself is gone: its pings stop.
            let last = -1;
            let since = 0;
            await ctx.waitFor(async () => {
                const count = server.count("127.0.0.1/ping");
                if (count !== last) { last = count; since = Date.now(); }
                return Date.now() - since;
            }, (quiet) => quiet >= QUIET_MS, { timeout: 10000 });
        });
    }, OPTIONS),

    test("a hidden session follows an off-host redirect on its first load and refuses a later off-host navigation", async (ctx) => {
        await withSessionBoard(ctx, async (server, evaluate) => {
            await evaluate(openSession, { url: `${DECLARED}/redirect` });
            await ctx.waitFor(() => evaluate("() => window.__session.state.url"), (url) => url === `${UNDECLARED}/landed`);
            // The page's own polling shows that it is running on the undeclared host.
            await ctx.waitFor(async () => server.count("localhost/leave"), (count) => count > 2);
            ctx.expect(await evaluate("() => window.__attention")).toEqual([]);

            server.allowLeave();
            const attention = await ctx.waitFor(() => evaluate("() => window.__attention"), (list) => list.length > 0);
            ctx.expect(attention[0]).toEqual({ reason: "navigation-blocked", url: `${UNDECLARED}/off-host` });
            const state = await evaluate("() => window.__session.state");
            ctx.expect(state.visible).toBe(false);
            ctx.expect(state.url).toBe(`${UNDECLARED}/landed`);
            ctx.expect(state.attention).toEqual({ reason: "navigation-blocked", url: `${UNDECLARED}/off-host` });
            ctx.expect(server.count("localhost/off-host")).toBe(0);
        });
    }, OPTIONS),

    test("a private browser session opens its page without the default profile's cookies", async (ctx) => {
        await withSessionBoard(ctx, async (server, evaluate) => {
            await evaluate(openSession, { url: `${DECLARED}/private` });
            ctx.expect(await evaluate("async () => await window.__session.app.setCookie()")).toBe("fixture_session=1");
            await evaluate("async () => { await window.__session.close(); }");

            const opened = await evaluate(openSession, { url: `${DECLARED}/private`, private: true });
            ctx.expect(opened.visible).toBe(false);
            const info = await evaluate("async () => await window.__session.app.info()");
            ctx.expect(info.title).toBe("Session fixture /private");
            ctx.expect(info.cookie).toBe("");
            await evaluate("async () => { await window.__session.close(); }");
        });
    }, OPTIONS),

    test("a second click on the tab's sessions button closes its popover", async (ctx) => {
        await withSessionBoard(ctx, async (_server, evaluate) => {
            await evaluate(openSession, { url: `${DECLARED}/page` });
            const button = '[data-name="tab-sessions"]';
            const open = () => ctx.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-name=\"tab-sessions-popover\"]'))");
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, Boolean);
            await ctx.app.window.screen.click(button);
            await ctx.waitFor(open, (shown) => !shown);
            await evaluate("async () => { await window.__session.close(); }");
        });
    }, OPTIONS),
];
