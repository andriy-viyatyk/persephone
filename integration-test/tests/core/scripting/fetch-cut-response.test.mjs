import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";
import { test } from "../../../lib/context.mjs";

const ENCODINGS = ["gzip", "br", "deflate", "zstd"];
const text = randomBytes(512 * 1024).toString("hex");

/**
 * Loopback source. `/cut/<enc>` announces the whole body, sends half and drops the socket; `/open/<enc>` sends
 * half and stays open; `/full/<enc>` sends everything (`?pad` appends zero bytes); `/empty/<status>` sends no
 * body with `Content-Encoding: gzip`.
 */
async function startSource() {
    const compress = { gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync, zstd: zstdCompressSync };
    const bodies = Object.fromEntries(ENCODINGS.map((encoding) => [encoding, compress[encoding](Buffer.from(text))]));
    const openRequests = [];
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        const [, kind, name] = url.pathname.split("/");
        if (kind === "empty") {
            response.writeHead(Number(name), { "Content-Encoding": "gzip" });
            response.end();
            return;
        }
        const body = url.searchParams.has("pad") ? Buffer.concat([bodies[name], Buffer.alloc(64)]) : bodies[name];
        response.writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Encoding": name,
            "Content-Length": body.length,
        });
        if (kind === "full") {
            response.end(body);
            return;
        }
        const half = body.subarray(0, Math.floor(body.length / 2));
        if (kind === "cut") {
            response.write(half, () => response.socket?.destroy());
            return;
        }
        const record = { closed: false };
        openRequests.push(record);
        response.on("close", () => { record.closed = true; });
        response.write(half);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        origin: `http://127.0.0.1:${server.address().port}`,
        openRequests,
        close: () => new Promise((resolve) => {
            server.closeAllConnections();
            server.close(resolve);
        }),
    };
}

/** Script helper: the result of a read, or `hung` after 5 seconds. */
const OUTCOME = `const outcome = (read) => Promise.race([
    read.then((value) => ({ value }), (error) => ({ error: error.name + ": " + error.message })),
    new Promise((resolve) => setTimeout(() => resolve({ hung: true }), 5000)),
]);`;

export default [
    test("Fetch: a cut compressed response fails text()", async (ctx) => {
        const source = await startSource();
        try {
            const results = JSON.parse(await ctx.script(`${OUTCOME}
                return await Promise.all(${JSON.stringify(ENCODINGS)}.map(async (encoding) => {
                    const response = await app.fetch(${JSON.stringify(source.origin)} + "/cut/" + encoding);
                    const result = await outcome(response.text());
                    return encoding + " " + (result.hung ? "hung" : result.error ? "failed" : "read");
                }));`));
            ctx.expect(results).toEqual(ENCODINGS.map((encoding) => `${encoding} failed`));
        } finally {
            await source.close();
        }
    }),

    test("Fetch: an HTTP page with a cut gzip response reports a failed download", async (ctx) => {
        const source = await startSource();
        try {
            await ctx.script(`void app.pages.openUrl(${JSON.stringify(`${source.origin}/cut/gzip/page.txt`)}); return true;`);
            const failed = await ctx.waitFor(
                () => ctx.app.window.screen.evaluate(
                    `() => [...document.querySelectorAll('[data-name="page-pipe-status-root"]')].some((root) => root.dataset.status === "error")`),
                Boolean,
                { timeout: 8000 },
            );
            ctx.expect(failed).toBe(true);
        } finally {
            await source.close();
        }
    }),

    test("Fetch: reader cancel and abort close the connection", async (ctx) => {
        const source = await startSource();
        try {
            const aborted = await ctx.script(`${OUTCOME}
                const url = ${JSON.stringify(`${source.origin}/open/gzip`)};
                const cancelled = (await app.fetch(url)).body.getReader();
                await cancelled.read();
                await cancelled.cancel();
                const controller = new AbortController();
                const reader = (await app.fetch(url, { signal: controller.signal })).body.getReader();
                await reader.read();
                controller.abort();
                return (await outcome(reader.read())).error ?? "no error";`);
            ctx.expect(aborted.startsWith("AbortError")).toBe(true);
            await ctx.waitFor(() => source.openRequests.filter((record) => record.closed).length,
                (count) => count === 2, { timeout: 5000 });
        } finally {
            await source.close();
        }
    }),

    test("Fetch: complete and bodyless compressed responses still work", async (ctx) => {
        const source = await startSource();
        try {
            const results = JSON.parse(await ctx.script(`${OUTCOME}
                const origin = ${JSON.stringify(source.origin)};
                const read = async (path, options) => {
                    const response = await app.fetch(origin + path, options);
                    const result = await outcome(response.text());
                    return result.value === undefined ? (result.hung ? "hung" : result.error) : result.value.length;
                };
                const full = [];
                for (const encoding of ${JSON.stringify(ENCODINGS)}) {
                    full.push(await read("/full/" + encoding), await read("/full/" + encoding + "?pad"));
                }
                const empty = [
                    await read("/full/gzip", { method: "HEAD" }),
                    await read("/empty/204"),
                    await read("/empty/304"),
                ];
                return { full, empty };`));
            ctx.expect(results.full).toEqual(new Array(ENCODINGS.length * 2).fill(text.length));
            ctx.expect(results.empty).toEqual([0, 0, 0]);
        } finally {
            await source.close();
        }
    }),
];
