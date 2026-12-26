import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, sourceUrl } from "../../../helpers/git-catalog.mjs";

async function selectSource(ctx, slug) {
    const selector = '[data-name="catalog-publish-toolset-source"]';
    // The source select stays disabled while the dialog loads its first review.
    await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-dialog\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true, timeout: 60000 });
    await ctx.call("window.screen.click", [selector], { dialog: true });
    await ctx.call("window.screen.click", ['[role="option"]:has-text(' + JSON.stringify(slug) + ')'], { dialog: true });
    const selected = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector(" + JSON.stringify(selector) + " + ' input')?.value ?? ''"], { dialog: true }), (value) => value.includes(slug), { dialog: true });
    if (!selected.includes(slug)) throw new Error("The fixture catalog source was not selected: " + selected);
}

export default [
    test("Toolset publish refuses an existing catalog id and path without changing the remote", async (ctx) => {
        const slug = "us2421-toolset-collision-" + randomUUID();
        const id = "fixture-" + randomUUID().slice(0, 8);
        const root = ctx.fixture("us2421/" + slug + "/" + id);
        const catalog = { schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] };
        const manifest = { schemaVersion: 1, name: id, version: "1.0.0", tools: [] };
        const remote = await createRemote(slug, {
            "tools-catalog.json": JSON.stringify(catalog),
            ["tools/" + id + "/tools-manifest.json"]: JSON.stringify(manifest),
        });
        let source;
        try {
            const profile = path.dirname(ctx.fixture("."));
            const config = path.join(profile, "test-gitconfig");
            git(["config", "--file", config, "user.name", "Catalog Fixture"]);
            git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "tools-manifest.json"), JSON.stringify(manifest));
            await ctx.app.fs.write(path.join(root, "fixture.js"), "// Synthetic collision fixture.\n");
            const registration = await ctx.call("tools.createToolset", [id, path.dirname(root)], { dialog: true });
            ctx.expect(registration.pending).toBe(true);
            await ctx.waitFor((active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => ""), (title) => title === "Register this toolset?", { dialog: true });
            await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
            source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(source.url).toBe(sourceUrl(slug));
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\"catalog-publish-toolset-" + id + "\"]'))"), Boolean);
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-toolset-' + id + '"]'], { dialog: true });
            await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => Boolean(document.querySelector('[data-name=\"catalog-publish-dialog\"]'))"], { dialog: true }), Boolean, { dialog: true });
            await selectSource(ctx, slug);
            await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-dialog\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true, timeout: 60000 });
            await ctx.call("window.screen.type", ['[data-name="catalog-publish-toolset-version"] input', "1.0.0"], { dialog: true });
            const before = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-dialog"] [data-name="catalog-publish-toolset"]'], { dialog: true });
            const message = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? ''"], { dialog: true }), (text) => Boolean(text.trim()), { dialog: true });
            ctx.expect(message.toLowerCase()).toContain("catalog");
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true });
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(before);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "fixture.js"))).toBe(true);
        } finally {
            await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true }).catch(() => undefined);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The fixture may not have registered. */ }
            try { await ctx.app.fs.removeDir(path.dirname(root), true); } catch { /* Runner profile is the final cleanup boundary. */ }
        }
    }, { requires: ["launch", "git"] }),
];
