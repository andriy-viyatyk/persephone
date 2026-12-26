import { test } from "../../../lib/context.mjs";
import { closeOwnedPages } from "../../helpers/shell-helpers.mjs";

const ROUNDS = 6;
// Chromium may keep the last clicked or hovered tab element for a while.
const MAY_SURVIVE = 2;
const PROBE = "__closedTabProbe";

const tabSelector = (strip, pageId) => `[data-name="${strip}"] [data-name="page-tab"][data-page-id=${JSON.stringify(pageId)}]`;

async function watchTab(ctx, group, strip, pageId) {
    const selector = JSON.stringify(tabSelector(strip, pageId));
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector(${selector}))`),
        Boolean,
    );
    await ctx.app.window.screen.evaluate(`() => { const probe = window.${PROBE} ??= { main: [], right: [] }; probe.${group}.push(new WeakRef(document.querySelector(${selector}))); }`);
}

async function collectGarbage(ctx) {
    const windowIndex = await ctx.app.window.windowIndex;
    const script = `(async () => {
        const entry = openWindows.windows.find((item) => item.index === ${JSON.stringify(windowIndex)} && !item.boardRoot && item.window);
        const debug = entry.window.window.webContents.debugger;
        const attachedHere = !debug.isAttached();
        if (attachedHere) debug.attach("1.3");
        try {
            await debug.sendCommand("HeapProfiler.collectGarbage");
        } finally {
            if (attachedHere) debug.detach();
        }
        return true;
    })()`;
    const result = await ctx.app.main.script.execute(script);
    ctx.expect(result.isError).toBe(false);
}

const countAlive = (ctx) => ctx.app.window.screen.evaluate(
    `() => Object.fromEntries(Object.entries(window.${PROBE}).map(([group, refs]) => [group, refs.filter((ref) => ref.deref()).length]))`,
);

export default [
    test("closed and removed tabs are released from memory", async (ctx) => {
        const owned = new Set();
        // Main-process scripts are on by default only in dev builds.
        const scriptsEnabled = await ctx.app.settings.get("main.scripting.enabled");
        try {
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", true);
            await ctx.app.window.screen.evaluate(`() => { delete window.${PROBE}; }`);

            for (let round = 0; round < ROUNDS; round++) {
                const page = await ctx.app.pages.addEmptyPage();
                owned.add(page.id);
                await watchTab(ctx, "main", "page-tabs", page.id);
                await ctx.app.pages.pinTab(page.id, "right");
                await watchTab(ctx, "right", "right-page-tabs", page.id);
                await ctx.app.pages.unpinTab(page.id);
                await watchTab(ctx, "main", "page-tabs", page.id);

                await ctx.app.pages.showPage(page.id);
                await ctx.app.window.screen.click(`${tabSelector("page-tabs", page.id)} [data-name="tab-close"]`);
                await ctx.waitFor((active) => active.app.pages.all, (pages) => !pages.some((item) => item.id === page.id));
                owned.delete(page.id);
            }

            const alive = await ctx.waitFor(
                async (active) => {
                    await collectGarbage(active);
                    return countAlive(active);
                },
                (counts) => counts.main <= MAY_SURVIVE && counts.right <= MAY_SURVIVE,
                { timeout: 15000 },
            );
            ctx.expect(alive.main <= MAY_SURVIVE).toBe(true);
            ctx.expect(alive.right <= MAY_SURVIVE).toBe(true);
        } finally {
            await ctx.app.window.screen.evaluate(`() => { delete window.${PROBE}; }`);
            if (!scriptsEnabled) await ctx.app.settings.set("main.scripting.enabled", scriptsEnabled);
            await closeOwnedPages(ctx, owned);
        }
    }),
];
