// The Tor SOCKS port setting: written to the SocksPort line of torrc before a start, and a running Tor keeps its
// port. Tor and both SOCKS proxies are loopback fakes.
import { chmod, readFile, stat } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { installFakeTor, startFakeSocks } from "./fake-tor.mjs";

// The fake Tor runs torrc as a shell script, and the lines after the loop are never executed. Lines are CRLF, so
// each shell line ends with a comment that takes the CR.
const torrcText = (port) => [
    'echo "Bootstrapped 100%" #',
    "while :; do /usr/bin/sleep 1; done #",
    "# SocksPort 1 stays a comment #",
    "SocksPort 1111 #",
    `SocksPort 127.0.0.1:${port} IsolateDestAddr # my flags`,
].join("\r\n");

const answer = (request, response) => {
    response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
    response.end("ok");
};

async function waitForTorIdle(ctx, timeout = 15000) {
    await ctx.waitFor("main.tor.status",
        (status) => !status.running && !status.pending && status.activePartitions.length === 0, { timeout });
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 2000));

/** One fake SOCKS proxy that stands for a program on the Tor port which is not our Tor. */
async function withForeignProxy(ctx, body) {
    const foreign = await startFakeSocks(answer);
    const pages = [];
    let restore = async () => {};
    const useTorrc = async (text) => {
        await restore();
        const tor = await installFakeTor(ctx, foreign.port, text);
        restore = () => tor.restore();
    };
    const closePages = async () => {
        await closeOwnedPages(ctx, pages);
        pages.length = 0;
        await waitForTorIdle(ctx, 75000);
    };
    try {
        await waitForTorIdle(ctx);
        await body({ foreign, pages, useTorrc, closePages });
    } finally {
        try {
            await closePages();
        } finally {
            try { await restore(); } finally { await foreign.close(); }
        }
    }
}

const openedPage = (ctx, pages) => ctx.app.pages[pages[pages.length - 1]];

/** Two fake SOCKS proxies, A's port in torrc. The daemon is gone before the settings are restored. */
async function withTwoProxies(ctx, body) {
    const a = await startFakeSocks(answer);
    const b = await startFakeSocks(answer);
    const pages = [];
    let tor;
    try {
        await waitForTorIdle(ctx);
        tor = await installFakeTor(ctx, b.port, torrcText(a.port));
        await body({ a, b, pages, torrc: tor.torrc });
    } finally {
        try {
            await closeOwnedPages(ctx, pages);
            // A fetch that started Tor holds it for a grace period.
            await waitForTorIdle(ctx, 75000);
        } finally {
            try { await tor?.restore(); } finally { await Promise.all([a.close(), b.close()]); }
        }
    }
}

async function openTorPage(ctx, url, pages) {
    const known = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.pages.showBrowserPage({ tor: true, url });
    const all = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id) && item.editor === "browser-view"), { timeout: 15000 });
    pages.push(all.find((item) => !known.has(item.id) && item.editor === "browser-view").id);
}

const waitForHit = (ctx, proxy, path) => ctx.waitFor(() => proxy.hits.includes(path), Boolean, { timeout: 30000 });

export default [
    test("a Tor page sends nothing to a foreign program on the port", async (ctx) => {
        await withForeignProxy(ctx, async ({ foreign, pages, useTorrc, closePages }) => {
            const seen = {};
            for (const [name, torrc] of [
                ["starting", "while :; do /usr/bin/sleep 1; done\n"],
                ["failed", "exit 1\n"],
            ]) {
                await useTorrc(torrc);
                await openTorPage(ctx, undefined, pages);
                await pause();
                await openedPage(ctx, pages).editor.navigate(`http://tor-port.test/${name}`);
                await pause();
                seen[name] = foreign.hits.filter((hit) => hit === `/${name}`).length;
                await closePages();
            }
            ctx.expect(seen).toEqual({ starting: 0, failed: 0 });
            ctx.expect(foreign.targets).toEqual([]);
        });
    }, { requires: ["launch"] }),

    test("a Tor page sends nothing to the port after Tor ended", async (ctx) => {
        await withForeignProxy(ctx, async ({ foreign, pages, useTorrc }) => {
            await useTorrc('echo "Bootstrapped 100%"\n/usr/bin/sleep 8\nexit 1\n');
            await openTorPage(ctx, "http://tor-port.test/first", pages);
            await waitForHit(ctx, foreign, "/first");
            await ctx.waitFor("main.tor.status", (status) => !status.running && !status.pending, { timeout: 30000 });
            await openedPage(ctx, pages).editor.navigate("http://tor-port.test/after-exit");
            await pause();
            ctx.expect(foreign.hits.filter((hit) => hit === "/after-exit")).toEqual([]);
        });
    }, { requires: ["launch"] }),

    test("Tor follows the port setting before a start and keeps the running port", async (ctx) => {
        await withTwoProxies(ctx, async ({ a, b, pages, torrc }) => {
            await openTorPage(ctx, "http://tor-port.test/first", pages);
            await waitForHit(ctx, b, "/first");
            ctx.expect(await readFile(torrc, "utf8")).toBe(torrcText(b.port));

            await ctx.app.settings.set("tor.socks-port", a.port);
            await openTorPage(ctx, "http://tor-port.test/second", pages);
            await ctx.waitFor(() => a.hits.includes("/second") || b.hits.includes("/second"), Boolean,
                { timeout: 30000 });
            ctx.expect(a.hits.join(" ")).toBe("");
            ctx.expect(b.hits).toContain("/second");
            ctx.expect((await ctx.call("main.tor.status")).socksPort).toBe(b.port);
            ctx.expect(await readFile(torrc, "utf8")).toBe(torrcText(b.port));

            await closeOwnedPages(ctx, pages);
            pages.length = 0;
            await waitForTorIdle(ctx);
            await openTorPage(ctx, "http://tor-port.test/third", pages);
            await waitForHit(ctx, a, "/third");
            ctx.expect(await readFile(torrc, "utf8")).toBe(torrcText(a.port));
        });
    }, { requires: ["launch"] }),

    // Windows only: POSIX allows renaming a new file over a read-only one.
    test("a torrc that cannot be updated fails the Tor start", async (ctx) => {
        await withTwoProxies(ctx, async ({ a, b, pages, torrc }) => {
            const { mode } = await stat(torrc);
            try {
                await chmod(torrc, 0o444);
                const page = await ctx.app.pages.addEmptyPage();
                pages.push(page.id);
                const run = await ctx.app.script.execute(
                    'await (await app.fetch("http://tor-port.test/blocked", { tor: true })).text()');
                ctx.expect(run.isError).toBe(true);
                ctx.expect(run.text).toContain("Could not update SocksPort");
                ctx.expect([...a.hits, ...b.hits].join(" ")).toBe("");
                ctx.expect((await ctx.call("main.tor.status")).running).toBe(false);
            } finally {
                await chmod(torrc, mode);
            }
        });
    }, { requires: ["windows"] }),
];
