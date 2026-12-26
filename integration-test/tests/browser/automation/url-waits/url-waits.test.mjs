import { createServer } from "node:http";
import { test } from "../../../../lib/context.mjs";
import { inMain } from "../../../helpers/main-script.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WAIT = 20000;

/** The documents of the navigation tests. `held` leaves the response open until the test releases it. */
function route(path, port, request, response, held, html) {
    const other = `http://localhost:${port}`;
    const busy = `<script>addEventListener("message", (event) => {
        const until = Date.now() + event.data; while (Date.now() < until) {} });</script>`;
    if (path === "/held.png") return held(response, "image/png", "");
    if (path === "/held-doc") return held(response, "text/html", "<!doctype html><title>held doc</title><body>held doc");
    if (path === "/redirect") return response.writeHead(302, { location: "/two" }).end();
    // `localhost` is another site than 127.0.0.1, so this redirect changes the process of the page.
    if (path === "/redirect-cross") return response.writeHead(302, { location: `${other}/two` }).end();
    if (path === "/nocontent") return response.writeHead(204).end();
    if (path === "/attach") {
        response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="us-2658.bin"' });
        return response.end("data");
    }
    if (path === "/data") {
        response.writeHead(200, { "content-type": "text/plain", "content-length": "4", "cache-control": "no-store" });
        return response.end("data");
    }
    if (path === "/never") return undefined;
    if (path === "/two") return html("<title>two</title><body>page two");
    // The script starts a navigation that gives no new page while this document still loads.
    if (path === "/download-load") return html(`<title>dl</title><body><script>location.href = "/attach";</script><img src="/held.png">`);
    if (path === "/nocontent-load") return html(`<title>nc</title><body><script>location.href = "/nocontent";</script><img src="/held.png">`);
    if (path === "/client-redirect") return html(`<title>client</title><body><script>location.href = "/two";</script><img src="/held.png">`);
    if (path === "/hash-load") return html(`<title>hash</title><body><script>location.hash = "x";</script><img src="/held.png">`);
    if (path === "/cross") return html(`<title>cross</title><body>cross<iframe src="${other}/child"></iframe>`);
    if (path === "/cross-removed") return html(`<title>removed</title><body>removed<iframe src="${other}/child"></iframe>
        <script>setTimeout(() => document.querySelector("iframe").remove(), 500);</script>`);
    if (path === "/cross-held") return html(`<title>cross held</title><body>cross held<iframe src="${other}/held-doc"></iframe>`);
    if (path === "/unread") return html(`<title>unread</title><body>unread<script>fetch("/data");</script>`);
    if (path === "/pending-fetch") return html(`<title>pending</title><body>pending<script>fetch("/never");</script>`);
    if (path === "/child") return html("<body>child");
    // This frame has its own process and can be blocked alone.
    if (path === "/busy-child") return html(`<body>busy child${busy}`);
    if (path === "/busy-top") return html(`<title>busy</title><body>busy page<iframe src="${other}/busy-child"></iframe>`);
    if (path === "/held") return html(`<title>held</title><body>held page<iframe src="/child"></iframe><img src="/held.png${request.url.slice(path.length)}">`);
    return html(`<title>plain</title><body>plain page<iframe src="/child"></iframe>`);
}

/** A loopback server that keeps `/held.png` and `/held-doc` open until the test releases them. */
async function withServer(ctx, run) {
    let waiting = [];
    const counts = new Map();
    const release = () => {
        for (const { response, type, body } of waiting) { response.writeHead(200, { "content-type": type, "cache-control": "no-store" }); response.end(body); }
        waiting = [];
    };
    const server = createServer((request, response) => {
        const path = request.url.split("?")[0];
        counts.set(path, (counts.get(path) ?? 0) + 1);
        route(path, server.address().port, request, response,
            (held, type, body) => waiting.push({ response: held, type, body }),
            (body) => response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(`<!doctype html>${body}`));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    let page;
    try {
        page = await openBrowserPage(ctx, `${base}/plain`);
        await run(page.editor, { base, release, held: () => waiting.length, count: (path) => counts.get(path) ?? 0 });
    } finally {
        release();
        await closeBrowserPage(ctx, page);
        server.closeAllConnections();
        server.close();
    }
}

/** Start a navigation and return once its document is parsed and its image is held by the server. */
async function openHeld(ctx, editor, server, url) {
    await editor.navigate(url);
    for (let attempt = 0; attempt < 100; attempt += 1) {
        const ready = await editor.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "interactive"`)
            .catch(() => false);
        if (ready && server.held() > 0) return;
        await pause(100);
    }
    ctx.expect(`held document ${url}`).toBe("loaded");
}

/** Observe a wait without blocking the test. */
function track(promise) {
    const state = { done: false, result: undefined, error: undefined };
    state.finished = promise.then(
        (result) => { state.done = true; state.result = result; },
        (error) => { state.done = true; state.error = String(error.message ?? error); },
    );
    return state;
}

/** Run a synchronous loop of `ms` in the page's cross-site frame, so that frame answers nothing. */
async function blockFrame(editor, ms) {
    await editor.evaluate(`(document.querySelector("iframe").contentWindow.postMessage(${ms}, "*"), true)`);
    await pause(500);
}

async function openBusyPage(ctx, editor, base) {
    await editor.navigateAndWait(`${base}/busy-top`);
    await ctx.waitFor(() => editor.snapshot(), (text) => text.includes("busy child"), { timeout: WAIT });
    // The snapshot attached to the frame; a reload gives a frame that no wait or snapshot has used.
    await editor.navigateAndWait(`${base}/busy-top?again`);
    await ctx.waitFor(() => editor.evaluate("document.readyState"), (state) => state === "complete", { timeout: WAIT });
}

/** Start a navigation that the server holds and let its wait time out: the load stays pending. */
async function leavePending(ctx, editor, server) {
    await ctx.expect.rejects(() => editor.navigateAndWait(`${server.base}/held-doc`, { timeout: 700 }),
        { message: "Timed out waiting for navigation after 700 ms" });
}

/** Run a call and answer the held responses 1.5 s later; a call that waits for the old load sees it commit. */
async function releasedDuring(server, promise) {
    const wait = track(promise);
    await pause(1500);
    server.release();
    await wait.finished;
    return [wait.error, wait.result?.url, wait.result?.status];
}

/** A call that rejects at once, with `text` in its error. */
async function rejectsAtOnce(ctx, run, text) {
    const started = Date.now();
    await ctx.expect.rejects(run, { message: text });
    ctx.expect(Date.now() - started).toBeLessThan(5000);
}

async function untilHeld(ctx, server) {
    await ctx.waitFor(async () => server.held(), (held) => held > 0, { timeout: WAIT });
}

export default [
    test("a matching URL waits for domcontentloaded, load and networkidle", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            for (const waitUntil of ["domcontentloaded", "load", "networkidle"]) {
                const url = `${server.base}/held?${waitUntil}`;
                await openHeld(ctx, editor, server, url);
                const wait = track(editor.waitForURL(url, { waitUntil, timeout: WAIT }));
                await pause(1500);
                ctx.expect([waitUntil, wait.done]).toEqual([waitUntil, waitUntil === "domcontentloaded"]);
                server.release();
                await wait.finished;
                ctx.expect([waitUntil, wait.error, wait.result?.url, wait.result?.status]).toEqual([waitUntil, undefined, url, null]);
            }
        });
    }),

    test("a matching loaded page resolves for every waitUntil", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/plain`;
            for (const waitUntil of ["domcontentloaded", "load", "networkidle"]) {
                const result = await editor.waitForURL(url, { waitUntil, timeout: 5000 });
                ctx.expect([waitUntil, result.url]).toEqual([waitUntil, url]);
            }
        });
    }),

    test("the current URL with a hash matches", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/plain?h#section`;
            await editor.navigateAndWait(url);
            const result = await editor.waitForURL(url, { timeout: 5000 });
            ctx.expect(result.url).toBe(url);
        });
    }),

    test("pushState on a loading document still waits for load", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await openHeld(ctx, editor, server, `${server.base}/held?push`);
            await editor.evaluate(`(setTimeout(() => history.pushState({}, "", "/pushed"), 2000), true)`);
            const url = `${server.base}/pushed`;
            const wait = track(editor.waitForURL(url, { waitUntil: "load", timeout: WAIT }));
            await pause(3500);
            ctx.expect(wait.done).toBe(false);
            server.release();
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url]).toEqual([undefined, url]);
        });
    }),

    test("waits end: waitForNavigation follows a loading page with a loaded iframe", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            for (const waitUntil of ["load", "networkidle", "domcontentloaded"]) {
                const url = `${server.base}/held?nav-${waitUntil}`;
                await openHeld(ctx, editor, server, url);
                await ctx.waitFor(() => editor.evaluate("frames[0].document.readyState"), (state) => state === "complete");
                const wait = track(editor.waitForNavigation({ waitUntil, timeout: 8000 }));
                await pause(1500);
                // An adopted domcontentloaded wait ends at the next event of the page, so it is not checked here.
                if (waitUntil !== "domcontentloaded") ctx.expect([waitUntil, wait.done]).toEqual([waitUntil, false]);
                server.release();
                await wait.finished;
                ctx.expect([waitUntil, wait.error, wait.result?.url]).toEqual([waitUntil, undefined, url]);
            }
        });
    }),

    test("waits end: waitForNavigation does not count a page that had loaded", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await editor.navigateAndWait(`${server.base}/plain?done`);
            for (const waitUntil of ["load", "networkidle", "domcontentloaded"]) {
                const wait = track(editor.waitForNavigation({ waitUntil, timeout: 1500 }));
                await wait.finished;
                ctx.expect([waitUntil, wait.result, wait.error?.includes("Timed out waiting for navigation")])
                    .toEqual([waitUntil, undefined, true]);
            }
        });
    }),

    test("waits end: a response wait keeps its timeout while a frame is blocked", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await openBusyPage(ctx, editor, server.base);
            await blockFrame(editor, 8000);
            const started = Date.now();
            const wait = track(editor.waitForResponse(`${server.base}/never`, { timeout: 1000 }));
            await wait.finished;
            const elapsed = Date.now() - started;
            ctx.expect(wait.error).toContain("Timed out waiting for response after 1000 ms");
            ctx.expect(elapsed).toBeLessThan(4000);
        });
    }),

    test("waits end: a response wait sees the page while a frame is blocked", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await openBusyPage(ctx, editor, server.base);
            await blockFrame(editor, 8000);
            const started = Date.now();
            const wait = track(editor.waitForResponse(`${server.base}/child?main`, { timeout: 6000 }));
            await pause(300);
            await editor.evaluate(`(fetch("/child?main"), true)`);
            await wait.finished;
            ctx.expect([wait.error, wait.result?.status]).toEqual([undefined, 200]);
            ctx.expect(Date.now() - started).toBeLessThan(5000);
        });
    }),

    test("waits end: a navigation wait keeps its timeout while the page is blocked", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await editor.navigateAndWait(`${server.base}/plain?blocked`);
            await editor.evaluate(`(setTimeout(() => { const until = Date.now() + 8000; while (Date.now() < until) {} }, 100), true)`);
            await pause(500);
            const started = Date.now();
            const wait = track(editor.waitForNavigation({ timeout: 1000 }));
            await wait.finished;
            const elapsed = Date.now() - started;
            ctx.expect(wait.error).toContain("Timed out waiting for navigation after 1000 ms");
            ctx.expect(elapsed).toBeLessThan(4000);
        });
    }),

    test("waits end: a navigation result keeps the #fragment", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/plain?fragment#section`;
            ctx.expect((await editor.navigateAndWait(url)).url).toBe(url);
        });
    }),

    test("own navigation: the next navigateAndWait after a timed-out one returns its own page", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await leavePending(ctx, editor, server);
            const url = `${server.base}/two`;
            ctx.expect(await releasedDuring(server, editor.navigateAndWait(url, { timeout: WAIT }))).toEqual([undefined, url, 200]);
            ctx.expect(await editor.evaluate("location.href")).toBe(url);
        });
    }),

    test("own navigation: going back to the shown URL after a timed-out load does not reload the slow page", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/two?x`;
            await editor.navigateAndWait(url);
            await leavePending(ctx, editor, server);
            ctx.expect(await releasedDuring(server, editor.navigateAndWait(url, { timeout: WAIT }))).toEqual([undefined, url, 200]);
            ctx.expect(await editor.evaluate("location.href")).toBe(url);
            ctx.expect(server.count("/held-doc")).toBe(1);
        });
    }),

    test("own navigation: a retry of the slow URL loads it again", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await leavePending(ctx, editor, server);
            const url = `${server.base}/held-doc`;
            ctx.expect(await releasedDuring(server, editor.navigateAndWait(url, { timeout: WAIT }))).toEqual([undefined, url, 200]);
            ctx.expect(server.count("/held-doc")).toBe(2);
        });
    }),

    test("own navigation: back and reload drop a load that is still pending", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/plain`;
            await editor.navigateAndWait(`${server.base}/two`);
            await leavePending(ctx, editor, server);
            ctx.expect((await releasedDuring(server, editor.back({ timeout: WAIT }))).slice(0, 2)).toEqual([undefined, url]);
            await leavePending(ctx, editor, server);
            ctx.expect((await releasedDuring(server, editor.reload({ timeout: WAIT }))).slice(0, 2)).toEqual([undefined, url]);
            ctx.expect(await editor.evaluate("location.href")).toBe(url);
        });
    }),

    test("own navigation: server and client redirects are followed", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const two = `${server.base}/two`;
            const expected = [
                ["/redirect", two],
                ["/redirect-cross", `${server.base.replace("127.0.0.1", "localhost")}/two`],
                ["/client-redirect", two],
            ];
            for (const [path, url] of expected) {
                const result = await editor.navigateAndWait(`${server.base}${path}`, { timeout: WAIT });
                ctx.expect([path, result.url, result.status]).toEqual([path, url, 200]);
            }
        });
    }),

    test("own navigation: a 204 answer and a download are named at once", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            for (const [path, text] of [["/nocontent", "the server answered 204"], ["/attach", "started a download"]]) {
                await rejectsAtOnce(ctx, () => editor.navigateAndWait(`${server.base}${path}`, { timeout: WAIT }), text);
                ctx.expect(await editor.evaluate("location.href")).toBe(`${server.base}/plain`);
            }
        });
    }),

    test("own navigation: a download that the loaded page starts does not fail the wait", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            for (const [path, started] of [["/download-load", "/attach"], ["/nocontent-load", "/nocontent"]]) {
                const url = `${server.base}${path}`;
                const wait = track(editor.navigateAndWait(url, { timeout: WAIT }));
                await ctx.waitFor(async () => server.count(started) > 0 && server.held() > 0, (ready) => ready, { timeout: WAIT });
                // Longer than the time the wait gives a cancelled request to be announced as a download.
                await pause(1500);
                ctx.expect([path, wait.done, wait.error]).toEqual([path, false, undefined]);
                server.release();
                await wait.finished;
                ctx.expect([path, wait.error, wait.result?.url, wait.result?.status]).toEqual([path, undefined, url, 200]);
            }
        });
    }),

    test("own navigation: a load that is stopped or replaced is answered at once", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/held-doc`;
            const replaced = track(editor.navigateAndWait(url, { timeout: WAIT }));
            await untilHeld(ctx, server);
            await editor.navigate(`${server.base}/two`);
            await replaced.finished;
            ctx.expect(replaced.error).toContain("Navigation was cancelled");

            server.release();
            await ctx.waitFor(() => editor.evaluate("location.href"), (href) => href === `${server.base}/two`, { timeout: WAIT });
            const stopped = track(editor.navigateAndWait(url, { timeout: WAIT }));
            await untilHeld(ctx, server);
            await inMain(ctx, `electron.webContents.getAllWebContents()
                .filter((wc) => wc.getType() === "webview" && wc.getURL().startsWith(${JSON.stringify(server.base)}))
                .forEach((wc) => wc.stop()); return true;`);
            await stopped.finished;
            ctx.expect(stopped.error).toContain("Navigation was cancelled");
        });
    }),

    test("own navigation: a history change of the old page does not end the wait", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await editor.evaluate(`(setTimeout(() => history.pushState({}, "", "/pushed"), 1000), true)`);
            const url = `${server.base}/held-doc`;
            const wait = track(editor.navigateAndWait(url, { timeout: WAIT }));
            await pause(2500);
            ctx.expect([wait.done, wait.result?.url]).toEqual([false, undefined]);
            server.release();
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url, wait.result?.status]).toEqual([undefined, url, 200]);
        });
    }),

    test("own navigation: an invalid URL fails at once", async (ctx) => {
        await withServer(ctx, async (editor) => {
            await rejectsAtOnce(ctx, () => editor.navigateAndWait("http://[bad", { timeout: WAIT }), "ERR_INVALID_URL");
        });
    }),

    test("a hash change during load keeps the status and waits for load", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/hash-load`;
            const wait = track(editor.navigateAndWait(url, { timeout: WAIT }));
            await untilHeld(ctx, server);
            await pause(1000);
            ctx.expect([wait.done, wait.result?.url]).toEqual([false, undefined]);
            server.release();
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url, wait.result?.status]).toEqual([undefined, `${url}#x`, 200]);
        });
    }),

    test("a hash change during a load that waitForNavigation took over does not end it", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/held?adopted`;
            await openHeld(ctx, editor, server, url);
            const wait = track(editor.waitForNavigation({ timeout: WAIT }));
            await pause(1000);
            await editor.evaluate(`location.hash = "y"`);
            await pause(1000);
            ctx.expect([wait.done, wait.result?.url]).toEqual([false, undefined]);
            server.release();
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url]).toEqual([undefined, `${url}#y`]);
        });
    }),

    test("network idle: a page with a cross-site iframe becomes idle", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/cross`;
            const options = { waitUntil: "networkidle", timeout: 8000 };
            ctx.expect((await editor.navigateAndWait(url, options)).status).toBe(200);
            ctx.expect((await editor.reload(options)).status).toBe(200);
        });
    }),

    test("network idle: a removed cross-site iframe does not stay counted", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const result = await editor.navigateAndWait(`${server.base}/cross-removed`, { waitUntil: "networkidle", timeout: 8000 });
            ctx.expect(result.status).toBe(200);
        });
    }),

    test("network idle: a response body that the page never reads is not in flight", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const result = await editor.navigateAndWait(`${server.base}/unread`, { waitUntil: "networkidle", timeout: 8000 });
            ctx.expect(result.status).toBe(200);
        });
    }),

    test("network idle: a loading frame and an unanswered request still keep the page busy", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/cross-held`;
            const wait = track(editor.navigateAndWait(url, { waitUntil: "networkidle", timeout: WAIT }));
            await untilHeld(ctx, server);
            await pause(1500);
            ctx.expect(wait.done).toBe(false);
            server.release();
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url, wait.result?.status]).toEqual([undefined, url, 200]);
            await ctx.expect.rejects(
                () => editor.navigateAndWait(`${server.base}/pending-fetch`, { waitUntil: "networkidle", timeout: 3000 }),
                { message: "Timed out waiting for navigation after 3000 ms" });
        });
    }),

    test("url patterns: waitForURL takes a path and a glob", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/plain?q=1#s`;
            await editor.navigateAndWait(url);
            for (const pattern of ["/plain", "/plain?q=1", "/plain#s", "/pl*", "**/plain?q=1#s"]) {
                const result = await editor.waitForURL(pattern, { timeout: 3000 });
                ctx.expect([pattern, result.url]).toEqual([pattern, url]);
            }
            await ctx.expect.rejects(() => editor.waitForURL("/plain?q=2", { timeout: 700 }),
                { message: "Timed out waiting for URL match after 700 ms" });
        });
    }),

    test("url patterns: waitForResponse takes a path and a glob", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            for (const [pattern, fetched] of [["/data", "/data?x=1"], ["**/data", "/data"]]) {
                const wait = track(editor.waitForResponse(pattern, { timeout: 5000 }));
                await pause(500);
                await editor.evaluate(`fetch(${JSON.stringify(fetched)}).then(() => true)`);
                await wait.finished;
                ctx.expect([pattern, wait.error, wait.result?.status, wait.result?.url])
                    .toEqual([pattern, undefined, 200, server.base + fetched]);
            }
        });
    }),

    test("url patterns: a path pattern skips data: and blob: URLs", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const wait = track(editor.waitForResponse("/**", { timeout: 5000 }));
            await pause(500);
            await editor.evaluate(`(async () => {
                await (await fetch("data:text/plain,x")).text();
                await (await fetch(URL.createObjectURL(new Blob(["y"])))).text();
                await fetch("/data");
                return true;
            })()`);
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url]).toEqual([undefined, `${server.base}/data`]);
        });
    }),

    test("url patterns: an exact URL with * still matches", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            const url = `${server.base}/data?q=*`;
            const wait = track(editor.waitForResponse(url, { timeout: 5000 }));
            await pause(500);
            await editor.evaluate(`fetch(${JSON.stringify(url)}).then(() => true)`);
            await wait.finished;
            ctx.expect([wait.error, wait.result?.url]).toEqual([undefined, url]);
        });
    }),

    test("url patterns: a timeout names the pattern and not a page URL", async (ctx) => {
        await withServer(ctx, async (editor, server) => {
            await editor.navigateAndWait(`${server.base}/plain?secret=abc`);
            const navigation = track(editor.waitForURL("/nope", { timeout: 700 }));
            await navigation.finished;
            ctx.expect(navigation.error).toContain('"/nope" (path');
            const response = track(editor.waitForResponse("**/nope", { timeout: 1500 }));
            await pause(500);
            await editor.evaluate(`fetch("/data").then(() => true)`);
            await response.finished;
            ctx.expect(response.error).toContain('"**/nope" (glob');
            ctx.expect(response.error).toContain("did not match: 1.");
            for (const error of [navigation.error, response.error]) {
                ctx.expect([error.includes("secret"), error.includes("127.0.0.1")]).toEqual([false, false]);
            }
        });
    }),
];
