// What is taken out of a proxied page keeps its route (US-2586). Every server is a loopback fake: a direct load is a hit
// on the direct target at 127.0.0.1, a routed load is an entry of the proxy for route-test.invalid.
import { test } from "../../../lib/context.mjs";
import {
    duplicateTab, moveToNewWindow, savedState, setContent, waitForSavedModified,
} from "../../core/documents/helpers.mjs";
import { openBrowserPage } from "../helpers.mjs";
import { inApp, mainScript, settle, VISIBLE, withProfile, withServers } from "./helpers.mjs";

const PROXIED = "http://route-test.invalid";
const NOT_SHOWN = "Not shown: this content came from a Tor or proxied page";

const pageIds = async (ctx) => (await ctx.app.pages.all).map((page) => page.id);
const slot = (pageId) => `[data-name="page-slot"][data-page-id="${pageId}"]`;
const image = (url) => `<!doctype html><title>US-2586</title><img src="${url}" alt="x">\n`;

/** Click a row of a browser page's menu, reopening the menu until the tab knows its address. */
async function choosePageMenu(ctx, pageId, row) {
    await ctx.app.pages.showPage(pageId);
    await ctx.waitFor(() => inApp(ctx, `(() => {
        const row = document.querySelector('[data-name="page-menu"] [data-name="${row}"]');
        const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
        (enabled ? row : document.querySelector('${slot(pageId)} [data-name="toolbar-more"]'))?.click();
        return enabled; })()`), Boolean);
}

async function newPageId(ctx, known) {
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id)), { timeout: 15000 });
    return pages.find((item) => !known.has(item.id)).id;
}

/** A browser page of a proxied profile and the "View Source" text page taken out of it. */
async function withSource(ctx, body) {
    await withServers(ctx, async (servers) => {
        await withProfile(ctx, servers.proxy.port, async (profile) => {
            const browser = await openBrowserPage(ctx, `${PROXIED}/page`, { profile: profile.name });
            await ctx.waitFor(() => servers.proxy.requests.includes(`${PROXIED}/page`), Boolean, { timeout: 15000 });
            const known = new Set(await pageIds(ctx));
            await choosePageMenu(ctx, browser.id, "view-source");
            const source = await newPageId(ctx, known);
            await body({ ...servers, profile, browser, source });
        });
    });
}

async function switchTo(ctx, pageId, editor) {
    await ctx.app.pages.showPage(pageId);
    await ctx.app.pages[pageId].editorSwitches.switchTo(editor);
    await ctx.waitFor((active) => active.app.pages[pageId].editor.id, (id) => id === editor);
}

const slotText = (ctx, pageId) => inApp(ctx, `document.querySelector('${slot(pageId)}')?.innerText ?? ""`);
const hitsOf = (target, path) => target.hits.filter((hit) => hit === path).join(" ");

const summaryOf = async (ctx, pageId) => (await ctx.app.pages.all).find((page) => page.id === pageId);

const collection = (links, state = {}) => `${JSON.stringify({ links, state }, null, 2)}\n`;
const link = (title, href, extra = {}) => ({ id: title, title, href, category: "", tags: [], ...extra });

/** Make the page a link list with these links. */
async function asLinkList(ctx, pageId, links, state) {
    await ctx.app.pages.showPage(pageId);
    await ctx.set(`pages[${JSON.stringify(pageId)}].language`, "json");
    await setContent(ctx, pageId, collection(links, state));
    await switchTo(ctx, pageId, "link-view");
}

const visibleIn = (ctx, pageId, selector) => inApp(ctx, `(() => { ${VISIBLE}
    return visible(${JSON.stringify(`${slot(pageId)} ${selector}`)}).length; })()`);

export default [
    test("routed content: the HTML preview of a page source loads nothing", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, source }) => {
            await setContent(ctx, source, image(`${targetUrl}/preview.png`));
            target.hits.length = 0;
            await switchTo(ctx, source, "html-view");
            await settle(ctx);
            ctx.expect(hitsOf(target, "/preview.png")).toBe("");
            ctx.expect(await slotText(ctx, source)).toContain(NOT_SHOWN);
        });
    }),

    test("routed content: Markdown draws no remote image", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, source }) => {
            await ctx.set(`pages[${JSON.stringify(source)}].language`, "markdown");
            await setContent(ctx, source, `# US-2586\n\n![x](${targetUrl}/md.png)\n`);
            target.hits.length = 0;
            await switchTo(ctx, source, "md-view");
            await ctx.waitFor(() => slotText(ctx, source), (text) => text.includes("US-2586"));
            await settle(ctx);
            ctx.expect(hitsOf(target, "/md.png")).toBe("");
        });
    }),

    test("routed content: a link list draws no remote thumbnail", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, browser, source }) => {
            const known = new Set(await pageIds(ctx));
            // A resource of the page, so "Show Resources" has a link to list.
            await browser.editor.evaluate(`() => { const script = document.createElement("script");
                script.src = "${PROXIED}/resource.js"; document.body.append(script); }`);
            await choosePageMenu(ctx, browser.id, "show-resources");
            const links = await newPageId(ctx, known);
            await ctx.app.pages.showPage(links);
            // A new name every run: a view mode chosen for a category name is remembered.
            const folder = `Work ${Date.now().toString(36)}`;
            // No clearing below: the app keeps a loaded image, so the first load is the only one the server sees.
            target.hits.length = 0;
            await setContent(ctx, links, collection([
                link("work", `${PROXIED}/b`, { imgSrc: `${targetUrl}/category.png`, category: folder }),
            ]));

            // The category page over a link list.
            const category = Buffer.from(JSON.stringify({ type: "link", url: "", category: folder })).toString("base64");
            await ctx.call("pages.navigatePageTo", [links, `tree-category://v1.${category}`]);
            await ctx.waitFor((active) => active.app.pages[links].editor.id, (id) => id === "category-view");
            await ctx.call("window.screen.click", [`${slot(links)} [data-name="folder-view-mode"]`], { dialog: true });
            await ctx.call("menus[0].click", ["tiles-landscape"], { dialog: true });
            await ctx.waitFor(() => visibleIn(ctx, links, '[data-name="link-tile"]'), (count) => count > 0);
            await settle(ctx);
            const categoryHits = hitsOf(target, "/category.png");

            // The tiles of the link editor.
            target.hits.length = 0;
            await asLinkList(ctx, source, [link("thumb", `${PROXIED}/a`, { imgSrc: `${targetUrl}/thumb.png` })],
                { categoryViewMode: { "": "tiles-landscape" } });
            await ctx.waitFor(() => visibleIn(ctx, source, '[data-name="link-tile"]'), (count) => count > 0);
            await settle(ctx);
            ctx.expect([categoryHits, hitsOf(target, "/thumb.png")].join(" ").trim()).toBe("");
        });
    }),

    test("routed content: an image link opens in the profile's browser page", async (ctx) => {
        await withSource(ctx, async ({ proxy, source }) => {
            await asLinkList(ctx, source, [link("pic", `${PROXIED}/pic.png`)]);
            await ctx.waitFor(() => inApp(ctx, `(() => { ${VISIBLE}
                const row = visible('${slot(source)} [data-name="link-row"]')[0];
                row?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
                return Boolean(row); })()`), Boolean);
            await settle(ctx);
            const images = (await ctx.app.pages.all).filter((page) => page.editor === "image-view");
            ctx.expect(images.map((page) => page.editor).join(" ")).toBe("");
            await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/pic.png`), Boolean, { timeout: 15000 });
            const shown = [];
            for (const page of await ctx.app.pages.all) {
                if (page.editor !== "browser-view") continue;
                const tabs = await ctx.app.pages[page.id].editor.tabs;
                if (tabs.some((tab) => tab.url === `${PROXIED}/pic.png`)) shown.push(page.profileName);
            }
            ctx.expect(shown.length > 0 && shown.every((name) => name.startsWith("US-2480 Route"))).toBe(true);
        });
    }),

    test("routed content: bookmarks of a proxied page open on its route", async (ctx) => {
        await withServers(ctx, async ({ proxy }) => {
            await withProfile(ctx, proxy.port, async (profile) => {
                const file = ctx.fixture("us-2586-bookmarks.link.json");
                const picture = `${PROXIED}/bookmark.png`;
                await ctx.app.fs.write(file, collection([link("pic", picture, { imgSrc: `${PROXIED}/preview-of-it.png` })]));
                await ctx.app.settings.set("browser-profiles", (await ctx.app.settings.get("browser-profiles"))
                    .map((item) => item.name === profile.name ? { ...item, bookmarksFile: file } : item));
                const browser = await openBrowserPage(ctx, `${PROXIED}/page`, { profile: profile.name });
                await ctx.waitFor(() => proxy.requests.includes(`${PROXIED}/page`), Boolean, { timeout: 15000 });
                await ctx.app.pages.showPage(browser.id);
                await ctx.app.window.screen.click(`${slot(browser.id)} [data-name="toolbar-bookmarks"]`);
                const onRow = (type) => ctx.waitFor(() => inApp(ctx, `(() => { ${VISIBLE}
                    const row = visible('${slot(browser.id)} [data-name="link-row"]')[0];
                    row?.dispatchEvent(new MouseEvent("${type}", { bubbles: true, cancelable: true }));
                    return Boolean(row); })()`), Boolean);
                const browserPagesShowing = async () => {
                    const shown = [];
                    for (const page of await ctx.app.pages.all) {
                        if (page.editor !== "browser-view") continue;
                        const tabs = await ctx.app.pages[page.id].editor.tabs;
                        if (tabs.some((tab) => tab.url === picture)) shown.push(page.id);
                    }
                    return shown;
                };

                // "Open image in new tab" of the bookmark's picture: no image page, which would load it directly.
                await onRow("contextmenu");
                await ctx.call("menus[0].click", ["link-open-image-in-new-tab"], { dialog: true });
                await settle(ctx);
                const images = (await ctx.app.pages.all).filter((page) => page.editor === "image-view");
                ctx.expect(images.map((page) => page.editor).join(" ")).toBe("");

                // A normal click opens the bookmark in the same browser page, although its address is an image.
                const before = (await pageIds(ctx)).length;
                await onRow("dblclick");
                await ctx.waitFor(browserPagesShowing, (shown) => shown.includes(browser.id), { timeout: 15000 });
                ctx.expect((await pageIds(ctx)).length).toBe(before);
            });
        });
    }),

    test("routed content: a restart keeps the route", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, source }) => {
            await setContent(ctx, source, image(`${targetUrl}/restart.png`));
            await waitForSavedModified(ctx, [source]);
            await ctx.restartApp();
            await ctx.waitFor(async (active) => (await active.app.pages.all).some((page) => page.id === source), Boolean);
            target.hits.length = 0;
            await switchTo(ctx, source, "html-view");
            await settle(ctx);
            ctx.expect(hitsOf(target, "/restart.png")).toBe("");
            ctx.expect((await summaryOf(ctx, source)).routed).toBe(true);
        });
    }, { requires: ["launch"] }),

    test("routed content: a source opened through a session is not fetched without one after a restart", async (ctx) => {
        await withServers(ctx, async ({ target, targetUrl }) => {
            // The text page last: its error is read below.
            const sources = [{ name: "session.png", editor: "image-view" }, { name: "session.txt", editor: "monaco" }];
            const opened = [];
            for (const source of sources) {
                const known = new Set(await pageIds(ctx));
                // The handle of a session that has ended: what a claimed download or a board's source leaves behind.
                const script = await ctx.app.pages.addEditorPage("monaco", "javascript", "US-2586 session", `
                    const data = io.createLinkData(${JSON.stringify(`${targetUrl}/${source.name}`)},
                        { sessionHandle: "us-2586-ended", target: ${JSON.stringify(source.editor)} });
                    await app.events.openRawLink.sendAsync(data);`);
                await ctx.call(`pages[${JSON.stringify(script.id)}].runScript`, []);
                const id = await newPageId(ctx, new Set([...known, script.id]));
                opened.push(id);
                await settle(ctx);
                const stored = await ctx.waitFor(() => savedState(ctx),
                    (state) => state?.pages.some((page) => page.id === id));
                ctx.expect(JSON.stringify(stored.pages.find((page) => page.id === id))).toContain('"viaSession":true');
            }
            await ctx.restartApp();
            for (const id of opened) {
                await ctx.waitFor(async (active) => (await active.app.pages.all).some((page) => page.id === id), Boolean);
                await ctx.app.pages.showPage(id);
                await settle(ctx);
            }
            // A page did ask for its source again, and was refused.
            await ctx.waitFor(() => inApp(ctx, "document.body.innerText"),
                (text) => text.includes("browser session that has ended"));
            ctx.expect(target.hits.filter((hit) => hit.startsWith("/session.")).join(" ")).toBe("");
        });
    }, { requires: ["launch"] }),

    test("routed content: ordinary files still draw their remote images", async (ctx) => {
        await withServers(ctx, async ({ target, targetUrl }) => {
            const files = [
                { name: "us-2586-plain.link.json", path: "/plain-thumb.png",
                    text: collection([link("US-2586", `${targetUrl}/x`, { imgSrc: `${targetUrl}/plain-thumb.png` })]) },
                { name: "us-2586-plain.html", path: "/plain-html.png",
                    text: `<img src="${targetUrl}/plain-html.png">` },
                { name: "us-2586-plain.md", path: "/plain-md.png", text: `![x](${targetUrl}/plain-md.png)\n` },
            ];
            for (const { name, path, text } of files) {
                const file = ctx.fixture(name);
                await ctx.app.fs.write(file, text);
                await ctx.app.pages.openFile(file);
                const id = await pageIds(ctx).then((ids) => ids.at(-1));
                if (name.endsWith(".html")) await ctx.call(`pages[${JSON.stringify(id)}].editorSwitches.switchTo`, ["html-view"]);
                if (name.endsWith(".md")) await ctx.call(`pages[${JSON.stringify(id)}].editorSwitches.switchTo`, ["md-view"]);
                await ctx.waitFor(() => target.hits.includes(path), Boolean, { timeout: 10000 });
            }
        });
    }),

    test("routed content: output of a script whose page closed stays routed", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, source }) => {
            await ctx.set(`pages[${JSON.stringify(source)}].language`, "javascript");
            await setContent(ctx, source,
                `await app.pages.closePage(page.id);\nreturn ${JSON.stringify(image(`${targetUrl}/script.png`))};\n`);
            const known = new Set(await pageIds(ctx));
            await ctx.call(`pages[${JSON.stringify(source)}].runScript`, []);
            const output = await newPageId(ctx, known);
            target.hits.length = 0;
            await ctx.set(`pages[${JSON.stringify(output)}].language`, "html");
            await switchTo(ctx, output, "html-view");
            await settle(ctx);
            ctx.expect(hitsOf(target, "/script.png")).toBe("");
            ctx.expect((await summaryOf(ctx, output)).routed).toBe(true);
        });
    }),

    test("routed content: a page taken out of a proxied page stays routed when duplicated or moved", async (ctx) => {
        await withSource(ctx, async ({ target, targetUrl, source }) => {
            await setContent(ctx, source, image(`${targetUrl}/copied.png`));
            const problems = [];
            const copy = await duplicateTab(ctx, source);
            target.hits.length = 0;
            await switchTo(ctx, copy, "html-view");
            await settle(ctx);
            if (hitsOf(target, "/copied.png")) problems.push("the duplicate loaded the image directly");

            const moved = await duplicateTab(ctx, source);
            const index = await moveToNewWindow(ctx, moved);
            const inWindow = (name) => `windows[${index}].pages[${JSON.stringify(moved)}].${name}`;
            try {
                await ctx.waitFor(() => ctx.callText(inWindow("content")), (text) => text.includes("copied.png"));
                target.hits.length = 0;
                await ctx.call(inWindow("editorSwitches.switchTo"), ["html-view"]);
                await ctx.waitFor(() => ctx.callText(inWindow("editor.id")), (id) => id.includes("html-view"));
                await settle(ctx);
                if (hitsOf(target, "/copied.png")) problems.push("the moved page loaded the image directly");
                ctx.expect(problems.join("; ")).toBe("");
            } finally {
                // A closed page leaves nothing behind when its window closes.
                try {
                    await ctx.call(`windows[${index}].pages.closePage`, [moved], { dialog: true });
                    await ctx.call(`windows[${index}].dialogs[0].click`, ["Don't Save"], { dialog: true }).catch(() => {});
                    await ctx.call(`windows[${index}].window.close`, []);
                    await ctx.waitFor(`windows[${index}].status`, (status) => status !== "open");
                } catch { /* cleanup must not hide the test's own error */ }
            }
        });
    }),
];
