import { randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { createLocalToolset, publishItem, readRecords, releaseItem, setTestGitIdentity } from "../../../helpers/catalog-items.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor, sourceUrl, togglePublishFile, readPublishReview } from "../../../helpers/git-catalog.mjs";

const HUB = "tools-hub-page";

async function waitPublish(ctx) {
    await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => Boolean(document.querySelector('[data-name="catalog-publish-dialog"]'))`], { dialog: true }), Boolean, { dialog: true });
    await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => document.querySelector('[data-name="catalog-publish-dialog"]')?.textContent ?? ''`], { dialog: true }), (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true, timeout: 60000 });
}

async function explicitlySelectSource(ctx, kind, slug) {
    const selector = `[data-name="catalog-publish-${kind}-source"]`;
    await ctx.call("window.screen.click", [selector], { dialog: true });
    await ctx.call("window.screen.click", [`[role="option"]:has-text(${JSON.stringify(slug)})`], { dialog: true });
    const selected = await ctx.waitFor((active) => active.call("window.screen.evaluate", [`() => document.querySelector(${JSON.stringify(selector)} + ' input')?.value ?? ''`], { dialog: true }), (value) => value.includes(slug), { dialog: true });
    if (!selected.includes(slug)) throw new Error(`Publish source is not the fixture source: ${selected}`);
    await waitPublish(ctx);
}

async function submit(ctx, action) {
    await ctx.call("window.screen.click", [`[data-name="catalog-publish-dialog"] [data-name="catalog-${action}-toolset"]`], { dialog: true });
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
    test("Tools tab publishes a local toolset to an explicitly selected fixture source and releases it", async (ctx) => {
        const slug = `us2421-toolset-${randomUUID()}`;
        const id = `fixture-${randomUUID().slice(0, 8)}`;
        const parent = ctx.fixture(`us2421/${slug}`);
        const root = path.join(parent, id);
        const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }) });
        let source;
        let hadHub = false;
        try {
            const profile = path.dirname(ctx.fixture("."));
            const config = path.join(profile, "test-gitconfig");
            git(["config", "--file", config, "user.name", "Catalog Fixture"]);
            git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
            await ctx.app.fs.mkdir(parent);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "tools-manifest.json"), JSON.stringify({ schemaVersion: 1, name: id, tools: [{ name: "fixture", description: "Synthetic publish fixture", command: "node fixture.js" }] }, null, 2));
            await ctx.app.fs.write(path.join(root, "fixture.js"), "process.stdout.write('fixture');\n");
            await ctx.app.fs.write(path.join(root, ".ENV"), "TOKEN=synthetic-secret\n");
            await ctx.app.fs.mkdir(path.join(root, "assets"));
            await ctx.app.fs.write(path.join(root, "assets", "fixture.txt"), "Synthetic selected directory.\n");
            await ctx.app.fs.mkdir(path.join(root, "nested"));
            await ctx.app.fs.write(path.join(root, "nested", ".Env.local"), "TOKEN=synthetic-nested-secret\n");
            const registration = await ctx.call("tools.createToolset", [id, parent], { dialog: true });
            ctx.expect(registration.pending).toBe(true);
            await ctx.waitFor((active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => ""), (title) => title === "Register this toolset?");
            await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
            source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(source.url).toBe(sourceUrl(slug));
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB));
            hadHub = true;
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-publish-toolset-${id}"]'))`), Boolean);
            const unchanged = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.call("window.screen.click", [`[data-name="catalog-publish-toolset-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await explicitlySelectSource(ctx, "toolset", slug);
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);

            const agentPublish = ctx.call("tools.catalog.publish", [id], { dialog: true });
            await waitPublish(ctx);
            await explicitlySelectSource(ctx, "toolset", slug);
            await closeDialog(ctx);
            await agentPublish;
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);

            await ctx.call("window.screen.click", [`[data-name="catalog-publish-toolset-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await explicitlySelectSource(ctx, "toolset", slug);
            const review = await ctx.call("window.screen.evaluate", [`() => Array.from(document.querySelectorAll('[data-type="catalog-publish-file-row"]')).map((row) => ({ text: row.textContent, checked: row.querySelector('input')?.checked ?? row.querySelector('[data-checked="true"]') !== null }))`], { dialog: true });
            ctx.expect(review.some((row) => row.text.includes("assets") && row.checked)).toBe(true);
            ctx.expect(review.some((row) => row.text.includes(".ENV") && !row.checked)).toBe(true);
            await togglePublishFile(ctx, '[data-type="catalog-publish-file-row"]', ".ENV");
            await ctx.call("window.screen.type", ['[data-name="catalog-publish-toolset-version"] input', "1.0.0"], { dialog: true });
            const refused = await submit(ctx, "publish");
            ctx.expect(refused.error).toContain("never published");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(unchanged);
            await closeDialog(ctx);
            await ctx.call("window.screen.click", [`[data-name="catalog-publish-toolset-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await explicitlySelectSource(ctx, "toolset", slug);
            await ctx.call("window.screen.type", ['[data-name="catalog-publish-toolset-version"] input', "1.0.0"], { dialog: true });
            const published = await submit(ctx, "publish");
            ctx.expect(published.error).toBe(""); ctx.expect(published.outcome).toContain("Completed successfully.");
            await closeDialog(ctx);
            const branch = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", branch])).toContain(`tools/${id}/tools-manifest.json`);
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", branch])).toContain(`tools/${id}/assets/fixture.txt`);
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", branch])).not.toMatch(/\/\.env/i);
            ctx.expect(git(["--git-dir", remote.bare, "show", `${branch}:tools/${id}/tools-manifest.json`])).toContain('"version": "1.0.0"');
            ctx.expect(await ctx.app.fs.exists(path.join(root, ".ENV"))).toBe(true);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "nested", ".Env.local"))).toBe(true);
            const data = dataPath(ctx, source.key);
            const publishedRecord = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(publishedRecord).toMatchObject({ kind: "toolset", sourceKey: source.key, root, path: `tools/${id}`, version: "1.0.0", ref: { kind: "branch", branch: "main" } });
            ctx.expect(await readdir(path.join(repoPathFor(ctx, source.key), "catalog-index"))).not.toEqual([]);
            ctx.expect((await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);
            ctx.expect((await ctx.app.tools.search(id)).tools.some((tool) => tool.id === `${id}/fixture`)).toBe(true);

            // tools.search above switches the hub to its Search tab; Release lives on the Tools tab.
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            // A disjoint remote edit is pulled into the release commit after the fixture clone is fast-forwarded.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, "catalog-note.txt"), "Synthetic disjoint remote edit.\n", "utf8");
            git(["-C", remote.work, "add", "catalog-note.txt"]);
            git(["-C", remote.work, "commit", "-m", "add disjoint catalog note"]);
            git(["-C", remote.work, "push", "origin", "main"]);

            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-toolset-release-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            const released = await submit(ctx, "release");
            ctx.expect(released.error).toBe(""); ctx.expect(released.outcome).toContain("Completed successfully.");
            await closeDialog(ctx);
            const tag = `tools/${id}/v1.0.1`;
            ctx.expect(git(["--git-dir", remote.bare, "cat-file", "-t", `refs/tags/${tag}`])).toBe("tag");
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:${`tools/${id}/tools-manifest.json`}`])).toContain('"version": "1.0.1"');
            const releasedRecord = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(releasedRecord.ref).toEqual({ kind: "release", tag });
            const search = await ctx.call("tools.catalog.refresh", []);
            ctx.expect(search.find((item) => item.sourceKey === source.key).entries.find((entry) => entry.id === id).stable).toMatchObject({ tag, version: "1.0.1" });

            const releasedCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            // The Tools tab reports the mapped install and updates its retained root in place.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            const remoteManifestPath = path.join(remote.work, "tools", id, "tools-manifest.json");
            const remoteManifest = JSON.parse(await readFile(remoteManifestPath, "utf8"));
            remoteManifest.version = "1.0.2";
            await writeFile(remoteManifestPath, JSON.stringify(remoteManifest, null, 2), "utf8");
            await writeFile(path.join(remote.work, "tools", id, "fixture.js"), "process.stdout.write('fixture 1.0.2');\n", "utf8");
            git(["-C", remote.work, "add", "tools/" + id]);
            git(["-C", remote.work, "commit", "-m", "publish toolset 1.0.2"]);
            git(["-C", remote.work, "tag", "-a", "tools/" + id + "/v1.0.2", "-m", "toolset 1.0.2"]);
            git(["-C", remote.work, "push", "origin", "main", "--follow-tags"]);
            const updatedRemoteCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.call("tools.catalog.refresh", []);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            const detailsSelector = '[data-type="catalog-installed-details"] [data-part="source-version"]';
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.querySelector(" + JSON.stringify(detailsSelector) + ")?.textContent ?? ''"), (text) => text.includes("1.0.1"));
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);
            const updateSelector = '[data-name="catalog-toolset-update-' + id + '"]';
            await ctx.call("window.screen.click", [updateSelector], { dialog: true });
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Update toolset?", { dialog: true });
            await ctx.call("dialogs[0].click", ["Update…"], { dialog: true });
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.querySelector(" + JSON.stringify(detailsSelector) + ")?.textContent ?? ''"), (text) => text.includes("1.0.2"), { timeout: 60000 });
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);
            const updatedRecord = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(updatedRecord.root).toBe(root);
            ctx.expect((await ctx.app.tools.search(id)).tools.some((tool) => tool.id === id + "/fixture")).toBe(true);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            ctx.expect(git(["--git-dir", remote.bare, "show", `${releasedCommit}:catalog-note.txt`])).toContain("disjoint remote edit");

            // Changed content cannot move an existing release tag.
            await ctx.app.fs.write(path.join(root, "fixture.js"), "process.stdout.write('changed local fixture');\n");
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-toolset-release-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await ctx.call("window.screen.type", ['[data-name="catalog-release-toolset-version"] input', "1.0.2"], { dialog: true });
            const retag = await submit(ctx, "release");
            ctx.expect(retag.error + retag.outcome).toContain("already has a release tag");
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/tags/tools/" + id + "/v1.0.2^{}"])).toBe(updatedRemoteCommit);

            // An overlapping remote edit is refused with a path-specific conflict and no remote mutation.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, `tools/${id}/fixture.js`), "process.stdout.write('changed remote fixture');\n", "utf8");
            git(["-C", remote.work, "add", `tools/${id}/fixture.js`]);
            git(["-C", remote.work, "commit", "-m", "change overlapping toolset file"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const overlapCommit = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim();
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-release-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-toolset-release-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await ctx.call("window.screen.type", ['[data-name="catalog-release-toolset-version"] input', "1.0.3"], { dialog: true });
            const conflict = await submit(ctx, "release");
            ctx.expect(conflict.error + conflict.outcome).toContain("Conflict");
            ctx.expect(conflict.error + conflict.outcome).toContain("fixture.js");
            await closeDialog(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]).trim()).toBe(overlapCommit);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            const removeSelector = '[data-name="catalog-toolset-remove-' + id + '"]';
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector(" + JSON.stringify(removeSelector) + "))"), Boolean);
            // Publishing, releasing and updating do not change who made the folder, so removing keeps it.
            const finalRecord = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
            ctx.expect(finalRecord.origin).toBe("published");
            await ctx.call("window.screen.click", [removeSelector], { dialog: true });
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Remove toolset?", { dialog: true });
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            await ctx.waitFor(async () => JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).some((record) => record.id === id),
                (present) => present === false, { timeout: 15000 });
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "fixture.js"))).toBe(true);
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closeAnyDialog(ctx);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* Fixture may not have registered. */ }
            try { await ctx.app.fs.removeDir(parent, true); } catch { /* Fixture cleanup. */ }
            if (hadHub) await ctx.app.pages[HUB].editor.setTab("tools").catch(() => undefined);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a push that cannot take over a remote change keeps local edits", async (ctx) => {
        const slug = `us2615-rebase-${randomUUID().slice(0, 8)}`;
        const id = `fixture-${randomUUID().slice(0, 8)}`;
        const parent = ctx.fixture(`us2615/${slug}`);
        const root = path.join(parent, id);
        const item = `tools/${id}`;
        let source;
        let remote;
        let releaseLock;
        try {
            remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }) });
            setTestGitIdentity(ctx);
            await createLocalToolset(ctx, id, parent);
            await writeFile(path.join(root, "held.txt"), "held 1\n", "utf8");
            source = await addSourceThroughSettings(ctx, slug, slug);
            const published = await publishItem(ctx, "toolset", id, slug);
            ctx.expect(published.error).toBe("");

            // Somebody else changes one file and adds one; the user changes another.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, item, "held.txt"), "held 2\n", "utf8");
            await writeFile(path.join(remote.work, item, "added.txt"), "added 2\n", "utf8");
            git(["-C", remote.work, "add", "--all"]);
            git(["-C", remote.work, "commit", "-m", "remote change"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const tip = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
            const edit = "process.stdout.write('my edit');\n";
            await writeFile(path.join(root, "fixture.js"), edit, "utf8");
            const text = async (name) => (await readFile(path.join(root, name), "utf8").catch(() => null))?.replaceAll("\r\n", "\n") ?? null;

            releaseLock = await lockFile(path.join(root, "held.txt"), "Read");
            const first = await releaseItem(ctx, "toolset", id, "1.0.1");
            await releaseLock();
            releaseLock = undefined;
            const after = {
                held: await text("held.txt"), added: await text("added.txt"), edit: await text("fixture.js"),
                remoteMain: git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]),
                recordVersion: (await readRecords(ctx, "installedToolsets.json")).find((record) => record.id === id).version,
            };
            const second = await releaseItem(ctx, "toolset", id, "1.0.1");
            ctx.expect({ ...after, secondError: second.error }).toEqual({
                held: "held 1\n", added: null, edit, remoteMain: tip, recordVersion: "1.0.0", secondError: "",
            });
            ctx.expect(first.outcome).not.toContain("Completed successfully.");
            ctx.expect(await text("held.txt")).toBe("held 2\n");
            ctx.expect(await text("added.txt")).toBe("added 2\n");
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/tools/${id}/v1.0.1:${item}/fixture.js`])).toContain("my edit");
        } finally {
            await releaseLock?.();
            await closeAnyDialog(ctx).catch(() => undefined);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The fixture may not have registered. */ }
            try { await ctx.app.fs.removeDir(parent, true); } catch { /* Fixture cleanup. */ }
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2624: Space on a publish review checkbox changes that file only and keeps the keyboard on it", async (ctx) => {
        const slug = `us2624-keys-${randomUUID().slice(0, 8)}`;
        const id = `fixture-${randomUUID().slice(0, 8)}`;
        const parent = ctx.fixture(`us2624/${slug}`);
        const root = path.join(parent, id);
        const rows = '[data-type="catalog-publish-file-row"]';
        const dom = (script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
        const focusedRow = () => dom(`() => Array.from(document.querySelectorAll('${rows}')).findIndex((row) => row.contains(document.activeElement))`);
        let source;
        try {
            await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }) });
            setTestGitIdentity(ctx);
            await createLocalToolset(ctx, id, parent);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-publish-toolset-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-publish-toolset-${id}"]`], { dialog: true });
            await waitPublish(ctx);
            await explicitlySelectSource(ctx, "toolset", slug);
            const before = await readPublishReview(ctx, rows);
            ctx.expect(before.length > 1).toBe(true);
            await dom(`() => { document.querySelectorAll('${rows}')[1].querySelector('[data-type="checkbox"]').focus(); return true; }`);
            ctx.expect(await focusedRow()).toBe(1);
            // The dialog body scrolls and clips: no checkbox may be so near its edge that the 2px ring is cut.
            ctx.expect(await dom(`() => Array.from(document.querySelectorAll('[data-name="catalog-publish-dialog"] [data-type="checkbox"]')).flatMap((box) => {
                const rect = box.getBoundingClientRect();
                const cut = [];
                for (let node = box.parentElement; node; node = node.parentElement) {
                    if (getComputedStyle(node).overflowX === 'visible') continue;
                    const clip = node.getBoundingClientRect();
                    if (rect.left - 2 < clip.left || rect.right + 2 > clip.right) cut.push(node.dataset.part ?? node.tagName);
                }
                return cut;
            })`)).toEqual([]);
            await ctx.call("window.screen.pressKey", ["Space"], { dialog: true });
            const expected = before.map((row, index) => index === 1 ? { ...row, checked: !row.checked } : row);
            await ctx.waitFor(() => readPublishReview(ctx, rows), (after) => after[1].checked === expected[1].checked, { dialog: true, timeout: 5000 });
            ctx.expect(await readPublishReview(ctx, rows)).toEqual(expected);
            ctx.expect(await focusedRow()).toBe(1);
            await ctx.call("window.screen.pressKey", ["Space"], { dialog: true });
            await ctx.waitFor(() => readPublishReview(ctx, rows), (after) => after[1].checked === before[1].checked, { dialog: true, timeout: 5000 });
            ctx.expect(await readPublishReview(ctx, rows)).toEqual(before);
        } finally {
            await closeAnyDialog(ctx).catch(() => undefined);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The fixture may not have registered. */ }
            try { await ctx.app.fs.removeDir(parent, true); } catch { /* Fixture cleanup. */ }
        }
    }, { requires: ["launch", "git"] }),
];
