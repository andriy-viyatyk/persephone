// A page opened from disk may open other local files, as in Chrome and Edge; a web page may not.
import { pathToFileURL } from "node:url";
import { test } from "../../../lib/context.mjs";
import { mainScript } from "../../helpers/main-script.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";

const html = (title, body = "") => `<!doctype html><title>${title}</title><link rel="icon" href="data:,"><h1>${title}</h1>${body}`;

/** Two local pages in different folders; the first links to the second in every way a page can. */
async function writeLocalPages(ctx) {
    const second = ctx.fixture("local-links/other/second.html");
    await ctx.app.fs.write(second, html("Second"));
    const first = ctx.fixture("local-links/first.html");
    await ctx.app.fs.write(first, html("First", `
        <a id="same" href="other/second.html">same tab</a>
        <a id="blank" href="other/second.html" target="_blank">new tab</a>
        <a id="share" href="file://persephone-missing.invalid/share/x.html">network share</a>
        <iframe id="frame" src="other/second.html"></iframe>`));
    return { firstUrl: pathToFileURL(first).href, secondUrl: pathToFileURL(second).href };
}

const tabUrls = async (page) => (await page.editor.tabs).map((tab) => tab.url);
const DIALOG = { dialog: true };

/** Right-click a link of the page at `url`, as a user does, and choose "Open Link in New Tab". */
async function openFromMenu(ctx, page, url, selector) {
    const point = await page.editor.evaluate(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    })()`);
    await mainScript(ctx, `const guest = electron.webContents.getAllWebContents()
            .find((contents) => contents.getURL() === ${JSON.stringify(url)});
        const press = { ...${JSON.stringify(point)}, button: "right", clickCount: 1 };
        guest.sendInputEvent({ type: "mouseDown", ...press });
        guest.sendInputEvent({ type: "mouseUp", ...press });
        return true;`);
    await ctx.waitFor("menus.count", (count) => count === 1, DIALOG);
    await ctx.call("menus[0].click", ["open-link-in-new-tab"], DIALOG);
    await ctx.waitFor("menus.count", (count) => count === 0, DIALOG);
}

export default [
    test("local links: a local page opens a local file in the same tab, a new tab and a frame", async (ctx) => {
        const { firstUrl, secondUrl } = await writeLocalPages(ctx);
        let page;
        try {
            page = await openBrowserPage(ctx, firstUrl);
            await ctx.waitFor(() => page.editor.snapshot(), (text) => /heading "Second"/.test(String(text)));

            await page.editor.click("#blank");
            await ctx.waitFor(() => tabUrls(page), (urls) => urls.length === 2 && urls.includes(secondUrl));

            await closeBrowserPage(ctx, page);
            page = await openBrowserPage(ctx, firstUrl);
            await page.editor.click("#same");
            await ctx.waitFor(() => page.editor.url, (url) => url === secondUrl);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("local links: a local page cannot open a network share", async (ctx) => {
        const { firstUrl, secondUrl } = await writeLocalPages(ctx);
        let page;
        try {
            page = await openBrowserPage(ctx, firstUrl);
            await page.editor.click("#share");
            // The allowed link comes second: once its tab is there, the first click has been decided.
            await page.editor.click("#blank");
            await ctx.waitFor(() => tabUrls(page), (urls) => urls.length === 2);
            ctx.expect((await tabUrls(page)).sort()).toEqual([firstUrl, secondUrl].sort());
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("local links: a web page still cannot open a local file", async (ctx) => {
        const { secondUrl } = await writeLocalPages(ctx);
        const start = fixturePage(ctx, "navigation", "start.html");
        const target = fixturePage(ctx, "navigation", "target.html");
        let page;
        try {
            page = await openBrowserPage(ctx, start);
            await page.editor.evaluate(`(() => {
                document.body.insertAdjacentHTML("beforeend",
                    '<a id="same" href="${secondUrl}">same</a> <a id="blank" target="_blank" href="${secondUrl}">blank</a>'
                    + ' <a id="web" target="_blank" href="${target}">web</a>');
            })()`);
            await page.editor.click("#same");
            await page.editor.click("#blank");
            // The allowed link comes last: once its tab is there, the earlier clicks have been decided.
            await page.editor.click("#web");
            await ctx.waitFor(() => tabUrls(page), (urls) => urls.includes(target));
            ctx.expect((await tabUrls(page)).sort()).toEqual([start, target].sort());
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("local links: Open Link in New Tab opens a local file only from a local page", async (ctx) => {
        const { firstUrl, secondUrl } = await writeLocalPages(ctx);
        const start = fixturePage(ctx, "navigation", "start.html");
        const target = fixturePage(ctx, "navigation", "target.html");
        let page;
        try {
            page = await openBrowserPage(ctx, firstUrl);
            await openFromMenu(ctx, page, firstUrl, "#share");
            await openFromMenu(ctx, page, firstUrl, "#same");
            await ctx.waitFor(() => tabUrls(page), (urls) => urls.length === 2);
            ctx.expect((await tabUrls(page)).sort()).toEqual([firstUrl, secondUrl].sort());

            await closeBrowserPage(ctx, page);
            page = await openBrowserPage(ctx, start);
            await page.editor.evaluate(`document.body.insertAdjacentHTML("beforeend",
                '<a id="local" href="${secondUrl}">local</a> <a id="web" href="${target}">web</a>')`);
            await openFromMenu(ctx, page, start, "#local");
            await openFromMenu(ctx, page, start, "#web");
            await ctx.waitFor(() => tabUrls(page), (urls) => urls.includes(target));
            ctx.expect((await tabUrls(page)).sort()).toEqual([start, target].sort());
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
];
