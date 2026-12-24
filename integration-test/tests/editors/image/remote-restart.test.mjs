import { createServer } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";
import { chooseMenuItem, linkRow, openLinksPage, rightClick } from "../links/helpers.mjs";

// US-2575: an image page of a web address shows the cached copy when the address no longer loads after a restart.
// The suite's HTTP fixtures cannot be switched off, so each test serves the image from its own server.
const PNG = readFileSync(new URL("../../../fixtures/http/image.png", import.meta.url));
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>\n');
const SVG_NO_SIZE = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><rect width="40" height="30" fill="red"/></svg>\n');

async function serve(name, body) {
    const server = createServer((request, response) => {
        response.writeHead(200, {
            "Content-Type": name.endsWith(".svg") ? "image/svg+xml" : "image/png",
            "Cache-Control": "no-store",
        });
        response.end(body);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const host = `127.0.0.1:${server.address().port}`;
    return {
        host,
        url: `http://${host}/${name}`,
        close: () => {
            if (!server.listening) return;
            server.closeAllConnections();
            server.close();
        },
    };
}

const picture = (pageId) => `document.querySelector('[data-page-id="${pageId}"] [data-type="image-view"] img')`;
const shown = (ctx, pageId) => ctx.app.window.screen.evaluate(`() => {
    const image = ${picture(pageId)};
    return { width: image?.complete ? image.naturalWidth : 0, source: image?.getAttribute("src") ?? "" };
}`);
const editorOf = (pageId) => `app.pages.findPage(${JSON.stringify(pageId)}).page.mainEditor`;
const alerts = async (ctx) => (await ctx.app.ui.alerts.list()).map((alert) => alert.message);

/** A toast left on screen stays for the next test. */
async function dismissAlerts(ctx) {
    const close = `document.querySelectorAll('[role="alert"] [data-part="close"] button')`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => { const buttons = ${close}; buttons.forEach((b) => b.click()); return buttons.length; }`),
        (count) => count === 0);
}

/** Open the server's image from a link collection, as a user does, and wait for its copy in the cache. */
function scenario(title, folder, name, body, run) {
    return test(`Remote image restart: ${title}`, async (ctx) => {
        const server = await serve(name, body);
        const owned = [];
        try {
            const content = JSON.stringify({
                links: [{ id: "picture", title: "Picture", href: "https://example.com/picture", category: "", tags: [], imgSrc: server.url }],
                state: {},
            }, null, 2) + "\n";
            const links = await openLinksPage(ctx, `us-2575/${folder}`, "collection.link.json", content);
            owned.push(links.id);
            await rightClick(ctx, linkRow("Picture"));
            await chooseMenuItem(ctx, "link-open-image-in-new-tab");
            const isImage = (item) => item.title === name && item.editor === "image-view";
            const id = (await ctx.waitFor((active) => active.app.pages.all, (items) => items.some(isImage),
                { message: "No image page opened" })).find(isImage).id;
            owned.push(id);
            const cachePath = await ctx.script(`return app.fs.resolveCachePath(${editorOf(id)}.id + ".img");`);
            await ctx.waitFor((active) => active.app.fs.exists(cachePath), Boolean, { message: "No copy in the cache" });
            await run(ctx, { id, server, cachePath });
        } finally {
            server.close();
            await closeOwnedPages(ctx, owned);
            await dismissAlerts(ctx);
        }
    }, { requires: ["launch"] });
}

async function showRestored(ctx, id) {
    await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => item.id === id && item.editor === "image-view"),
        { message: "The page did not come back as an image page" });
    await ctx.app.pages.showPage(id);
}

async function showsCopy(ctx, { id, server }, width) {
    server.close();
    await ctx.restartApp();
    await showRestored(ctx, id);
    const view = await ctx.waitFor((active) => shown(active, id), (found) => found.width === width,
        { timeout: 5000, message: "The cached copy is not shown" });
    ctx.expect(view.source.startsWith("blob:")).toBe(true);
    ctx.expect(await ctx.script(`return ${editorOf(id)}.getRestoreData().state.url;`)).toBe(server.url);
}

export default [
    scenario("shows the cached copy when the server is gone", "png", "pic.png", PNG,
        (ctx, state) => showsCopy(ctx, state, 2)),

    scenario("shows the cached SVG copy when the server is gone", "svg", "pic.svg", SVG,
        (ctx, state) => showsCopy(ctx, state, 40)),

    scenario("says when there is no copy", "no-copy", "pic.png", PNG, async (ctx, { id, server, cachePath }) => {
        server.close();
        await ctx.restartApp(() => rmSync(cachePath, { force: true }));
        await showRestored(ctx, id);
        const expected = `Failed to load image: ${server.host}`;
        await ctx.waitFor((active) => alerts(active), (messages) => messages.includes(expected),
            { timeout: 5000, message: `the alert "${expected}"` });
    }),

    scenario("an SVG without a size keeps its web address", "no-size", "pic.svg", SVG_NO_SIZE, async (ctx, { id, server }) => {
        await ctx.restartApp();
        await showRestored(ctx, id);
        // Such an SVG has no size of its own, so only the address and the absence of an alert are checked.
        const view = await ctx.waitFor((active) => shown(active, id), (found) => found.source !== "",
            { message: "No image on the page" });
        const until = Date.now() + 1500;
        do {
            ctx.expect(await alerts(ctx)).toEqual([]);
        } while (Date.now() < until);
        ctx.expect(view.source).toBe(server.url);
        ctx.expect((await shown(ctx, id)).source).toBe(server.url);
    }),
];
