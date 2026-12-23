import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../helpers/git-catalog.mjs";

const DIALOG = '[data-name="catalog-publish-dialog"]';
const inDialog = (name) => `${DIALOG} [data-name="${name}"]`;

const screen = (ctx, code) => ctx.call("window.screen.evaluate", [code], { dialog: true });
const click = (ctx, selector) => ctx.call("window.screen.click", [selector], { dialog: true });

async function waitDialog(ctx) {
    await ctx.waitFor((active) => screen(active, `() => document.querySelector('${DIALOG}')?.textContent ?? ''`),
        (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true });
}

async function submit(ctx, action) {
    await click(ctx, inDialog(`catalog-${action}-toolset`));
    return ctx.waitFor((active) => screen(active, "() => ({ outcome: document.querySelector('[data-name=\"catalog-publish-outcome\"]')?.textContent ?? '', error: document.querySelector('[data-name=\"catalog-publish-error\"]')?.textContent ?? '' })"),
        (value) => Boolean(value.outcome.trim() || value.error.trim()), { timeout: 30000, dialog: true });
}

async function closeDialog(ctx) {
    if (!await screen(ctx, `() => Boolean(document.querySelector('${DIALOG}'))`)) return;
    await ctx.waitFor((active) => screen(active, `() => document.querySelector('${inDialog("catalog-publish-cancel")}')?.disabled !== true`), Boolean, { dialog: true });
    await click(ctx, inDialog("catalog-publish-cancel"));
}

async function openRelease(ctx, id) {
    const selector = `[data-name="catalog-toolset-release-${id}"]`;
    await ctx.app.pages.showToolsHubPage({ tab: "tools" });
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('${selector}'))`), Boolean);
    await click(ctx, selector);
    await waitDialog(ctx);
}

/** A local toolset published as 1.0.0 to its own fixture repository, through the Tools tab. */
async function withPublishedToolset(ctx, run) {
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

export default [
    test("the Release dialog of a toolset has a notes field, no repository list, and writes the notes to the tag", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote, tag }) => {
            const notes = "Synthetic release notes.";
            await ctx.app.fs.write(path.join(root, "added.txt"), "A new file for the release.\n");
            await openRelease(ctx, id);
            ctx.expect(await screen(ctx, "() => Boolean(document.querySelector('[data-name=\"catalog-publish-toolset-source\"]'))")).toBe(false);
            const field = '[data-name="catalog-toolset-release-notes"]';
            ctx.expect(await screen(ctx, `() => document.querySelector('${field}')?.dataset.placeholder ?? ''`)).toBe("Release notes (optional)");
            ctx.expect(await screen(ctx, `() => document.querySelector('${DIALOG}').textContent`)).toContain("Review untracked files (");
            // Key by key, as a person types: the text must not move the cursor between characters.
            await ctx.call("window.screen.type", [field, notes, { slowly: true }], { dialog: true });
            ctx.expect(await screen(ctx, `() => document.querySelector('${field}').textContent`)).toBe(notes);
            const released = await submit(ctx, "release");
            ctx.expect(released.error).toBe("");
            ctx.expect(released.outcome).toContain("Completed successfully.");
            ctx.expect(git(["--git-dir", remote.bare, "for-each-ref", "--format=%(contents)", `refs/tags/${tag}`])).toBe(notes);
        });
    }, { requires: ["launch", "git"] }),

    test("Release again after a pushed release could not be linked finds its own tag", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, remote, source, readRecord, tag, rev }) => {
            // A held lock on the installed pin makes the link step fail after the push has landed.
            const repo = repoPathFor(ctx, source.key);
            const pin = (await readRefs(repo)).find((ref) => ref.startsWith("refs/persephone/installed/"));
            const lock = path.join(repo, `${pin}.lock`);
            await mkdir(path.dirname(lock), { recursive: true });
            await writeFile(lock, "");
            try {
                await openRelease(ctx, id);
                const failed = await submit(ctx, "release");
                ctx.expect(failed.error).toContain("could not be linked");
                await closeDialog(ctx);
            } finally {
                await rm(lock, { force: true });
            }
            const releaseCommit = rev(`refs/tags/${tag}^{}`);
            ctx.expect(rev("refs/heads/main")).toBe(releaseCommit);

            // Somebody else pushes to the same branch before the retry.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, "catalog-note.txt"), "Synthetic unrelated commit.\n", "utf8");
            git(["-C", remote.work, "add", "catalog-note.txt"]);
            git(["-C", remote.work, "commit", "-m", "unrelated commit"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const tip = rev("refs/heads/main");

            await openRelease(ctx, id);
            const retried = await submit(ctx, "release");
            ctx.expect(retried.error).toBe("");
            ctx.expect(retried.outcome).toContain("Completed successfully.");
            ctx.expect(rev("refs/heads/main")).toBe(tip);
            ctx.expect(rev(`refs/tags/${tag}^{}`)).toBe(releaseCommit);
            const record = await readRecord();
            ctx.expect(record.ref).toEqual({ kind: "release", tag });
            ctx.expect(record.version).toBe("1.0.1");
            ctx.expect(record.commit).toBe(releaseCommit);
        });
    }, { requires: ["launch", "git"] }),
];
