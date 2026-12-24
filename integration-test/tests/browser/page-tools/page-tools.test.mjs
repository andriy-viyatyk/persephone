import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { close, open } from "../../helpers/pilot-helpers.mjs";
import { expectNoMarkersOnDisk, profileFolder, restartWithDiskCheck, scanProfile } from "../../helpers/profile-scan.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../helpers.mjs";

const permissionsButton = '[data-name="url-site-permissions"]';
const certificateButton = '[data-name="site-certificate-view"]';

async function openSitePermissions(ctx, page) {
    await activatePage(ctx, page.id);
    await ctx.app.window.screen.click(permissionsButton);
    await ctx.app.window.screen.waitFor({ selector: '[data-type="browser-site-permissions"]' });
}

async function closeFullscreen(ctx, page) {
    if (!page) return;
    try { await ctx.app.pages[page.id].editor.exitFullscreen(); } catch { /* Preserve the test result. */ }
}

// US-2443: pages opened out of a private page are "session only".
const SESSION_ICON = '[data-name="tab-session-only"]';

function tabHasSessionIcon(ctx, pageId) {
    return ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(
        '[data-name="page-tab"][data-page-id="${pageId}"] ${SESSION_ICON}'))`);
}

/** `ctx.script` returns text, so a waited-for `false` arrives as "false". */
const isTrue = (text) => text === "true";

/** DOM clicks through a script: `window.screen` is refused while a private browser page is visible. */
async function domClick(ctx, selector) {
    await ctx.waitFor((active) => active.script(
        `const element = document.querySelector(${JSON.stringify(selector)}); element?.click(); return Boolean(element);`), isTrue);
}

async function choosePageMenu(ctx, pageId, row) {
    // Not activatePage: `pages.activePage` is refused while a user's private page is the active one.
    await ctx.app.pages.showPage(pageId);
    // The rows are disabled until the browser tab knows its address, and an open menu keeps that state: reopen it.
    await ctx.waitFor((active) => active.script(`
        const row = document.querySelector('[data-name="page-menu"] [data-name="${row}"]');
        const enabled = Boolean(row) && !row.hasAttribute("data-disabled");
        (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"] [data-name="toolbar-more"]'))?.click();
        return enabled;`), isTrue);
}

/** The first page that was not there before and matches. */
async function newPage(ctx, known, matches = () => true) {
    const pages = await ctx.waitFor((active) => active.app.pages.all,
        (items) => items.some((item) => !known.has(item.id) && matches(item)));
    const page = pages.find((item) => !known.has(item.id) && matches(item));
    known.add(page.id);
    return page;
}

/** A loopback site whose address and content markers exist in no file until the app writes them. */
async function startPrivateSite(contentMarker, urlMarker) {
    const server = createServer((request, response) => {
        response.setHeader("Cache-Control", "no-store");
        if (request.url.startsWith("/image.svg")) {
            response.setHeader("Content-Type", "image/svg+xml");
            response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!-- ${contentMarker} --></svg>`);
            return;
        }
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(`<!doctype html><html><head><title>${contentMarker} title</title></head><body>`
            + `<p id="ready">${contentMarker}</p><a href="/image.svg?m=${urlMarker}"><img src="/image.svg?m=${urlMarker}" alt="image"></a></body></html>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}/private-source.html?m=${urlMarker}`,
        close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
    };
}

export default [
    test("HTTPS certificate access exposes the chain and opens the PEM fallback", async (ctx) => {
        const url = ctx.httpsUrl("/browser/page-tools/certificate.html");
        const page = await openBrowserPage(ctx, url);
        let pemPage;
        try {
            await page.editor.waitFor({ selector: "#certificate-fixture" });
            const certificate = await page.editor.getCertificate();
            ctx.expect(certificate.url).toBe(url);
            ctx.expect(certificate.certificates.length > 0).toBe(true);
            ctx.expect(certificate.certificates.every((item) => typeof item === "string" && item.length > 0)).toBe(true);

            await openSitePermissions(ctx, page);
            const buttonVisible = await ctx.app.window.screen.evaluate(`() => {
                const button = document.querySelector(${JSON.stringify(certificateButton)});
                return Boolean(button && !button.hidden && button.getClientRects().length);
            }`);
            ctx.expect(buttonVisible).toBe(true);

            await ctx.app.window.screen.hover(certificateButton);
            const tooltip = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(
                    '() => document.querySelector("[data-type=tooltip]")?.textContent?.trim() || ""',
                ),
                // The tooltip of the button clicked before may still be there.
                (value) => value.toLowerCase().includes("viewer"),
            );
            ctx.expect(tooltip.toLowerCase()).toContain("viewer");
            ctx.expect(tooltip.toLowerCase()).toContain("install");

            const priorPageIds = new Set((await ctx.app.pages.all).map((item) => item.id));
            await ctx.app.window.screen.click(certificateButton);
            const openedPages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (items) => items.some((item) => !priorPageIds.has(item.id) && item.editor === "monaco"),
            );
            pemPage = openedPages.find((item) => !priorPageIds.has(item.id) && item.editor === "monaco");
            await activatePage(ctx, pemPage.id);
            ctx.expect(await ctx.app.pages[pemPage.id].title).toBe("127.0.0.1");
            const pem = await ctx.app.pages[pemPage.id].content;
            ctx.expect(pem).toContain("-----BEGIN CERTIFICATE-----");
            ctx.expect(pem.split("-----BEGIN CERTIFICATE-----")[1].trim().length > 0).toBe(true);
        } finally {
            await closeBrowserPage(ctx, { id: pemPage?.id });
            await closeBrowserPage(ctx, page);
        }
    }),

    test("HTTP pages do not expose certificate access", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "certificate.html"));
        try {
            await page.editor.waitFor({ selector: "#certificate-fixture" });
            // undefined crosses the call boundary as null.
            ctx.expect(await page.editor.getCertificate()).toBe(null);
            await openSitePermissions(ctx, page);
            const buttonVisible = await ctx.app.window.screen.evaluate(`() => {
                const button = document.querySelector(${JSON.stringify(certificateButton)});
                return Boolean(button && !button.hidden && button.getClientRects().length);
            }`);
            ctx.expect(buttonVisible).toBe(false);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("Show Resources opens a Links page with DOM and fetched resources", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "resources.html"));
        let linksPage;
        try {
            await page.editor.waitFor({ selector: "#resources-ready" });
            await page.editor.waitFor({ text: "resource fetch complete" });
            const fetchedUrl = fixturePage(ctx, "page-tools", "resources.svg") + "?from=fetch";
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.networkRequests({ includeBodies: true }),
                (requests) => requests.some((request) => request.url === fetchedUrl && request.statusCode === 200),
            );

            await activatePage(ctx, page.id);
            await ctx.app.window.screen.click('[data-name="toolbar-more"]');
            await ctx.app.window.screen.waitFor({ selector: '[data-name="page-menu"]' });
            await ctx.app.window.screen.click('text="Show Resources"');

            const pages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (items) => items.some((item) => item.editor === "link-view" && item.title.includes("Resources")),
            );
            linksPage = pages.find((item) => item.editor === "link-view" && item.title.includes("Resources"));
            await activatePage(ctx, linksPage.id);
            ctx.expect(await ctx.app.pages[linksPage.id].title).toBe("US-2090 Resources — Resources.link.json"); // openLinks names the page as a .link.json file
            const links = await ctx.app.pages[linksPage.id].editor.links;
            ctx.expect(links.some((link) => link.url.endsWith("/browser/page-tools/resources.css"))).toBe(true);
            ctx.expect(links.some((link) => link.url.endsWith("/browser/page-tools/resources.js"))).toBe(true);
            ctx.expect(links.some((link) => link.url.endsWith("/browser/page-tools/resources.svg"))).toBe(true);
            const fetched = links.find((link) => link.category === "Network/GET" && link.url.startsWith(`curl '${fetchedUrl}'`)); // the cURL line continues with -H headers
            ctx.expect(fetched).toBeTruthy();
            ctx.expect(fetched.title).toBe("resources.svg?from=fetch");
        } finally {
            await closeBrowserPage(ctx, { id: linksPage?.id });
            await closeBrowserPage(ctx, page);
        }
    }),

    test("cinema mode button appears over an attached video", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema.html"));
        try {
            await page.editor.waitFor({ selector: "video[data-cinema-attached]", timeout: 10000 });
            await page.editor.hover("video");
            await page.editor.waitFor({ selector: 'div[title="Cinema Mode"]' });
            ctx.expect(await page.editor.exists('div[title="Cinema Mode"]')).toBe(true);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("cinema mode expands a video and Escape restores its original state", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema.html"));
        try {
            await page.editor.waitFor({ selector: "video[data-cinema-attached]", timeout: 10000 });
            const original = await page.editor.evaluate(`() => {
                const video = document.querySelector("video");
                const rect = video.getBoundingClientRect();
                return { width: rect.width, height: rect.height, controls: video.controls, style: video.style.cssText };
            }`);
            await page.editor.hover("video");
            await page.editor.waitFor({ selector: 'div[title="Cinema Mode"]' });
            await page.editor.click('div[title="Cinema Mode"]');
            const expanded = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.evaluate(`() => {
                    const video = document.querySelector("video");
                    const rect = video.getBoundingClientRect();
                    return {
                        active: document.documentElement.dataset.cinemaActive === "1",
                        controls: video.controls,
                        width: rect.width,
                        height: rect.height,
                    };
                }`),
                (state) => state.active && state.controls && (state.width > original.width || state.height > original.height),
            );
            ctx.expect(expanded.active).toBe(true);
            ctx.expect(expanded.controls).toBe(true);

            await page.editor.pressKey("Escape");
            const restored = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[page.id].editor.evaluate(`() => {
                    const video = document.querySelector("video");
                    const rect = video.getBoundingClientRect();
                    return {
                        active: document.documentElement.dataset.cinemaActive === "1",
                        controls: video.controls,
                        width: rect.width,
                        height: rect.height,
                        style: video.style.cssText,
                    };
                }`),
                (state) => !state.active && !state.controls && state.width === original.width && state.height === original.height,
            );
            ctx.expect(restored.style).toBe(original.style);
        } finally {
            try { await page.editor.pressKey("Escape"); } catch { /* Preserve the test result. */ }
            await closeBrowserPage(ctx, page);
        }
    }),

    // US-2587: no page can recognise Persephone by a Cinema mode attribute.
    test("a page cannot see that Cinema mode runs", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema.html"));
        try {
            await page.editor.waitFor({ selector: "video[data-cinema-attached]", timeout: 10000 });
            const names = await page.editor.evaluate(`() => Array.from(document.documentElement.attributes, (item) => item.name)`);
            ctx.expect(names.filter((name) => name.includes("persephone"))).toEqual([]);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    // US-2587: the parent still sees that a same-origin child runs Cinema mode itself, so there is one button.
    test("a video in a same-origin frame gets one cinema button", async (ctx) => {
        const url = fixturePage(ctx, "page-tools", "cinema-frames.html?child=cinema-video-frame.html").replace("127.0.0.1", "localhost");
        const page = await openBrowserPage(ctx, url);
        try {
            await page.editor.waitFor({ selector: "#child" });
            const buttons = await ctx.waitFor((active) => active.app.pages[page.id].editor.evaluate(`() => {
                const child = document.querySelector("#child").contentDocument;
                const video = child?.querySelector("video");
                if (!video || !child.defaultView) return 0;
                const rect = video.getBoundingClientRect();
                video.dispatchEvent(new child.defaultView.MouseEvent("mousemove", { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 20 }));
                return document.querySelectorAll('div[title="Cinema Mode"]').length + child.querySelectorAll('div[title="Cinema Mode"]').length;
            }`), (count) => count > 0, { message: "a cinema button appears", timeout: 10000 });
            ctx.expect(buttons).toBe(1);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a frame cannot start cinema mode by a window message", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema-frames.html?child=cinema-forge-frame.html"));
        try {
            await ctx.waitFor((active) => active.app.pages[page.id].editor.evaluate("Boolean(window.fixture?.sent)"),
                (sent) => sent === true, { timeout: 10000 });
            const state = await page.editor.evaluate(`() => ({
                active: document.documentElement.dataset.cinemaActive ?? "",
                style: document.querySelector("#child").getAttribute("style") ?? "",
            })`);
            ctx.expect(state).toEqual({ active: "", style: "" });
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a page script cannot click the cinema button", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema.html"));
        try {
            await page.editor.waitFor({ selector: "video[data-cinema-attached]", timeout: 10000 });
            await page.editor.hover("video");
            await page.editor.waitFor({ selector: 'div[title="Cinema Mode"]' });
            const state = await page.editor.evaluate(`() => {
                document.querySelector('div[title="Cinema Mode"]').click();
                return {
                    active: document.documentElement.dataset.cinemaActive ?? "",
                    controls: document.querySelector("video").controls,
                };
            }`);
            ctx.expect(state).toEqual({ active: "", controls: false });
        } finally {
            try { await page.editor.pressKey("Escape"); } catch { /* Preserve the test result. */ }
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a click in a nested cross-origin frame expands the page", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "cinema-frames.html?child=cinema-middle-frame.html"));
        const read = (active, expression) => active.app.pages[page.id].editor.evaluate(expression);
        try {
            await ctx.waitFor((active) => read(active, "Boolean(window.fixture?.ready)"),
                (ready) => ready === true, { timeout: 10000 });
            // The button follows pointer movement, so alternate between two points over the video.
            let attempt = 0;
            const button = await ctx.waitFor(async (active) => {
                await active.app.pages[page.id].editor.mouseMove({ x: attempt++ % 2 ? 140 : 100, y: 90 });
                return read(active, "window.fixture.button ?? null");
            }, Boolean);
            await page.editor.clickAt({ x: button.x, y: button.y });
            const layout = `() => ({
                active: document.documentElement.dataset.cinemaActive ?? "",
                fills: document.querySelector("#child").getBoundingClientRect().width === innerWidth,
                width: document.querySelector("#child").style.width,
            })`;
            await ctx.waitFor((active) => read(active, layout), (state) => state.active === "1" && state.fills);
            await page.editor.pressKey("Escape");
            await ctx.waitFor((active) => read(active, layout), (state) => state.active === "" && state.width === "");
        } finally {
            try { await page.editor.pressKey("Escape"); } catch { /* Preserve the test result. */ }
            await closeBrowserPage(ctx, page);
        }
    }),

    test("fullscreen without a selector chooses the visible fixture video", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "fullscreen.html"));
        try {
            await page.editor.waitFor({ selector: "#fullscreen-video" });
            await activatePage(ctx, page.id);
            const result = await page.editor.fullscreen();
            ctx.expect(result).toEqual({ fullscreen: true });
            ctx.expect(await page.editor.evaluate("() => document.fullscreenElement?.id")).toBe("large-video");
            const exit = await page.editor.exitFullscreen();
            ctx.expect(exit).toEqual({ fullscreen: false });
            ctx.expect(await page.editor.evaluate("() => document.fullscreenElement === null")).toBe(true);
        } finally {
            await closeFullscreen(ctx, page);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("fullscreen selector chooses the largest visible matching video", async (ctx) => {
        const page = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "fullscreen.html"));
        try {
            await page.editor.waitFor({ selector: "#large-video" });
            await activatePage(ctx, page.id);
            const result = await page.editor.fullscreen(".fullscreen-target");
            ctx.expect(result).toEqual({ fullscreen: true });
            ctx.expect(await page.editor.evaluate("() => document.fullscreenElement?.id")).toBe("large-video");
            ctx.expect(await page.editor.exitFullscreen()).toEqual({ fullscreen: false });
        } finally {
            await closeFullscreen(ctx, page);
            await closeBrowserPage(ctx, page);
        }
    }),

    test("script output of a session-only page never goes into the user's own grouped document", async (ctx) => {
        const site = await startPrivateSite("us2443-grouped", "us2443-grouped-url");
        const known = new Set((await ctx.app.pages.all).map((page) => page.id));
        const owned = [];
        let document;
        try {
            const browser = await openBrowserPage(ctx, site.url, { incognito: true });
            known.add(browser.id);
            owned.push(browser.id);
            await browser.editor.waitFor({ selector: "#ready" });
            await choosePageMenu(ctx, browser.id, "view-source");
            const source = await newPage(ctx, known);
            owned.push(source.id);
            await ctx.set(`pages[${JSON.stringify(source.id)}].language`, "javascript");
            await ctx.set(`pages[${JSON.stringify(source.id)}].content`, 'return "us2443-output";');

            document = await open(ctx, "us-2443/grouped/own.txt", "my own text\n", "monaco");
            known.add(document.id);
            await ctx.app.pages.group(source.id, document.id);
            await activatePage(ctx, source.id);
            await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id="${source.id}"] .view-lines`);
            await ctx.app.window.screen.pressKey("F5");

            const output = await newPage(ctx, known);
            owned.push(output.id);
            await ctx.waitFor((active) => active.callText(`pages[${JSON.stringify(output.id)}].content`),
                (text) => text.includes("us2443-output"));
            ctx.expect(await tabHasSessionIcon(ctx, output.id)).toBe(true);
            ctx.expect(await tabHasSessionIcon(ctx, document.id)).toBe(false);
            ctx.expect(await ctx.callText(`pages[${JSON.stringify(document.id)}].content`)).toBe("my own text\n");
        } finally {
            if (document) await close(ctx, document.id);
            for (const id of owned) await closeBrowserPage(ctx, { id });
            await site.close();
        }
    }, { requires: ["launch"] }),

    test("pages opened out of an Incognito page are session only and never written to disk", async (ctx) => {
        const run = Date.now();
        const contentMarker = `us2443-private-content-${run}`;
        const urlMarker = `us2443-private-url-${run}`;
        const site = await startPrivateSite(contentMarker, urlMarker);
        const known = new Set((await ctx.app.pages.all).map((page) => page.id));
        const owned = new Set();
        const own = (page) => { owned.add(page.id); return page; };
        try {
            // 1. Agent-opened Incognito page: View Source and Show Resources.
            const source = await openBrowserPage(ctx, site.url, { incognito: true });
            known.add(source.id);
            owned.add(source.id);
            await source.editor.waitFor({ selector: "#ready" });

            await choosePageMenu(ctx, source.id, "view-source");
            const sourceText = own(await newPage(ctx, known));
            ctx.expect(sourceText.title).toBe("Source");
            ctx.expect(await ctx.app.pages[sourceText.id].content).toContain(contentMarker);

            await choosePageMenu(ctx, source.id, "show-resources");
            const resources = own(await newPage(ctx, known));
            ctx.expect(resources.title.startsWith("Resources")).toBe(true);
            ctx.expect(resources.title.includes(contentMarker) || resources.title.includes(urlMarker)).toBe(false);

            // 2. A link clicked on the Resources page inherits (the browser page is hidden now).
            await activatePage(ctx, resources.id);
            ctx.expect(await tabHasSessionIcon(ctx, sourceText.id)).toBe(true);
            ctx.expect(await tabHasSessionIcon(ctx, resources.id)).toBe(true);
            const slot = `[data-name="page-slot"][data-page-id="${resources.id}"]`;
            const link = `${slot} [data-test-us2443]`;
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
                const leaves = [...document.querySelectorAll(${JSON.stringify(slot)} + " *")]
                    .filter((element) => !element.children.length && element.textContent.startsWith("image.svg"));
                leaves[0]?.setAttribute("data-test-us2443", "");
                return leaves.length > 0;
            }`), Boolean);
            await ctx.app.window.screen.click(link, { clickCount: 2 });
            const image = own(await newPage(ctx, known));
            await activatePage(ctx, image.id);
            ctx.expect(await tabHasSessionIcon(ctx, image.id)).toBe(true);

            // 3. Control: the same command on an ordinary page.
            const plain = await openBrowserPage(ctx, fixturePage(ctx, "page-tools", "resources.html"));
            known.add(plain.id);
            owned.add(plain.id);
            await plain.editor.waitFor({ selector: "#resources-ready" });
            await choosePageMenu(ctx, plain.id, "view-source");
            const plainText = own(await newPage(ctx, known));
            await activatePage(ctx, plainText.id);
            ctx.expect(await tabHasSessionIcon(ctx, plainText.id)).toBe(false);

            // 5. A page of the user's own Incognito page: agents are refused.
            await domClick(ctx, '[data-name="page-tabs-add"] [data-name="split-caret"]');
            await ctx.waitFor((active) => active.script(`
                const row = [...document.querySelectorAll('[data-name="editor-category-popover-item"]')]
                    .find((item) => item.textContent.trim() === "Browser (Incognito)");
                row?.click();
                return Boolean(row);`), isTrue);
            const userBrowser = own(await newPage(ctx, known));
            const userSlot = `[data-name="page-slot"][data-page-id="${userBrowser.id}"]`;
            await ctx.waitFor((active) => active.script(`
                const input = document.querySelector('${userSlot} [data-name="url-input"] input')
                    ?? document.querySelector('${userSlot} input[data-name="url-input"]');
                if (!input) return false;
                input.focus();
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(site.url)});
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                return true;`), isTrue);
            await ctx.waitFor((active) => active.script(`
                const view = document.querySelector('${userSlot} webview');
                return Boolean(view) && view.getURL().includes(${JSON.stringify(urlMarker)}) && !view.isLoading();`), isTrue);
            await choosePageMenu(ctx, userBrowser.id, "view-source");
            const userText = own(await newPage(ctx, known));
            const listed = (await ctx.app.pages.all).find((page) => page.id === userText.id);
            ctx.expect(listed.title).toBe("Private page");
            const refusal = async (read) => { try { await read(); return ""; } catch (error) { return String(error.message); } };
            ctx.expect(await refusal(() => ctx.call(`pages["${userText.id}"].content`))).toContain("Incognito or Tor page");
            ctx.expect(await refusal(() => ctx.script(`return app.pages.findPage("${userText.id}").content;`))).toContain("Incognito or Tor page");
            await ctx.app.pages.showPage(userText.id);
            ctx.expect(await refusal(() => ctx.call("window.screen.snapshot", []))).toContain("private page");

            // 4. Nothing private is on disk, before and after a restart.
            const privateIds = [sourceText.id, resources.id, image.id, userText.id];
            await activatePage(ctx, plainText.id);
            const sessionPath = await ctx.app.fs.resolveDataPath("openFiles0.json");
            const savedAt = Date.now();
            await ctx.waitFor(async (active) => {
                const saved = await active.callText("fs.read", [sessionPath], { maxLength: 200000 });
                // Past the draft debounce, so a late write would be seen.
                return saved.includes(plainText.id) && !privateIds.some((id) => saved.includes(id)) && Date.now() - savedAt > 2000;
            }, Boolean);
            const folder = await profileFolder(ctx);
            const markers = [contentMarker, urlMarker];
            // The scan sees what is written: the ordinary page is in the saved window state.
            ctx.expect((await scanProfile(folder, [plainText.id])).holding).toContain("data/openFiles0.json");
            await expectNoMarkersOnDisk(ctx, folder, markers);

            await restartWithDiskCheck(ctx, folder, markers);
            const restored = await ctx.waitFor((active) => active.app.pages.all,
                (items) => items.some((item) => item.id === plainText.id));
            ctx.expect(restored.some((item) => privateIds.includes(item.id))).toBe(false);
            await expectNoMarkersOnDisk(ctx, folder, markers);
        } finally {
            for (const id of owned) await closeBrowserPage(ctx, { id });
            await site.close();
        }
    }, { requires: ["launch"] }),
];
