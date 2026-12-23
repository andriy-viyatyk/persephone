import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";

const url = (ctx, file) => fixturePage(ctx, "automation", file);

async function withPage(ctx, file, run) {
    const page = await openBrowserPage(ctx, url(ctx, file));
    try {
        await run(page.editor, page);
    } finally {
        await closeBrowserPage(ctx, page);
    }
}

async function captureError(operation) {
    try { await operation(); }
    catch (error) { return error; }
    return undefined;
}

/** Run JavaScript in the app with `page` bound to the browser page; returns the JSON of its last value. */
async function inApp(ctx, page, code) {
    const run = await ctx.app.script.execute(code, page.id, "javascript");
    if (run.isError) throw new Error(run.text);
    return JSON.parse(run.text);
}

/** Capture an element and return the RGB of the image's centre pixel. */
const CENTRE_PIXEL = `
const shot = await page.editor.screenshot({ target: "#late" });
const bytes = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0));
const bitmap = await createImageBitmap(new Blob([bytes], { type: shot.mimeType }));
const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
const context = canvas.getContext("2d");
context.drawImage(bitmap, 0, 0);
JSON.stringify([...context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2), 1, 1).data].slice(0, 3));
`;

export default [
    test("a click follows a button that moves when the pointer arrives", (ctx) => withPage(ctx, "actions-shift.html", async (editor) => {
        await editor.waitFor({ selector: "#target" });
        await editor.click("#target");
        ctx.expect(await editor.evaluate("() => window.results")).toEqual(["target"]);
    })),

    test("drag reaches a drop target below the viewport", (ctx) => withPage(ctx, "actions-drag.html", async (editor) => {
        await editor.waitFor({ selector: "#far" });
        await editor.drag("#card", "#far");
        ctx.expect(await editor.evaluate("() => window.results.drag")).toEqual(["dragstart", "drop:card-payload"]);
    })),

    test("drag inside a scroll container presses on the source", (ctx) => withPage(ctx, "actions-drag.html", async (editor) => {
        await editor.waitFor({ selector: "#box-source" });
        await editor.drag("#box-source", "#box-target");
        const mouse = await editor.evaluate("() => window.results.mouse");
        ctx.expect(mouse.filter((entry) => entry.startsWith("mousedown"))).toEqual(["mousedown:box-source"]);
        ctx.expect(mouse.filter((entry) => entry.startsWith("mouseup"))).toEqual(["mouseup:box-target"]);
    })),

    test("drag between visible elements sends the same events", (ctx) => withPage(ctx, "actions-drag.html", async (editor) => {
        await editor.waitFor({ selector: "#near-source" });
        await editor.drag("#near-source", "#near-target");
        const mouse = await editor.evaluate("() => window.results.mouse");
        const down = mouse.findIndex((entry) => entry.startsWith("mousedown"));
        const up = mouse.findIndex((entry) => entry.startsWith("mouseup"));
        ctx.expect(mouse[down]).toBe("mousedown:near-source");
        ctx.expect(mouse[up]).toBe("mouseup:near-target");
        ctx.expect(mouse.slice(down + 1, up).filter((entry) => entry.startsWith("mousemove")).length).toBe(4);
        ctx.expect(mouse.filter((entry) => entry.startsWith("mousedown")).length).toBe(1);
    })),

    test("check waits for a checkbox that appears later", (ctx) => withPage(ctx, "actions-check.html", async (editor) => {
        await editor.waitFor({ selector: "#start" });
        await editor.click("#start");
        await editor.check("#late");
        ctx.expect(await editor.evaluate("() => document.querySelector('#late').checked")).toBe(true);
    })),

    test("styled checkboxes are checked through their labels without waiting for a timeout", (ctx) => withPage(ctx, "actions-check.html", async (editor) => {
        await editor.waitFor({ selector: "#s6", state: "attached" });
        const ids = ["s1", "s2", "s3", "s4", "s5", "s6"];
        const started = Date.now();
        await editor.fillForm(ids.map((id) => ({ name: id, locator: `#${id}`, action: "check" })));
        ctx.expect(Date.now() - started < 10_000).toBe(true);
        ctx.expect(await editor.evaluate("() => ['s1','s2','s3','s4','s5','s6'].map((id) => document.getElementById(id).checked)")).toEqual(ids.map(() => true));
    })),

    test("check does not follow a link inside the label", (ctx) => withPage(ctx, "actions-check.html", async (editor) => {
        await editor.waitFor({ selector: "#link-label" });
        await editor.check("#hidden-link");
        ctx.expect(await editor.evaluate("() => [location.hash, document.getElementById('hidden-link').checked]")).toEqual(["", true]);
    })),

    test("check fails and clicks nothing when an overlay covers the control and the label", (ctx) => withPage(ctx, "actions-check.html", async (editor) => {
        await editor.waitFor({ selector: "#overlay" });
        const error = await captureError(() => editor.check("#covered-check-hidden", { timeout: 500 }));
        ctx.expect(error?.message).toContain("Timed out after 500 ms");
        ctx.expect(await editor.evaluate("() => window.results.overlayClicks")).toBe(0);
    })),

    test("check leaves a checked box alone and reports a disabled one", (ctx) => withPage(ctx, "actions-check.html", async (editor) => {
        await editor.waitFor({ selector: "#locked" });
        await editor.check("#already");
        ctx.expect(await editor.evaluate("() => window.results.presses")).toBe(0);
        const error = await captureError(() => editor.check("#locked", { timeout: 500 }));
        ctx.expect(error?.message).toContain("disabled");
    })),

    test("click and clickAt send the same button and modifier state", (ctx) => withPage(ctx, "actions-click.html", async (editor) => {
        await editor.waitFor({ selector: "#pad" });
        await editor.click("#pad");
        const clicked = await editor.evaluate("() => window.events.splice(0)");
        await editor.clickAt({ x: 100, y: 70 });
        ctx.expect(await editor.evaluate("() => window.events")).toEqual(clicked);
    })),

    test("waitFor and click with role= work while the page re-renders", (ctx) => withPage(ctx, "actions-rerender.html", async (editor) => {
        await editor.waitFor({ selector: "#save" });
        for (let round = 0; round < 5; round++) {
            await editor.waitFor({ selector: "role=button[name=Save]" });
            await editor.click("role=button[name=Save]");
        }
        ctx.expect(await editor.evaluate("() => window.saves")).toBe(5);
    })),

    test("waitFor keeps polling across navigations", (ctx) => withPage(ctx, "actions-reload.html", async (editor) => {
        const chain = `${url(ctx, "actions-reload.html")}?n=30`;
        await editor.navigate(chain);
        await editor.waitFor({ selector: "role=button[name=Done]", timeout: 25_000 });
        ctx.expect(await editor.evaluate("() => location.search")).toBe("?n=0");
        await editor.navigate(chain);
        await editor.waitFor({ textGone: "reload-marker-text", timeout: 25_000 });
        ctx.expect(await editor.evaluate("() => location.search")).toBe("?n=0");
    })),

    test("element screenshot waits for the element, scrolls to it and shows it", (ctx) => withPage(ctx, "actions-shot.html", async (editor, page) => {
        await editor.waitFor({ selector: "#add" });
        await editor.click("#add");
        const first = await inApp(ctx, page, CENTRE_PIXEL);
        ctx.expect(first).toEqual([0, 128, 0]);
        ctx.expect(await editor.evaluate("() => scrollY > 0")).toBe(true);
        ctx.expect(await inApp(ctx, page, CENTRE_PIXEL)).toEqual([0, 128, 0]);
    })),

    test("element screenshot of a moving element still returns an image", (ctx) => withPage(ctx, "actions-shot.html", async (editor, page) => {
        await editor.waitFor({ selector: "#spinner" });
        const result = await inApp(ctx, page, `
const started = Date.now();
const shot = await page.editor.screenshot({ target: "#spinner" });
JSON.stringify({ type: shot?.type, ms: Date.now() - started });`);
        ctx.expect(result.type).toBe("image");
        ctx.expect(result.ms < 4000).toBe(true);
    })),

    test("element screenshot of a missing element is a timeout error", (ctx) => withPage(ctx, "actions-shot.html", async (editor) => {
        await editor.waitFor({ selector: "#add" });
        const error = await captureError(() => editor.screenshot({ target: "#never", timeout: 300 }));
        ctx.expect(error?.message).toContain("Timed out after 300 ms");
    })),

    test("closing the tab ends a waiting click at once", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const result = await inApp(ctx, page, `
const tabId = await page.editor.addTab(${JSON.stringify(url(ctx, "actions-click.html"))});
await page.editor.waitFor({ selector: "#pad", tabId });
const pending = page.editor.click("#never", { tabId, timeout: 20000 }).then(() => "resolved", (error) => "rejected: " + error.message);
await new Promise((resolve) => setTimeout(resolve, 500));
const started = Date.now();
await page.editor.closeTab(tabId);
const outcome = await pending;
JSON.stringify({ outcome, ms: Date.now() - started });`);
        ctx.expect(result.outcome).toContain("rejected: ");
        ctx.expect(result.ms < 5000).toBe(true);
    })),

    test("a NaN timeout uses the default timeout", (ctx) => withPage(ctx, "actions-click.html", async (editor, page) => {
        await editor.waitFor({ selector: "#pad" });
        const outcome = await inApp(ctx, page, `
const click = page.editor.click("#never", { timeout: NaN }).then(() => "resolved", (error) => error.message);
const stuck = new Promise((resolve) => setTimeout(() => resolve("still waiting after 15 s"), 15000));
JSON.stringify(await Promise.race([click, stuck]));`);
        ctx.expect(outcome).toContain("Timed out after 5000 ms");
    })),
];
