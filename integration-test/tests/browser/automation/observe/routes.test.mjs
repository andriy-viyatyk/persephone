import { createServer } from "node:http";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";

/** A loopback server whose `/api` answers "real" and counts its requests. */
async function withPage(ctx, run) {
    let hits = 0;
    const server = createServer((request, response) => {
        const api = request.url.startsWith("/api");
        if (api) hits++;
        response.writeHead(200, { "content-type": api ? "text/plain" : "text/html", "cache-control": "no-store" });
        response.end(api ? "real" : "<!doctype html><title>routes</title><body>routes");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let page;
    try {
        page = await openBrowserPage(ctx, `http://127.0.0.1:${server.address().port}/`);
        await run(page.editor, { hits: () => hits, reset: () => { hits = 0; } });
    } finally {
        try { await page?.editor.unrouteAll(); } catch { /* cleanup must not hide the test's own error */ }
        await closeBrowserPage(ctx, page);
        server.closeAllConnections();
        server.close();
    }
}

/** A POST to `/api` from the page: the status, the text and the time it took. */
const POST = `(async () => {
    const start = performance.now();
    const response = await fetch("/api", { method: "POST" });
    return { status: response.status, text: await response.text(), ms: performance.now() - start };
})()`;

const startPost = (editor) => editor.evaluate(`(window.answer = undefined, fetch("/api", { method: "POST" })
    .then(async (response) => { window.answer = response.status + " " + await response.text(); },
        (error) => { window.answer = String(error); }), true)`);

const answer = (editor) => editor.evaluate("window.answer ?? null");

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitAnswer(editor) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        const value = await answer(editor);
        if (value !== null) return value;
        await pause(100);
    }
    return "no answer";
}

export default [
    test("a delayed one-time route answers and the server is not called", async (ctx) => {
        await withPage(ctx, async (editor, server) => {
            await editor.route({ regex: "/api" }, { status: 500, body: "mock", delayMs: 500 }, { times: 1 });
            const mocked = await editor.evaluate(POST);
            ctx.expect([mocked.status, mocked.text, server.hits()]).toEqual([500, "mock", 0]);

            await editor.route({ regex: "/api" }, { delayMs: 500 }, { times: 1 });
            const delayed = await editor.evaluate(POST);
            ctx.expect([delayed.text, server.hits()]).toEqual(["real", 1]);
            ctx.expect(delayed.ms >= 450).toBe(true);
        });
    }),

    test("unroute during a delayed one-time route keeps the mock", async (ctx) => {
        await withPage(ctx, async (editor, server) => {
            await editor.route({ regex: "/api" }, { status: 500, body: "mock", delayMs: 2000 }, { times: 1 });
            await startPost(editor);
            await pause(500);
            await editor.unrouteAll();
            ctx.expect([await waitAnswer(editor), server.hits()]).toEqual(["500 mock", 0]);
        });
    }),

    test("unroute releases a delayed request unchanged", async (ctx) => {
        await withPage(ctx, async (editor, server) => {
            await editor.route({ regex: "/api" }, { status: 500, body: "mock", delayMs: 30000 });
            await startPost(editor);
            await pause(500);
            await editor.unrouteAll();
            ctx.expect([await waitAnswer(editor), server.hits()]).toEqual(["200 real", 1]);
        });
    }),

    test("no request hangs when a times route runs out", async (ctx) => {
        await withPage(ctx, async (editor, server) => {
            for (let round = 0; round < 10; round += 1) {
                server.reset();
                await editor.route({ regex: "/api" }, { status: 200, body: "mock" }, { times: 2 });
                const answers = await editor.evaluate(`Promise.all([1, 2, 3, 4].map((n) => Promise.race([
                    fetch("/api?n=" + n).then((response) => response.text()),
                    new Promise((resolve) => setTimeout(() => resolve("hung"), 5000)),
                ])))`);
                ctx.expect([round, [...answers].sort(), server.hits()]).toEqual([round, ["mock", "mock", "real", "real"], 2]);
            }
        });
    }),

    test("a route takes a path, and unroute removes it", async (ctx) => {
        await withPage(ctx, async (editor, server) => {
            await editor.route("/api", { body: "mock" });
            const mocked = await editor.evaluate(POST);
            ctx.expect([mocked.text, server.hits()]).toEqual(["mock", 0]);
            await editor.unroute("/api");
            ctx.expect((await editor.evaluate(POST)).text).toBe("real");
        });
    }),
];
