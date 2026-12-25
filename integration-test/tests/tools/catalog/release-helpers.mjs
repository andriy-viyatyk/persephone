import { randomUUID } from "node:crypto";
import { chmod, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { confirmedCall, setTestGitIdentity } from "../../helpers/catalog-items.mjs";
import { pushRemoteChange } from "../../helpers/board-publish.mjs";
import { addSourceThroughSettings, createRemote, git, readPublishReview, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../helpers/git-catalog.mjs";

/** Shared steps of the toolset Release dialog tests. */

export const DIALOG = '[data-name="catalog-publish-dialog"]';
export const inDialog = (name) => `${DIALOG} [data-name="${name}"]`;
export const FILE_ROWS = '[data-name="catalog-toolset-file-row"]';

export const screen = (ctx, code) => ctx.call("window.screen.evaluate", [code], { dialog: true });
export const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });

export async function waitDialog(ctx) {
    await ctx.waitFor((active) => screen(active, `() => document.querySelector('${DIALOG}')?.textContent ?? ''`),
        (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true, timeout: 60000 });
}

export async function submit(ctx, action) {
    await click(ctx, inDialog(`catalog-${action}-toolset`));
    return ctx.waitFor((active) => screen(active, "() => ({ outcome: document.querySelector('[data-name=\"catalog-publish-outcome\"]')?.textContent ?? '', error: document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? '' })"),
        (value) => Boolean(value.outcome.trim() || value.error.trim()), { timeout: 30000, dialog: true });
}

export async function closeDialog(ctx) {
    if (!await screen(ctx, `() => Boolean(document.querySelector('${DIALOG}'))`)) return;
    await ctx.waitFor((active) => screen(active, `() => document.querySelector('${inDialog("catalog-publish-cancel")}')?.disabled !== true`), Boolean, { dialog: true });
    await click(ctx, inDialog("catalog-publish-cancel"));
}

export async function openRelease(ctx, id) {
    const selector = `[data-name="catalog-toolset-release-${id}"]`;
    await ctx.app.pages.showToolsHubPage({ tab: "tools" });
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('${selector}'))`), Boolean);
    await click(ctx, selector);
    await waitDialog(ctx);
}

/** Open the Publish dialog of a local toolset and choose the fixture repository. */
export async function openPublishDialog(ctx, id, slug) {
    await ctx.app.pages.showToolsHubPage({ tab: "tools" });
    const publish = `[data-name="catalog-publish-toolset-${id}"]`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('${publish}'))`), Boolean);
    await click(ctx, publish);
    await waitDialog(ctx);
    // Always choose the fixture repository: other sources in the profile must not receive the toolset.
    await click(ctx, '[data-name="catalog-publish-toolset-source"]');
    await click(ctx, `[role="option"]:has-text(${JSON.stringify(slug)})`);
    await ctx.waitFor((active) => screen(active, "() => document.querySelector('[data-name=\"catalog-publish-toolset-source\"] input')?.value ?? ''"),
        (value) => value.includes(slug), { dialog: true });
    await waitDialog(ctx);
    await ctx.call("window.screen.type", ['[data-name="catalog-publish-toolset-version"] input', "1.0.0"], { dialog: true });
}

/** A local toolset published as 1.0.0 to its own fixture repository, through the Tools tab. */
export async function withPublishedToolset(ctx, run, options = {}) {
    const slug = `us2474-${randomUUID()}`;
    const id = `fixture-${randomUUID().slice(0, 8)}`;
    const parent = ctx.fixture(`us2474/${slug}`);
    const root = path.join(parent, id);
    const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }) });
    let source;
    try {
        const config = path.join(path.dirname(ctx.fixture(".")), "test-gitconfig");
        git(["config", "--file", config, "user.name", "Catalog Fixture"]);
        git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
        await ctx.app.fs.mkdir(parent);
        await ctx.app.fs.mkdir(root);
        await ctx.app.fs.write(path.join(root, "tools-manifest.json"), JSON.stringify({ schemaVersion: 1, name: id, tools: [{ name: "fixture", description: "Synthetic release fixture", command: "node fixture.js" }] }, null, 2));
        await ctx.app.fs.write(path.join(root, "fixture.js"), "process.stdout.write('fixture');\n");
        await ctx.call("tools.createToolset", [id, parent], { dialog: true });
        await ctx.waitFor((active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => ""), (title) => title === "Register this toolset?");
        await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
        source = await addSourceThroughSettings(ctx, slug, slug);

        for (const [relative, content] of Object.entries(options.files ?? {})) await ctx.app.fs.write(path.join(root, relative), content);
        await options.beforePublish?.(root);
        await openPublishDialog(ctx, id, slug);
        const published = await submit(ctx, "publish");
        ctx.expect(published.error).toBe("");
        ctx.expect(published.outcome).toContain("Completed successfully.");
        await closeDialog(ctx);

        const data = path.dirname(path.dirname(path.dirname(repoPathFor(ctx, source.key))));
        const readRecord = async () => JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
        await run({ id, root, remote, source, readRecord, tag: `tools/${id}/v1.0.1`, rev: (ref) => git(["--git-dir", remote.bare, "rev-parse", ref]) });
    } finally {
        await closeDialog(ctx).catch(() => undefined);
        if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
        await removeFixture(slug).catch(() => undefined);
        try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The fixture may not have registered. */ }
        try { await ctx.app.fs.removeDir(parent, true); } catch { /* Fixture cleanup. */ }
    }
}

/** A toolset installed as 1.0.0 from its own fixture repository: the cheaper state for a release test. */
export async function withInstalledToolset(ctx, run, options = {}) {
    const slug = `us2474-${randomUUID()}`;
    const id = `fixture-${randomUUID().slice(0, 8)}`;
    const files = {
        "tools-manifest.json": JSON.stringify({ schemaVersion: 1, name: id, version: "1.0.0", tools: [{ name: "fixture", description: "Synthetic release fixture", command: "node fixture.js" }] }, null, 2),
        "fixture.js": "process.stdout.write('fixture');\n",
        ...options.files,
    };
    let source;
    let root;
    try {
        const remote = await createRemote(slug, {
            "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] }),
            ...Object.fromEntries(Object.entries(files).map(([name, text]) => [`tools/${id}/${name}`, text])),
        }, [`tools/${id}/v1.0.0`]);
        setTestGitIdentity(ctx);
        source = await addSourceThroughSettings(ctx, slug, slug);
        await ctx.call("tools.catalog.refresh", []);
        await confirmedCall(ctx, "tools.catalog.install", [id], "Install toolset?", "Install…");

        const data = path.dirname(path.dirname(path.dirname(repoPathFor(ctx, source.key))));
        const readRecord = async () => JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((record) => record.id === id);
        root = (await ctx.waitFor(() => readRecord().catch(() => undefined), (record) => Boolean(record?.root), { timeout: 60000, message: `the record of ${id}` })).root;
        await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id.startsWith(`${id}/`)), { timeout: 30000 });
        await run({ id, root, remote, source, readRecord, tag: `tools/${id}/v1.0.1`, rev: (ref) => git(["--git-dir", remote.bare, "rev-parse", ref]) });
    } finally {
        await closeDialog(ctx).catch(() => undefined);
        if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
        await removeFixture(slug).catch(() => undefined);
        if (root) {
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The install may not have registered. */ }
            await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => undefined);
        }
    }
}

export const fileRows = async (ctx) => (await readPublishReview(ctx, FILE_ROWS)).map((row) => row.path);
export const changedRows = (ctx) => screen(ctx, `() => Array.from(document.querySelectorAll('[data-name="catalog-toolset-changed-row"]'))
    .map((row) => ({ change: row.dataset.change, text: row.textContent }))`);
export const errorOf = (ctx) => screen(ctx, "() => document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? ''");
export const versionValue = (ctx) => screen(ctx, "() => document.querySelector('[data-name=\"catalog-release-toolset-version\"] input')?.value ?? ''");

/** The file mode of `file` in the bare repository at `ref`. */
export const modeIn = (bare, ref, file) => git(["--git-dir", bare, "ls-tree", ref, "--", file]).split(/\s+/)[0];
export const tagRefs = (bare) => git(["--git-dir", bare, "for-each-ref", "--format=%(refname)", "refs/tags"]);

/** Somebody else marks a repository file executable. */
export async function makeExecutableRemotely(remote, file) {
    return pushRemoteChange(remote, "mark executable", async (work) => {
        await chmod(path.join(work, file), 0o755);
        git(["-C", work, "update-index", "--chmod=+x", file]);
    });
}

export async function typeVersion(ctx, version) {
    await ctx.call("window.screen.type", ['[data-name="catalog-release-toolset-version"] input', version], { dialog: true });
    await ctx.waitFor(() => versionValue(ctx), (value) => value === version, { dialog: true });
}

export async function releaseDone(ctx) {
    const released = await submit(ctx, "release");
    ctx.expect(released.error).toBe("");
    ctx.expect(released.outcome).toContain("Completed successfully.");
}
