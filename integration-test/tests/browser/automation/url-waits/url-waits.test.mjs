import { createServer } from "node:http";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WAIT = 20000;

/** A loopback server that keeps `/held.png` open until the test releases it. */
async function withServer(ctx, run) {
    let held = [];
    const release = () => {
        for (const response of held) { response.writeHead(200, { "content-type": "image/png" }); response.end(); }
        held = [];
    };
    const server = createServer((request, response) => {
        const path = request.url.split("?")[0];
        if (path === "/held.png") { held.push(response); return; }
        response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
        if (path === "/child") response.end("<!doctype html><body>child");
        // `localhost` is another site than 127.0.0.1, so this frame has its own process and can be blocked alone.
        else if (path === "/busy-child") response.end(`<!doctype html><body>busy child<script>addEventListener("message", (event) => {
            const until = Date.now() + event.data; while (Date.now() < until) {} });</script>`);
        else if (path === "/busy-top") response.end(`<!doctype html><title>busy</title><body>busy page<iframe src="http://localhost:${server.address().port}/busy-child"></iframe>`);
        else if (path === "/held") response.end(`<!doctype html><title>held</title><body>held page<iframe src="/child"></iframe><img src="/held.png${request.url.slice(path.length)}">`);
        else response.end(`<!doctype html><title>plain</title><body>plain page<iframe src="/child"></iframe>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    let page;
    try {
        page = await openBrowserPage(ctx, `${base}/plain`);
        await run(page.editor, { base, release, held: () => held.length });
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
];
