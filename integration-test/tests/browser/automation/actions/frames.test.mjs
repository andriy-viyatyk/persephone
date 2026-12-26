import { test } from "../../../../lib/context.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

const FRAME_REQUEST = { regex: "/echo\\?frame=1" };
const FETCH = "document.querySelector('#child').contentWindow.postMessage('fetch', '*')";
const BUTTON_REF = /button "Frame button" \[ref=(f\d+-e\d+)\]/;

/** Open the two-site fixture and wait until the cross-site frame is part of the snapshot. */
async function openFramesPage(ctx) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "frames-top.html"));
    await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.snapshot(),
        (snapshot) => BUTTON_REF.test(snapshot),
        { timeout: 10000 },
    );
    return page;
}

/** The same without a snapshot, which would attach to the frame before the test does. */
async function openLoadedFramesPage(ctx) {
    const page = await openBrowserPage(ctx, fixturePage(ctx, "automation", "frames-top.html"));
    await ctx.waitFor(
        (active) => active.app.pages[page.id].editor.evaluate("window.frameLoaded === true"),
        (loaded) => loaded === true,
        { timeout: 10000 },
    );
    return page;
}

async function fetchFromFrame(page) {
    const wait = page.editor.waitForResponse(FRAME_REQUEST, { timeout: 5000 });
    wait.then(undefined, () => undefined);
    await page.editor.evaluate(FETCH);
    return wait;
}

export default [
    test("a response wait sees an iframe request after a snapshot", async (ctx) => {
        const page = await openLoadedFramesPage(ctx);
        try {
            ctx.expect((await fetchFromFrame(page)).status).toBe(200);
            await page.editor.snapshot();
            ctx.expect((await fetchFromFrame(page)).status).toBe(200);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("response bodies of an iframe request are returned", async (ctx) => {
        const page = await openFramesPage(ctx);
        try {
            await page.editor.networkRequests();
            await fetchFromFrame(page);
            const requests = await ctx.waitFor(
                (active) => active.app.pages[page.id].editor.networkRequests({ includeBodies: true }),
                (items) => items.some((item) => item.url.endsWith("/echo?frame=1") && item.responseBody !== undefined),
                { timeout: 5000 },
            );
            const request = requests.find((item) => item.url.endsWith("/echo?frame=1"));
            ctx.expect(request.responseBody).toContain("/echo?frame=1");
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("iframe refs stay usable after a second snapshot and a wait", async (ctx) => {
        const page = await openFramesPage(ctx);
        try {
            const ref = BUTTON_REF.exec(await page.editor.snapshot())[1];
            await fetchFromFrame(page);
            await page.editor.snapshot();
            await page.editor.click({ ref });
            await ctx.waitFor(
                (active) => active.app.pages[page.id].editor.snapshot(),
                (snapshot) => snapshot.includes("frame-clicked"),
                { timeout: 5000 },
            );
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("a ref of a removed iframe says so at once", async (ctx) => {
        const page = await openFramesPage(ctx);
        try {
            const ref = BUTTON_REF.exec(await page.editor.snapshot())[1];
            await page.editor.evaluate("document.querySelector('#child').remove()");
            const started = Date.now();
            await ctx.expect.rejects(() => page.editor.click({ ref }), { message: "iframe that is gone" });
            ctx.expect(Date.now() - started).toBeLessThan(4000);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),

    test("the app window snapshot never holds a tab's frames", async (ctx) => {
        const page = await openFramesPage(ctx);
        try {
            await activatePage(ctx, page.id);
            const snapshot = await ctx.callText("window.screen.snapshot", [], { dialog: true });
            ctx.expect(snapshot).not.toContain("Frame button");
            ctx.expect(snapshot).not.toContain("frames-top-marker");
            ctx.expect(snapshot).toMatch(/- Iframe[^\n]*\[content not shown: a separate page; for a browser tab use pages\[i\]\.editor\.snapshot\(\)\]/);
        } finally {
            await closeBrowserPage(ctx, page);
        }
    }),
];
