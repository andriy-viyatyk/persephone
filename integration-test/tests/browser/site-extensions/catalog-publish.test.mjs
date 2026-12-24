import { randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor, sourceUrl, togglePublishFile } from "../../helpers/git-catalog.mjs";

const HUB = "tools-hub-page";

async function waitDialog(ctx) {
    await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => document.querySelector('[data-name="catalog-publish-dialog"]')?.textContent ?? ''`], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true });
}

async function explicitlySelectSource(ctx, slug) {
    const selector = '[data-name="catalog-publish-siteExtension-source"]';
    await ctx.call("window.screen.click", [selector], { dialog: true });
    await ctx.call("window.screen.click", [`[role="option"]:has-text(${JSON.stringify(slug)})`], { dialog: true });
    const selected = await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => document.querySelector(${JSON.stringify(selector)} + ' input')?.value ?? ''`], { dialog: true }), (value) => value.includes(slug), { dialog: true });
    if (!selected.includes(slug)) throw new Error(`Publish source is not the fixture source: ${selected}`);
    await waitDialog(ctx);
}

async function submit(ctx, action) {
    await ctx.call("window.screen.click", [`[data-name="catalog-publish-dialog"] [data-name="catalog-${action}-siteExtension"]`], { dialog: true });
    return ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => ({ outcome: document.querySelector('[data-name=\"catalog-publish-outcome\"]')?.textContent ?? '', error: document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? '' })"], { dialog: true }), (value) => Boolean(value.outcome.trim() || value.error.trim()), { timeout: 30000, dialog: true });
}

async function closeDialog(ctx) { await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true }); }
async function closeAnyDialog(ctx) {
    const open = await ctx.call("window.screen.evaluate", [`() => Boolean(document.querySelector('[data-name="catalog-publish-dialog"]'))`], { dialog: true });
    if (!open) return;
    await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => {
        const dialog = document.querySelector('[data-name="catalog-publish-dialog"]');
        const button = dialog?.querySelector('[data-name="catalog-publish-cancel"]');
        return !dialog || (button && !button.hasAttribute('disabled') && button.getAttribute('data-disabled') !== 'true');
    }`], { dialog: true }), Boolean, { dialog: true });
    await closeDialog(ctx);
    const remains = await ctx.call("window.screen.evaluate", [`() => Boolean(document.querySelector('[data-name="catalog-publish-dialog"]'))`], { dialog: true });
    if (remains) throw new Error("Close the catalog publish dialog before fixture cleanup.");
}
function dataPath(ctx, sourceKey) { return path.dirname(path.dirname(path.dirname(repoPathFor(ctx, sourceKey)))); }

export default [
    test("Site Extensions tab publishes and releases a local extension to the selected fixture catalog", async (ctx) => {
        const slug = `us2421-extension-${randomUUID()}`;
        const id = `us2421-${randomUUID().slice(0, 8)}`;
        const extensionParent = ctx.fixture(`us2421/${slug}/site-extensions`);
        const root = path.join(extensionParent, id);
        const previousPath = await ctx.app.settings.get("site-extensions.path");
        const remote = await createRemote(slug, { "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [] }) });
        let source;
        try {
            const profile = path.dirname(ctx.fixture("."));
            const config = path.join(profile, "test-gitconfig");
            git(["config", "--file", config, "user.name", "Catalog Fixture"]);
            git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
            await ctx.app.fs.mkdir(ctx.fixture(`us2421/${slug}`));
            await ctx.app.fs.mkdir(extensionParent);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "manifest.json"), JSON.stringify({ name: `Synthetic ${id}`, version: "1.0.0", description: "Publish fixture", hosts: ["catalog.test"], script: "extension.js" }, null, 2));
            await ctx.app.fs.write(path.join(root, "extension.js"), "// Synthetic catalog fixture.\n");
            await ctx.app.fs.write(path.join(root, ".ENV"), "TOKEN=synthetic-secret\n");
            await ctx.app.fs.mkdir(path.join(root, "config"));
            await ctx.app.fs.write(path.join(root, "config", ".env"), "TOKEN=synthetic-nested-secret\n");
            await ctx.app.fs.write(path.join(root, "Debug.LOG"), "local log\n");
            await ctx.app.settings.set("site-extensions.path", extensionParent);
            const beforeAdoption = (await ctx.app.siteExtensions.list()).find((entry) => entry.id === id);
            ctx.expect(beforeAdoption?.hosts).toEqual(["catalog.test"]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(source.url).toBe(sourceUrl(slug));
            await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB));
            await ctx.waitFor((active) => active.app.pages[HUB].editor.activeTab, (tab) => tab === "site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-publish-site-extension-${id}"]'))`), Boolean);
            const unchanged = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.call("window.screen.click", [`[data-name="catalog-publish-site-extension-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            await explicitlySelectSource(ctx, slug);
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);

            const agentPublish = ctx.call("siteExtensions.catalog.publish", [id], { dialog: true });
            await waitDialog(ctx);
            await explicitlySelectSource(ctx, slug);
            await closeDialog(ctx);
            await agentPublish;
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);

            await ctx.call("window.screen.click", [`[data-name="catalog-publish-site-extension-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            await explicitlySelectSource(ctx, slug);
            await togglePublishFile(ctx, '[data-type="catalog-publish-file-row"]', ".ENV");
            const refused = await submit(ctx, "publish");
            ctx.expect(refused.error).toContain("never published");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);
            await closeDialog(ctx);
            await ctx.call("window.screen.click", [`[data-name="catalog-publish-site-extension-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            await explicitlySelectSource(ctx, slug);
            const result = await submit(ctx, "publish");
            ctx.expect(result.error).toBe(""); ctx.expect(result.outcome).toContain("Completed successfully.");
            await closeDialog(ctx);
            const publishedCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            ctx.expect(git(["--git-dir", remote.bare, "show", `${publishedCommit}:extensions-catalog.json`])).toContain(`site-extensions/${id}`);
            ctx.expect(git(["--git-dir", remote.bare, "show", `${publishedCommit}:site-extensions/${id}/manifest.json`])).toContain('"version": "1.0.0"');
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", publishedCommit])).not.toMatch(/\/\.env|Debug\.LOG/i);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "extension.js"))).toBe(true);
            const data = dataPath(ctx, source.key);
            const publishedRecord = JSON.parse(await readFile(path.join(data, "installedSiteExtensions.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(publishedRecord).toMatchObject({ kind: "siteExtension", sourceKey: source.key, root, path: `site-extensions/${id}`, version: "1.0.0", ref: { kind: "branch", branch: "main" } });
            ctx.expect(await readdir(path.join(repoPathFor(ctx, source.key), "catalog-index"))).not.toEqual([]);
            ctx.expect((await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);
            const afterAdoption = (await ctx.app.siteExtensions.list()).find((entry) => entry.id === id);
            ctx.expect(afterAdoption?.hosts).toEqual(beforeAdoption?.hosts);
            ctx.expect(afterAdoption?.fetchHosts).toEqual(beforeAdoption?.fetchHosts);
            ctx.expect(afterAdoption?.requestRules).toEqual(beforeAdoption?.requestRules);
            ctx.expect(afterAdoption?.trustState).toBe(beforeAdoption?.trustState);

            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, "catalog-note.txt"), "Synthetic disjoint remote edit.\n", "utf8");
            git(["-C", remote.work, "add", "catalog-note.txt"]);
            git(["-C", remote.work, "commit", "-m", "add disjoint catalog note"]);
            git(["-C", remote.work, "push", "origin", "main"]);

            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-siteExtension-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-siteExtension-release-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            const released = await submit(ctx, "release");
            ctx.expect(released.error).toBe(""); ctx.expect(released.outcome).toContain("Completed successfully.");
            await closeDialog(ctx);
            const tag = `extensions/${id}/v1.0.1`;
            ctx.expect(git(["--git-dir", remote.bare, "cat-file", "-t", `refs/tags/${tag}`])).toBe("tag");
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:site-extensions/${id}/manifest.json`])).toContain('"version": "1.0.1"');
            const releasedRecord = JSON.parse(await readFile(path.join(data, "installedSiteExtensions.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(releasedRecord.ref).toEqual({ kind: "release", tag });
            const search = await ctx.call("siteExtensions.catalog.refresh", []);
            ctx.expect(search.find((item) => item.sourceKey === source.key).entries.find((entry) => entry.id === id).stable).toMatchObject({ tag, version: "1.0.1" });
            const releasedCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", releasedCommit])).not.toMatch(/\/\.env|Debug\.LOG/i);
            ctx.expect(git(["--git-dir", remote.bare, "show", `${releasedCommit}:catalog-note.txt`])).toContain("disjoint remote edit");

            await ctx.app.fs.write(path.join(root, "extension.js"), "// Synthetic changed local extension content.\n");
            await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-siteExtension-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-siteExtension-release-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            await ctx.call("window.screen.type", ['[data-name="catalog-release-siteExtension-version"] input', "1.0.1"], { dialog: true });
            const retag = await submit(ctx, "release");
            ctx.expect(retag.error + retag.outcome).toContain("already has a release tag");
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${tag}^{}`])).toBe(releasedCommit);

            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, `site-extensions/${id}/extension.js`), "// Synthetic changed remote extension content.\n", "utf8");
            git(["-C", remote.work, "add", `site-extensions/${id}/extension.js`]);
            git(["-C", remote.work, "commit", "-m", "change overlapping extension file"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const overlapCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.app.pages.showToolsHubPage({ tab: "site-extensions" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-siteExtension-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-siteExtension-release-${id}"]`], { dialog: true });
            await waitDialog(ctx);
            await ctx.call("window.screen.type", ['[data-name="catalog-release-siteExtension-version"] input', "1.0.2"], { dialog: true });
            const conflict = await submit(ctx, "release");
            ctx.expect(conflict.error + conflict.outcome).toContain("Conflict");
            ctx.expect(conflict.error + conflict.outcome).toContain("extension.js");
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(overlapCommit);

            // The folder was published from this computer: removing only drops the registration.
            const reply = await ctx._getClient().rawCall("siteExtensions.remove", [id], { timeout: 60000 });
            const runId = reply._meta?.["persephone/pending"]?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Remove site extension", { dialog: true });
            const question = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
            const spelled = (value) => value.replaceAll("\\", "/").toLowerCase();
            ctx.expect(spelled(question)).toContain(spelled(root));
            ctx.expect(question).toContain("stays");
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            const removal = await ctx.call("script.result", [runId]);
            ctx.expect(removal).toMatchObject({ removed: false, folderKept: true });
            ctx.expect(await ctx.app.fs.exists(path.join(root, "manifest.json"))).toBe(true);
            const records = JSON.parse(await readFile(path.join(data, "installedSiteExtensions.json"), "utf8"));
            ctx.expect(records.some((record) => record.id === id)).toBe(false);
            const listed = (await ctx.app.siteExtensions.list()).find((entry) => entry.id === id);
            ctx.expect(listed?.trustState).toBe("untrusted");
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closeAnyDialog(ctx);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.app.settings.set("site-extensions.path", previousPath); } catch { /* Restore fixture setting. */ }
            try { await ctx.app.fs.removeDir(extensionParent, true); } catch { /* Fixture cleanup. */ }
        }
    }, { requires: ["launch", "git"] }),
];
