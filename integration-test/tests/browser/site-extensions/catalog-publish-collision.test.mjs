import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, sourceUrl } from "../../helpers/git-catalog.mjs";

async function selectSource(ctx, slug) {
    const selector = '[data-name="catalog-publish-siteExtension-source"]';
    await ctx.call("window.screen.click", [selector], { dialog: true });
    await ctx.call("window.screen.click", ['[role="option"]:has-text(' + JSON.stringify(slug) + ')'], { dialog: true });
    const selected = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector(" + JSON.stringify(selector) + " + ' input')?.value ?? ''"], { dialog: true }), (value) => value.includes(slug), { dialog: true });
    if (!selected.includes(slug)) throw new Error("The fixture catalog source was not selected: " + selected);
}

export default [
    test("Site-extension publish refuses an existing catalog id and path without changing the remote", async (ctx) => {
        const slug = "us2421-extension-collision-" + randomUUID();
        const id = "fixture-" + randomUUID().slice(0, 8);
        const base = ctx.fixture("us2421/" + slug);
        const extensionParent = path.join(base, "site-extensions");
        const root = path.join(extensionParent, id);
        const manifest = { name: "Synthetic collision extension", version: "1.0.0", description: "Synthetic fixture", hosts: ["catalog.test"], script: "extension.js" };
        const remote = await createRemote(slug, {
            "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id, path: "site-extensions/" + id }] }),
            ["site-extensions/" + id + "/manifest.json"]: JSON.stringify(manifest),
            ["site-extensions/" + id + "/extension.js"]: "// Existing synthetic catalog item.\n",
        });
        const previousPath = await ctx.app.settings.get("site-extensions.path");
        let source;
        try {
            const profile = path.dirname(ctx.fixture("."));
            const config = path.join(profile, "test-gitconfig");
            git(["config", "--file", config, "user.name", "Catalog Fixture"]);
            git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
            await ctx.app.fs.mkdir(extensionParent);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "manifest.json"), JSON.stringify(manifest));
            await ctx.app.fs.write(path.join(root, "extension.js"), "// Synthetic local collision fixture.\n");
            await ctx.app.settings.set("site-extensions.path", extensionParent);
            source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(source.url).toBe(sourceUrl(slug));
            await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
            await ctx.waitFor((active) => active.app.pages["tools-hub-page"].editor.activeTab, (tab) => tab === "site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\"catalog-publish-site-extension-" + id + "\"]'))"), Boolean);
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-site-extension-' + id + '"]'], { dialog: true });
            await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-dialog\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true });
            // The dialog takes the keyboard after paint and must not open the source list by doing so.
            const focus = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => ({ name: document.activeElement?.getAttribute('data-name') ?? '', options: Array.from(document.querySelectorAll('[role=\"option\"]')).filter((o) => o.getClientRects().length).length })"], { dialog: true }), (state) => state.name === "catalog-publish-cancel", { dialog: true, timeout: 5000 });
            ctx.expect(focus.options).toBe(0);
            await selectSource(ctx, slug);
            await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-dialog\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true });
            const before = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-dialog"] [data-name="catalog-publish-siteExtension"]'], { dialog: true });
            const message = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text.trim()), { dialog: true });
            ctx.expect(message.toLowerCase()).toContain("catalog");
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true });
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(before);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "extension.js"))).toBe(true);
        } finally {
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true }).catch(() => undefined);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.app.settings.set("site-extensions.path", previousPath); } catch { /* Restore the runner profile setting. */ }
            try { await ctx.app.fs.removeDir(base, true); } catch { /* Runner profile is the final cleanup boundary. */ }
        }
    }, { requires: ["launch", "git"] }),
];
