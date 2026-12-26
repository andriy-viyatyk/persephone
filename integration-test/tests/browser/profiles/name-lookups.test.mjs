// A proxied page cannot make the app resolve a name with the computer's own resolver. The proxy is a loopback fake that
// answers `route-test.invalid` itself; every hinted name is under `.localhost`, so nothing leaves the machine.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { openBrowserPage } from "../helpers.mjs";

const URL_OF_PAGE = "http://route-test.invalid/page";

async function startProxy(id) {
    const requests = [];
    const server = createServer((request, response) => {
        requests.push(request.url);
        if (request.url !== URL_OF_PAGE) {
            response.writeHead(502);
            response.end();
            return;
        }
        response.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            link: `<http://header-${id}.localhost>; rel=dns-prefetch`,
        });
        // The page turns prefetch on itself, and one link covers the window, so any pointer move is over it.
        response.end(`<!doctype html><head><meta http-equiv="x-dns-prefetch-control" content="on">
            <link rel="dns-prefetch" href="//tag-${id}.localhost"><title>name lookups</title></head>
            <body><a href="http://hover-${id}.localhost/x" style="position:fixed;inset:0">link</a>`);
    });
    server.on("connect", (_request, socket) => socket.destroy());
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return {
        port: server.address().port,
        requests,
        close: () => new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        }),
    };
}

/** Host names the network service was asked to resolve. Cache-only checks of the quality estimator are left out. */
async function askedHosts(file) {
    const log = JSON.parse(await readFile(file, "utf8"));
    const request = log.constants.logEventTypes.HOST_RESOLVER_MANAGER_REQUEST;
    const estimator = log.constants.logSourceType.NETWORK_QUALITY_ESTIMATOR;
    return log.events
        .filter((event) => event.type === request && event.source.type !== estimator && event.params?.host)
        .map((event) => JSON.stringify(event.params.host));
}

export default [
    test("name lookups: a proxied page resolves no hinted name", async (ctx) => {
        const id = Date.now().toString(36);
        const name = `Name lookups ${id}`;
        const partition = JSON.stringify(`persist:browser-${name}`);
        const logFile = ctx.fixture(`name-lookups-${id}.netlog.json`);
        const proxy = await startProxy(id);
        const scripts = await ctx.app.settings.get("main.scripting.enabled");
        const profiles = await ctx.app.settings.get("browser-profiles");
        const known = new Set((await ctx.app.pages.all).map((page) => page.id));
        const stopLog = `const log = electron.session.fromPartition(${partition}).netLog;
            if (log.currentlyLogging) await log.stopLogging();
            return true;`;
        try {
            await ctx.app.settings.set("browser-profiles", [
                ...profiles,
                { name, color: "Dodger Blue", network: { kind: "proxy", protocol: "http", host: "127.0.0.1", port: proxy.port } },
            ]);
            await inMain(ctx, `await electron.session.fromPartition(${partition}).netLog.startLogging(${JSON.stringify(logFile)});
                return true;`);
            await openBrowserPage(ctx, URL_OF_PAGE, { profile: name });
            await inMain(ctx, `const guest = electron.webContents.getAllWebContents()
                    .find((contents) => contents.getType() === "webview" && contents.getURL() === ${JSON.stringify(URL_OF_PAGE)});
                const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
                await wait(1000);
                for (const [x, y] of [[40, 30], [90, 70], [60, 50], [120, 90]]) {
                    guest.sendInputEvent({ type: "mouseMove", x, y });
                    await wait(300);
                }
                await wait(1000);
                await electron.session.fromPartition(${partition}).resolveHost("control-${id}.localhost");
                return true;`);
            await inMain(ctx, stopLog);

            const hosts = await askedHosts(logFile);
            const asked = (hint) => hosts.some((host) => host.includes(`${hint}-${id}.localhost`));
            ctx.expect(proxy.requests.includes(URL_OF_PAGE)).toBe(true);
            ctx.expect(asked("control")).toBe(true);
            ctx.expect({ tag: asked("tag"), header: asked("header"), hover: asked("hover") })
                .toEqual({ tag: false, header: false, hover: false });
        } finally {
            await inMain(ctx, stopLog);
            await closeOwnedPages(ctx, (await ctx.app.pages.all).map((page) => page.id).filter((pageId) => !known.has(pageId)));
            await ctx.app.settings.set("browser-profiles", profiles);
            await ctx.app.settings.set("main.scripting.enabled", scripts);
            await proxy.close();
        }
    }),
];
