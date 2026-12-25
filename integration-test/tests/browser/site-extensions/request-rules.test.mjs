import path from "node:path";
import { HTTP_FIXTURE_URL, HTTPS_FIXTURE_PORT } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";
import { activatePage, closeBrowserPage, openBrowserPage } from "../helpers.mjs";

const HOST = "127.0.0.1";
const RULE = { match: `${HTTP_FIXTURE_URL}/browser/site-extensions/request-probe.svg*`, action: "block" };
const OTHER_RULE = { match: "https://cdn.example.test/ads*", action: "block" };
const RULES = [RULE, OTHER_RULE];
const FIXTURE = "/browser/site-extensions/request-rules.html";

function uniqueId() { return `us2415-request-rules-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; }
function browser(ctx, pageId) { return ctx.handle(ctx.app.pages[pageId].editor); }

async function begin(ctx) {
    const folder = ctx.fixture("us-2415/site-extensions");
    try { await ctx.app.fs.removeDir(folder, true); } catch { /* The isolated folder may not exist. */ }
    const previousPath = await ctx.app.settings.get("site-extensions.path");
    await ctx.app.settings.set("site-extensions.path", folder);
    return { folder, previousPath, ids: new Set() };
}

async function create(ctx, state, requestRules) {
    const id = uniqueId();
    const result = await ctx.app.siteExtensions.create(id, {
        name: "US-2415 request rules", hosts: [HOST], fetchHosts: [], requestRules,
        description: "Request rule integration fixture",
    });
    state.ids.add(id);
    return result;
}

async function waitForProbe(ctx, pageId, expected) {
    return ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.evaluate(
        "() => window.__requestRuleResults",
    ), (result) => result?.top === expected && result?.frame === expected);
}

async function trust(ctx, pageId) {
    await ctx.waitFor((activeContext) => activeContext.app.siteExtensions.reload(pageId), (result) => result.status === "waiting-for-user");
    return browser(ctx, pageId).trustSiteExtension();
}

async function cleanup(ctx, state, pages) {
    for (const page of pages) await closeBrowserPage(ctx, page);
    for (const id of state.ids) {
        try {
            const pending = await ctx.call("siteExtensions.remove", [id], { dialog: true });
            if (pending?.pending) {
                await ctx.waitFor(async (activeContext) => {
                    try { return await activeContext.callText("dialogs[0].title", undefined, { dialog: true }); }
                    catch { return undefined; }
                }, (title) => title === "Remove site extension");
                await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            }
        } catch (error) { ctx.log(`US-2415 cleanup could not remove ${id}: ${String(error)}`); }
    }
    try { await ctx.app.fs.removeDir(state.folder, true); } catch (error) { ctx.log(`US-2415 cleanup could not remove fixture folder: ${String(error)}`); }
    try { await ctx.app.settings.set("site-extensions.path", state.previousPath); } catch (error) { ctx.log(`US-2415 cleanup could not restore setting: ${String(error)}`); }
}

export default [
    test("trusted block rules cover initial top and cross-origin frame requests and stay host scoped", async (ctx) => {
        const state = await begin(ctx);
        const pages = [];
        try {
            let rejectedRespond = false;
            try { await create(ctx, state, [{ match: RULE.match, action: "respond" }]); }
            catch { rejectedRespond = true; }
            ctx.expect(rejectedRespond).toBe(true);

            const extension = await create(ctx, state, RULES);
            const approval = await openBrowserPage(ctx, ctx.httpsUrl(FIXTURE));
            pages.push(approval);
            await waitForProbe(ctx, approval.id, "loaded");
            const prompt = await ctx.waitFor((activeContext) => activeContext.app.pages[approval.id].editor.siteExtensionTrustPrompt,
                (value) => value?.id === extension.id);
            ctx.expect(prompt.requestRules).toEqual(RULES);
            await activatePage(ctx, approval.id);
            const disclosure = await ctx.waitFor((activeContext) => activeContext.app.window.screen.evaluate(
                '() => document.querySelector("[data-name=site-extension-trust-prompt-copy]")?.textContent',
            ), (value) => typeof value === "string" && value.includes(RULE.match));
            ctx.expect(disclosure).toContain(OTHER_RULE.match);
            ctx.expect(disclosure).toContain("2 request patterns");
            await trust(ctx, approval.id);

            const blocked = await openBrowserPage(ctx, ctx.httpsUrl(FIXTURE));
            pages.push(blocked);
            await waitForProbe(ctx, blocked.id, "blocked");

            const unrelated = await openBrowserPage(ctx, `https://localhost:${HTTPS_FIXTURE_PORT}${FIXTURE}`);
            pages.push(unrelated);
            await waitForProbe(ctx, unrelated.id, "loaded");

            const manifest = JSON.parse(await ctx.callText("fs.read", [extension.manifestPath]));
            manifest.requestRules = [];
            await ctx.app.fs.write(extension.manifestPath, JSON.stringify(manifest, null, 2));
            await ctx.app.siteExtensions.list();
            await ctx.app.pages[blocked.id].editor.reload();
            const refreshedPrompt = await ctx.waitFor((activeContext) => activeContext.app.pages[blocked.id].editor.siteExtensionTrustPrompt,
                (value) => value?.requestRules?.length === 0);
            ctx.expect(refreshedPrompt.requestRules).toEqual([]);
            await trust(ctx, blocked.id);
            await ctx.app.pages[blocked.id].editor.reload();
            await waitForProbe(ctx, blocked.id, "loaded");
        } finally { await cleanup(ctx, state, pages); }
    }),
];
