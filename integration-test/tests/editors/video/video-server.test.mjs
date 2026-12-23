import { createServer, request as httpRequest } from "node:http";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { startRedirectOrigins } from "../../helpers/redirect-origins.mjs";
import { moveToNewWindow } from "../../core/documents/helpers.mjs";
import { makeWav, openVideoPage } from "../helpers.mjs";

const folder = "video-server";
const STREAM = /^http:\/\/127\.0\.0\.1:(\d+)\/video-stream\/[^/]+$/;

function listen(server, port = 0) {
    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve(server.address().port));
    });
}

function close(server) {
    return new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
    });
}

/** A free loopback port for `video-stream.port`, set in the app. */
async function useFreePort(ctx) {
    const probe = createServer();
    const port = await listen(probe);
    await close(probe);
    await ctx.app.settings.set("video-stream.port", port);
    return port;
}

/** An app whose video server has not started yet. */
async function freshServer(ctx) {
    await ctx.restartApp();
    return useFreePort(ctx);
}

const mediaSrcScript = (pageId) =>
    `document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"] video')?.getAttribute("src") ?? ""`;

/** The `src` of the page's media element, once it has one that `accept`s. */
async function mediaSrc(ctx, pageId, accept = Boolean) {
    await ctx.app.pages.showPage(pageId);
    return ctx.waitFor(
        () => ctx.app.window.screen.evaluate(`() => ${mediaSrcScript(pageId)}`),
        (src) => Boolean(src) && accept(src),
        { retryErrors: true },
    );
}

const openWav = (ctx, name) => openVideoPage(ctx, `${folder}/${name}`);

/** Status of a small range request, 0 when the request fails. */
async function status(url) {
    try {
        const response = await fetch(url, { headers: { Range: "bytes=0-99" } });
        await response.arrayBuffer();
        return response.status;
    } catch {
        return 0;
    }
}

const writeWav = async (ctx, name) => {
    const filePath = ctx.fixture(`${folder}/${name}/audio.wav`);
    await ctx.script(`await app.fs.writeBinary(${JSON.stringify(filePath)}, Buffer.from(${JSON.stringify(makeWav().toString("base64"))}, "base64"));`);
    return filePath;
};

// ── Source servers ─────────────────────────────────────────────────

/** The requests of the test itself use this range; the player's requests use others. */
const HELD_RANGE = "bytes=7-";

/**
 * A `serve` handler for a source: `HELD_RANGE` is recorded and held open (with 1 KB of an announced large
 * body, or with no answer at all), every other request gets a whole WAV.
 */
function source(held, { answer }) {
    const wav = makeWav();
    return (request, response) => {
        if (request.headers.range !== HELD_RANGE) {
            response.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
            response.end(wav);
            return;
        }
        const record = { headers: request.headers, closed: false };
        held.push(record);
        response.on("close", () => { record.closed = true; });
        if (!answer) return;
        response.writeHead(206, {
            "Content-Type": "audio/wav",
            "Content-Length": 100_000_000,
            "Content-Range": "bytes 7-100000006/200000000",
        });
        response.write(Buffer.alloc(1024));
    };
}

/** Submit a source to a video page and return the stream URL its media element gets. */
async function submitSource(ctx, name, text) {
    const page = await openWav(ctx, name);
    const first = await mediaSrc(ctx, page.id, (src) => STREAM.test(src));
    await page.node.editor.submitUrl(text);
    return mediaSrc(ctx, page.id, (src) => STREAM.test(src) && src !== first);
}

const closedWithin = (ctx, record) =>
    ctx.waitFor(() => record.closed, Boolean, { timeout: 5000 });

export default [
    test("Video server: two videos opened at once share one server start", async (ctx) => {
        const port = await freshServer(ctx);
        const files = [await writeWav(ctx, "one"), await writeWav(ctx, "two")];
        try {
            // Hold the first `listen` back, so the second video arrives while the server is starting.
            await inMain(ctx, `const net = process.getBuiltinModule("node:net");
                const original = net.Server.prototype.listen;
                globalThis.videoListen = { original, calls: 0 };
                net.Server.prototype.listen = function (first, ...rest) {
                    if (first !== ${port}) return original.call(this, first, ...rest);
                    globalThis.videoListen.calls++;
                    setTimeout(() => original.call(this, first, ...rest), 1500);
                    return this;
                };
                return true;`);
            await ctx.script(`for (const file of ${JSON.stringify(files)}) void app.pages.openFile(file); return true;`);
            const pages = await ctx.waitFor(async () => (await ctx.app.pages.all)
                .filter((page) => files.includes(page.filePath)), (items) => items.length === 2);
            // Both media elements have a `src` only once the delayed start has been answered.
            const streams = [];
            for (const page of pages) streams.push(STREAM.test(await mediaSrc(ctx, page.id)));
            const third = await openWav(ctx, "three");
            streams.push(STREAM.test(await mediaSrc(ctx, third.id)));
            const listens = await inMain(ctx, "return globalThis.videoListen.calls;");
            ctx.expect({ listens, streams }).toEqual({ listens: 1, streams: [true, true, true] });
        } finally {
            await inMain(ctx, `if (globalThis.videoListen) {
                process.getBuiltinModule("node:net").Server.prototype.listen = globalThis.videoListen.original;
            } return true;`);
        }
    }, { requires: ["launch"] }),

    test("Video server: a port in use fails and the next video tries again", async (ctx) => {
        const port = await freshServer(ctx);
        const blocker = createServer();
        await listen(blocker, port);
        try {
            const page = await openWav(ctx, "busy");
            ctx.expect(STREAM.test(await mediaSrc(ctx, page.id))).toBe(false);
            await close(blocker);
            await page.node.editor.submitUrl(page.filePath);
            ctx.expect(await status(await mediaSrc(ctx, page.id, (src) => STREAM.test(src)))).toBe(206);
        } finally {
            if (blocker.listening) await close(blocker);
        }
    }, { requires: ["launch"] }),

    test("Video server: a session outlives the old idle limit", async (ctx) => {
        await freshServer(ctx);
        let url;
        try {
            // A sweep timer, if the server creates one, runs every 50 ms.
            await inMain(ctx, `const original = globalThis.setInterval;
                globalThis.videoSetInterval = original;
                globalThis.setInterval = (callback, delay, ...rest) =>
                    original(callback, delay >= 5 * 60 * 1000 ? 50 : delay, ...rest);
                return true;`);
            const page = await openWav(ctx, "idle");
            url = await mediaSrc(ctx, page.id, (src) => STREAM.test(src));
        } finally {
            await inMain(ctx, "if (globalThis.videoSetInterval) globalThis.setInterval = globalThis.videoSetInterval; return true;");
        }
        await inMain(ctx, `const now = Date.now;
            try {
                Date.now = () => now() + 31 * 60 * 1000;
                await new Promise((resolve) => setTimeout(resolve, 500));
            } finally {
                Date.now = now;
            }
            return true;`);
        ctx.expect(await status(url)).toBe(206);
    }, { requires: ["launch"] }),

    test("Video server: a reload ends the sessions of the old document", async (ctx) => {
        await useFreePort(ctx);
        const page = await openWav(ctx, "reload");
        const url = await mediaSrc(ctx, page.id, (src) => STREAM.test(src));
        ctx.expect(await status(url)).toBe(206);
        const stateFile = await ctx.app.fs.resolveDataPath("openFiles0.json");
        await ctx.waitFor(() => ctx.app.fs.read(stateFile), (text) => text.includes(page.id), { retryErrors: true });

        await inMain(ctx, "openWindows.mainWindow.window.webContents.reload(); return true;");
        await ctx.waitFor(() => status(url), (code) => code === 404, { timeout: 10000 });
        const next = await mediaSrc(ctx, page.id, (src) => STREAM.test(src) && src !== url);
        ctx.expect(await status(next)).toBe(206);
    }, { requires: ["launch"] }),

    test("Video server: a moved video page gets a new session", async (ctx) => {
        await useFreePort(ctx);
        const page = await openWav(ctx, "move");
        const url = await mediaSrc(ctx, page.id, (src) => STREAM.test(src));
        await moveToNewWindow(ctx, page.id);
        const next = await ctx.waitFor(() => inMain(ctx, `for (const window of electron.BrowserWindow.getAllWindows()) {
                const src = await window.webContents.executeJavaScript(${JSON.stringify(mediaSrcScript(page.id))});
                if (src) return src;
            }
            return "";`), (src) => STREAM.test(src) && src !== url);
        ctx.expect(await status(next)).toBe(206);
        ctx.expect(await status(url)).toBe(404);
    }, { requires: ["launch"] }),

    test("Video server: dropping a request closes the source", async (ctx) => {
        await useFreePort(ctx);
        const held = [];
        const server = createServer(source(held, { answer: true }));
        const origin = `http://127.0.0.1:${await listen(server)}`;
        let request;
        try {
            const url = await submitSource(ctx, "drop", `${origin}/stream.wav`);
            await new Promise((resolve, reject) => {
                request = httpRequest(url, { headers: { Range: HELD_RANGE } },
                    (response) => response.once("data", resolve));
                request.on("error", reject);
                request.end();
            });
            request.destroy();
            await closedWithin(ctx, held[0]);
        } finally {
            request?.destroy();
            await close(server);
        }
    }),

    test("Video server: dropping a request closes a source that has not answered, after a redirect", async (ctx) => {
        await useFreePort(ctx);
        const held = [];
        const origins = await startRedirectOrigins(source(held, { answer: false }));
        const { a, b } = origins;
        let request;
        try {
            const from = `${a.origin}/redirect/audio.wav?to=${encodeURIComponent(`${b.origin}/audio.wav`)}`;
            const url = await submitSource(ctx, "redirect", `curl "${from}" -H "Authorization: Bearer test"`);
            request = httpRequest(url, { headers: { Range: HELD_RANGE } });
            request.on("error", () => {});
            request.end();
            await ctx.waitFor(() => held.length, (count) => count === 1);
            ctx.expect(held[0].headers.authorization === undefined).toBe(true);
            request.destroy();
            await closedWithin(ctx, held[0]);
        } finally {
            request?.destroy();
            await origins.close();
        }
    }),

    test("Video server: HEAD answers at once and closes the source", async (ctx) => {
        await useFreePort(ctx);
        const held = [];
        const server = createServer(source(held, { answer: true }));
        const origin = `http://127.0.0.1:${await listen(server)}`;
        try {
            const url = await submitSource(ctx, "head", `${origin}/stream.wav`);
            const response = await fetch(url, {
                method: "HEAD",
                headers: { Range: HELD_RANGE },
                signal: AbortSignal.timeout(5000),
            });
            ctx.expect(response.status).toBe(206);
            ctx.expect(response.headers.get("content-length")).toBe("100000000");
            await closedWithin(ctx, held[0]);
        } finally {
            await close(server);
        }
    }),
];
