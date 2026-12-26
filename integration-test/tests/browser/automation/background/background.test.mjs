// Trusted input and layout reads on a page that is not visible (US-2657).
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, fixturePage, openBrowserPage } from "../../helpers.mjs";
import { errorOf, inApp, openFocusedTextPage, SLOTS, windowWhileHeld } from "../../../helpers/offstage.mjs";

const FIXTURE = "background.html";

/** Open two pages: `a` is in the background, `b` is the active page. */
async function withPair(ctx, run, { file = FIXTURE, options = {} } = {}) {
    let a;
    let b;
    try {
        a = await openBrowserPage(ctx, fixturePage(ctx, "automation", file), options);
        b = await openBrowserPage(ctx, fixturePage(ctx, "automation", FIXTURE));
        ctx.expect(await ctx.app.pages.activePage.id).toBe(b.id);
        await run(a, b);
    } finally {
        await closeBrowserPage(ctx, a);
        await closeBrowserPage(ctx, b);
    }
}

async function withPages(ctx, count, run) {
    const pages = [];
    try {
        for (let i = 0; i < count; i++) pages.push(await openBrowserPage(ctx, fixturePage(ctx, "automation", FIXTURE)));
        await run(pages);
    } finally {
        for (const page of pages) await closeBrowserPage(ctx, page);
    }
}

async function timed(run) {
    const started = Date.now();
    const value = await run();
    return { value, ms: Date.now() - started };
}

const events = (editor, options) => editor.evaluate("() => window.ev", options);
const inputValue = (editor, options) => editor.evaluate("() => document.querySelector('#input').value", options);

export default [
    test("a click on a background page arrives quickly", (ctx) => withPair(ctx, async (a, b) => {
        const click = await timed(() => a.editor.click("#save"));
        ctx.expect(click.ms < 3000).toBe(true);
        ctx.expect((await events(a.editor)).includes("click:save")).toBe(true);
        ctx.expect(await ctx.app.pages.activePage.id).toBe(b.id);
    })),

    test("wheel, screenshot and role count answer on a background page", (ctx) => withPair(ctx, async (a) => {
        const count = await timed(() => a.editor.count('role=button[name="Save"]'));
        ctx.expect(count.value).toBe(1);
        ctx.expect(count.ms < 5000).toBe(true);
        const wheel = await timed(() => a.editor.wheel({ deltaX: 0, deltaY: 300 }, "#scroller"));
        ctx.expect(wheel.ms < 5000).toBe(true);
        await ctx.waitFor(() => a.editor.evaluate("() => document.querySelector('#scroller').scrollTop"), (top) => top > 0, { timeout: 5000 });
        const shot = await timed(() => inApp(ctx, `${SLOTS}
            const shot = await editorOf(${JSON.stringify(a.id)}).screenshot();
            JSON.stringify(shot.data.length);`));
        ctx.expect(shot.value > 1000).toBe(true);
        ctx.expect(shot.ms < 5000).toBe(true);
    })),

    test("a tab added in the background can be clicked", (ctx) => withPair(ctx, async (a) => {
        const tabId = await a.editor.addTab(ctx.httpUrl(`/browser/automation/${FIXTURE}`));
        await a.editor.waitFor({ selector: "#save", tabId });
        await a.editor.click("#save", { tabId });
        ctx.expect((await events(a.editor, { tabId })).includes("click:save")).toBe(true);
    })),

    test("an inactive inner tab of the active page answers quickly", (ctx) => withPages(ctx, 1, async ([a]) => {
        const first = (await a.editor.activeTab).id;
        const second = await a.editor.addTab(ctx.httpUrl(`/browser/automation/${FIXTURE}`));
        await a.editor.waitFor({ selector: "#save", tabId: second });
        const click = await timed(() => a.editor.click("#save", { tabId: first }));
        ctx.expect(click.ms < 3000).toBe(true);
        const count = await timed(() => a.editor.count('role=button[name="Save"]', { tabId: first }));
        ctx.expect(count.value).toBe(1);
        ctx.expect(count.ms < 3000).toBe(true);
        ctx.expect((await events(a.editor, { tabId: first })).includes("click:save")).toBe(true);
        ctx.expect((await a.editor.activeTab).id).toBe(second);
    })),

    test("keys go to the addressed page and not to the page in which the user types", (ctx) => withPair(ctx, async (a, b) => {
        await b.editor.click("#input");
        await a.editor.pressKey("q");
        ctx.expect((await events(a.editor)).includes("keydown:q")).toBe(true);
        ctx.expect(await inputValue(b.editor)).toBe("");
        await a.editor.type("#input", "abc");
        ctx.expect(await inputValue(a.editor)).toBe("abc");
        ctx.expect(await inputValue(b.editor)).toBe("");
        // The user's keystrokes still go to the page where they were.
        ctx.expect(await b.editor.evaluate("() => document.hasFocus() && document.activeElement.id")).toBe("input");
    })),

    test("keys to a grouped partner do not go to the page that has the focus", (ctx) => withPair(ctx, async (a, b) => {
        await ctx.app.pages.group(a.id, b.id);
        await ctx.app.pages.showPage(b.id);
        await b.editor.click("#input");
        await a.editor.pressKey("q");
        ctx.expect((await events(a.editor)).includes("keydown:q")).toBe(true);
        ctx.expect(await inputValue(b.editor)).toBe("");
        ctx.expect(await b.editor.evaluate("() => document.hasFocus() && document.activeElement.id")).toBe("input");
    })),

    test("input on a background page keeps the focus of a text editor", (ctx) => withPages(ctx, 1, async ([a]) => {
        const text = await openFocusedTextPage(ctx);
        try {
            await a.editor.click("#save");
            ctx.expect(await text.hasFocus()).toBe(true);
            await a.editor.type("#input", "xyz");
            ctx.expect(await text.hasFocus()).toBe(true);
            await a.editor.pressKey("q");
            ctx.expect(await text.hasFocus()).toBe(true);
            ctx.expect(await inputValue(a.editor)).toBe("xyzq");
            ctx.expect(await text.content()).toBe("");
        } finally {
            await text.close();
        }
    })),

    test("a click that the page never receives is reported", (ctx) => withPages(ctx, 1, async ([a]) => {
        await a.editor.waitFor({ selector: "#save" });
        // Chromium can be told to drop input for a page: the click is then sent and no event arrives.
        const ignoreInput = (ignore) => inApp(ctx, `
            const model = app.pages.findPage(${JSON.stringify(a.id)}).mainEditor;
            const { ipcRenderer } = require("electron");
            await ipcRenderer.invoke("browser:cdp-send", model.id + "/" + model.state.get().activeTabId,
                "Input.setIgnoreInputEvents", { ignore: ${ignore} });
            JSON.stringify(true);`);
        await ignoreInput(true);
        try {
            const error = await errorOf(() => a.editor.click("#save"));
            ctx.expect(error?.code).toBe("click-not-dispatched");
            await a.editor.click("#save", { checkClick: false });
        } finally {
            await ignoreInput(false);
        }
        await a.editor.click("#save");
    })),

    test("a page that stops events at window capture is not reported", (ctx) => withPair(ctx, async (a) => {
        await a.editor.click("#save");
        ctx.expect(await a.editor.evaluate("() => window.swallowed > 0")).toBe(true);
    }, { file: "background-swallow.html" })),

    test("clicks that the page cannot record are not reported", (ctx) => withPages(ctx, 1, async ([a]) => {
        await a.editor.waitFor({ selector: "#child-frame" });
        // A disabled control, a frame over the target, and a point outside the page: forced clicks.
        await a.editor.click("#offscreen", { force: true });
        await a.editor.click("#disabled", { force: true });
        await a.editor.click("#covered", { force: true });
        // The target is a frame of the same process, or holds one in a closed shadow root.
        await a.editor.click("#child-frame");
        await a.editor.click("#shadow-host", { position: { x: 60, y: 20 } });
    })),

    test("parallel operations on one background page all succeed", (ctx) => withPair(ctx, async (a) => {
        const result = await inApp(ctx, `${SLOTS}
            const id = ${JSON.stringify(a.id)};
            const editor = editorOf(id);
            const [, , count] = await Promise.all([
                editor.waitForFunction("() => window.ev.includes('click:save')", { timeout: 10000 }),
                editor.click("#save"),
                editor.count('role=button[name="Save"]'),
            ]);
            JSON.stringify({ count, after: state(id) });`);
        ctx.expect(result).toEqual({ count: 1, after: { behind: false, display: "none", z: "", hidden: null } });
    })),

    test("a failed operation leaves the page hidden", (ctx) => withPair(ctx, async (a) => {
        const error = await errorOf(() => a.editor.click("#missing", { timeout: 300 }));
        ctx.expect(/Timed out/.test(error?.message)).toBe(true);
        ctx.expect(await inApp(ctx, `${SLOTS} JSON.stringify(state(${JSON.stringify(a.id)}));`))
            .toEqual({ behind: false, display: "none", z: "", hidden: null });
    })),

    test("a page drawn behind takes its own place and moves no visible page", (ctx) => withPages(ctx, 5, async ([a, g, h, x, y]) => {
        // `a` is a former partner of a page that is visible during the check.
        await ctx.app.pages.group(a.id, x.id);
        await ctx.app.pages.ungroup(x.id);
        await ctx.app.pages.group(g.id, h.id);
        await ctx.app.pages.group(x.id, y.id);
        const result = await inApp(ctx, `${SLOTS}
            const [a, g, h, x, y] = ${JSON.stringify([a.id, g.id, h.id, x.id, y.id])};
            app.pages.showPage(a); await sleep(200);
            const shownA = rect(a);
            app.pages.showPage(g); await sleep(200);
            const shownG = rect(g);
            app.pages.showPage(x); await sleep(200);
            const before = { x: rect(x), y: rect(y) };
            const out = { shownA, shownG, before };
            let held = await hold(a);
            out.standalone = { state: state(a), rect: rect(a), x: rect(x), y: rect(y) };
            await held.release();
            held = await hold(g);
            out.grouped = { state: state(g), rect: rect(g), x: rect(x), y: rect(y), partner: state(h).display };
            await held.release();
            out.after = { a: state(a), g: state(g) };
            JSON.stringify(out);`);
        const behind = { behind: true, display: "flex", z: "-1", hidden: "true" };
        const hidden = { behind: false, display: "none", z: "", hidden: null };
        ctx.expect(result.standalone).toEqual({ state: behind, rect: result.shownA, ...result.before });
        ctx.expect(result.grouped).toEqual({ state: behind, rect: result.shownG, ...result.before, partner: "none" });
        ctx.expect(result.after).toEqual({ a: hidden, g: hidden });
    })),

    test("a right-pinned page drawn behind takes the popover's place", (ctx) => withPair(ctx, async (a, b) => {
        await ctx.app.pages.pinTab(a.id, "right");
        const result = await inApp(ctx, `${SLOTS}
            const a = ${JSON.stringify(a.id)}, b = ${JSON.stringify(b.id)};
            app.pages.showPage(b);
            app.pages.openPopover(a); await sleep(200);
            const popover = { rect: rect(a), inner: [slot(a).clientWidth, slot(a).clientHeight] };
            app.pages.closePopover(); await sleep(200);
            const active = rect(b);
            const held = await hold(a);
            const behind = { state: state(a), rect: rect(a), inner: [slot(a).clientWidth, slot(a).clientHeight], active: rect(b) };
            await held.release();
            const after = { state: state(a), border: slot(a).style.border };
            app.pages.openPopover(a); await sleep(200);
            const again = { state: state(a), rect: rect(a), inner: [slot(a).clientWidth, slot(a).clientHeight], border: slot(a).style.border };
            app.pages.closePopover();
            JSON.stringify({ popover, active, behind, after, again });`);
        ctx.expect(result.behind).toEqual({
            state: { behind: true, display: "flex", z: "-1", hidden: "true" }, ...result.popover, active: result.active,
        });
        ctx.expect(result.after).toEqual({ state: { behind: false, display: "none", z: "", hidden: null }, border: "" });
        ctx.expect(result.again).toEqual({ state: { behind: false, display: "flex", z: "10", hidden: null }, ...result.popover, border: "" });
    })),

    test("a click on a background page leaves a right-pinned popover open", (ctx) => withPages(ctx, 3, async ([a, popover, b]) => {
        await ctx.app.pages.pinTab(popover.id, "right");
        await ctx.app.pages.showPage(b.id);
        await ctx.app.pages.openPopover(popover.id);
        await popover.editor.click("#input");
        await a.editor.click("#save");
        await a.editor.click("#input");
        ctx.expect((await ctx.app.pages.popoverPage)?.id).toBe(popover.id);
        ctx.expect(await popover.editor.evaluate("() => document.hasFocus() && document.activeElement.id")).toBe("input");
        await ctx.app.pages.closePopover();
    })),

    test("a page that is shown while an operation holds it stays shown", (ctx) => withPair(ctx, async (a, b) => {
        const result = await inApp(ctx, `${SLOTS}
            const a = ${JSON.stringify(a.id)}, b = ${JSON.stringify(b.id)};
            const held = await hold(a);
            app.pages.showPage(a); await sleep(100);
            const shown = state(a);
            await held.release();
            const released = state(a);
            app.pages.showPage(b); await sleep(100);
            JSON.stringify({ shown, released, left: state(a) });`);
        const shown = { behind: false, display: "flex", z: "", hidden: null };
        ctx.expect(result).toEqual({ shown, released: shown, left: { behind: false, display: "none", z: "", hidden: null } });
    })),

    test("a page that is closed while an operation holds it leaves no slot", (ctx) => withPair(ctx, async (a, b) => {
        const result = await inApp(ctx, `${SLOTS}
            const a = ${JSON.stringify(a.id)}, b = ${JSON.stringify(b.id)};
            const held = await hold(a);
            await app.pages.closePage(a);
            const failed = await held.done.then(() => false, () => true);
            JSON.stringify({ failed, slot: !!slot(a), active: state(b).display });`);
        ctx.expect(result).toEqual({ failed: true, slot: false, active: "flex" });
    })),

    test("waitForNavigation on a background page sees a load that is pending when the wait starts", (ctx) => withPair(ctx, async (a) => {
        // A first navigation wait leaves the page's domains enabled, so only the start of the next wait can be late.
        await a.editor.navigateAndWait(ctx.httpUrl(`/browser/automation/${FIXTURE}?again`));
        const next = ctx.httpUrl("/delay?ms=2000");
        // The page starts the load from a network callback: a hidden page's timers run late.
        await a.editor.evaluate(`() => { fetch("/delay?ms=300").then(() => { location.href = ${JSON.stringify(next)}; }); }`);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const result = await a.editor.waitForNavigation({ timeout: 8000 });
        ctx.expect(result.url).toBe(next);
    })),

    test("a wheel with a zero timeout still reaches the page", (ctx) => withPages(ctx, 1, async ([a]) => {
        await a.editor.wheel({ deltaX: 0, deltaY: 300 }, "#scroller", { timeout: 0 });
        await ctx.waitFor(() => a.editor.evaluate("() => document.querySelector('#scroller').scrollTop"), (top) => top > 0, { timeout: 5000 });
    })),

    test("a right-pinned page that is unpinned while an operation holds it takes its own place", (ctx) => withPair(ctx, async (a, b) => {
        await ctx.app.pages.pinTab(a.id, "right");
        const result = await inApp(ctx, `${SLOTS}
            const a = ${JSON.stringify(a.id)}, b = ${JSON.stringify(b.id)};
            app.pages.showPage(b); await sleep(200);
            const active = rect(b);
            const held = await hold(a);
            app.pages.unpinTab(a); await sleep(200);
            app.pages.showPage(a); await sleep(200);
            const shown = { rect: rect(a), border: slot(a).style.border, height: slot(a).style.height };
            await held.release();
            JSON.stringify({ active, shown });`);
        ctx.expect(result.shown).toEqual({ rect: result.active, border: "", height: "" });
    })),

    test("window.screen does not show a private page that is drawn behind", (ctx) => withPair(ctx, async (a) => {
        ctx.expect(await inApp(ctx, windowWhileHeld(a.id))).toEqual({ behind: true, magenta: 0, secret: false });
    }, { file: `${FIXTURE}?magenta`, options: { incognito: true } })),
];
