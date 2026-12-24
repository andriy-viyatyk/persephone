import { randomUUID } from "node:crypto";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../helpers/git-catalog.mjs";
import {
    answerDialog, closePublishDialog, confirmedCall, createLocalToolset, dataPath, installedPins, publishItem, pushToRemote,
    readRecords, registerToolset, releaseItem, setTestGitIdentity, toolsetCatalog, toolsetFiles, waitRecord,
} from "../../helpers/catalog-items.mjs";

const RECORDS = "installedToolsets.json";
const newId = (label) => `us2472-${label}-${randomUUID().slice(0, 8)}`;

async function installToolset(ctx, id, options) {
    await confirmedCall(ctx, "tools.catalog.install", options ? [id, options] : [id], "Install toolset?", "Install…");
    await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === `${id}/fixture`));
}

async function removeToolset(ctx, id) {
    await confirmedCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
    await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false);
}

/** A path as it may be spelled in a message or a file: one kind of separator, one case. */
const spelled = (value) => value.replaceAll("\\", "/").toLowerCase();

async function dialogMessage(ctx, title) {
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (value) => value === title, { dialog: true });
    return ctx.callText("dialogs[0].message", undefined, { dialog: true });
}

async function trustedLines(ctx) {
    return (await readFile(path.join(dataPath(ctx), "trustedTools.txt"), "utf8")).split(/\r?\n/).map(spelled);
}

/** Put a catalog-installable toolset into an existing fixture catalog, keeping the entries already there. */
async function addRelease(remote, id, version) {
    git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
    const catalog = JSON.parse(git(["-C", remote.work, "show", "HEAD:tools-catalog.json"]));
    if (!catalog.toolsets.some((entry) => entry.id === id)) catalog.toolsets.push({ id, path: `tools/${id}` });
    return pushToRemote(remote, { "tools-catalog.json": JSON.stringify(catalog), ...toolsetFiles(id, version) }, `tools/${id}/v${version}`);
}

async function dropSource(ctx, key) {
    await removeSourceThroughSettings(ctx, key);
    ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="repositories-source-${key}"]'))`)).toBe(false);
}

/** Move a registered toolset to `parent`, keeping the file content byte for byte. */
async function moveToolset(ctx, id, root, parent) {
    await cp(root, path.join(parent, id), { recursive: true });
    await ctx.call("tools.unregisterToolset", [root]);
    await rm(root, { recursive: true, force: true });
    return registerToolset(ctx, id, parent);
}

export default [
    test("US-2544 a toolset published in place keeps its folder when removed and the toolset catalog keeps working", async (ctx) => {
        const id = newId("inplace"); const other = newId("other"); const slug = id;
        const parent = ctx.fixture(`us2472/${slug}`);
        let source;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            source = await addSourceThroughSettings(ctx, slug, slug);
            const root = await createLocalToolset(ctx, id, parent);
            const published = await publishItem(ctx, "toolset", id, slug);
            ctx.expect(published.error).toBe("");
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === root);

            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-remove-${id}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="catalog-toolset-remove-${id}"]`], { dialog: true });
            const message = await dialogMessage(ctx, "Remove toolset?");
            ctx.expect(spelled(message)).toContain(spelled(root));
            ctx.expect(message).toContain("stays");
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false, { timeout: 15000 });
            ctx.expect(await installedPins(ctx, source.key)).toBe("");
            await ctx.waitFor(() => trustedLines(ctx), (lines) => !lines.includes(spelled(root)));
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "fixture.js"))).toBe(true);

            await addRelease(remote, other, "1.0.0");
            await ctx.call("tools.catalog.refresh", []);
            await installToolset(ctx, other);
            await removeToolset(ctx, other);
            await dropSource(ctx, source.key);
            source = undefined;
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closePublishDialog(ctx);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(parent, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2472 publish works again from a new folder after the repository was re-added and after the old folder was deleted by hand", async (ctx) => {
        const id = newId("moved"); const other = newId("other"); const slug = id;
        const base = ctx.fixture(`us2472/${slug}`);
        const roots = [];
        let source; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            source = await addSourceThroughSettings(ctx, slug, slug);
            roots.push(await createLocalToolset(ctx, id, path.join(base, "first")));
            ctx.expect((await publishItem(ctx, "toolset", id, slug)).error).toBe("");

            await dropSource(ctx, source.key);
            source = await addSourceThroughSettings(ctx, slug, slug);
            roots.push(await moveToolset(ctx, id, roots[0], path.join(base, "second")));
            ctx.expect((await publishItem(ctx, "toolset", id, slug)).error).toBe("");
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === roots[1]);

            // Keep a copy, delete the recorded folder outside the app, and use the catalog functions.
            const saved = path.join(base, "saved");
            await cp(roots[1], saved, { recursive: true });
            await rm(roots[1], { recursive: true, force: true });
            await addRelease(remote, other, "1.0.0");
            await ctx.call("tools.catalog.refresh", []);
            await installToolset(ctx, other);
            installed = true;
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false, { timeout: 15000 });
            await addRelease(remote, other, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            await confirmedCall(ctx, "tools.catalog.update", [other], "Update toolset?", "Update…");
            await waitRecord(ctx, RECORDS, other, (record) => record?.version === "1.1.0");

            await cp(saved, roots[1], { recursive: true });
            roots.push(await moveToolset(ctx, id, roots[1], path.join(base, "third")));
            ctx.expect((await publishItem(ctx, "toolset", id, slug)).error).toBe("");
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === roots[2]);
        } finally {
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, other); } catch { /* profile cleanup */ }
            for (const root of roots) try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* not registered */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(base, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2472 a toolset installed from a catalog can be edited and released", async (ctx) => {
        const id = newId("release"); const slug = id;
        let source; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            await addRelease(remote, id, "1.0.0");
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            const root = path.join(dataPath(ctx), "tools", id);
            await ctx.app.fs.write(path.join(root, "fixture.js"), "process.stdout.write('edited after install');\n");

            const released = await releaseItem(ctx, "toolset", id, "1.0.1");
            ctx.expect(released.error).toBe("");
            ctx.expect(released.outcome).toContain("Completed successfully.");
            const tag = `tools/${id}/v1.0.1`;
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:tools/${id}/fixture.js`])).toContain("edited after install");
            const commit = git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${tag}^{}`]);
            const record = await waitRecord(ctx, RECORDS, id, (value) => value?.version === "1.0.1");
            ctx.expect(record).toMatchObject({ root, ref: { kind: "release", tag }, commit });
        } finally {
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2472 installing from one repository does not fetch another one", async (ctx) => {
        const id = newId("one"); const later = newId("later"); const slug = id; const otherSlug = `${id}-second`;
        let source; let otherSource; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            await addRelease(remote, id, "1.0.0");
            const otherRemote = await createRemote(otherSlug, { "tools-catalog.json": toolsetCatalog() });
            source = await addSourceThroughSettings(ctx, slug, slug);
            otherSource = await addSourceThroughSettings(ctx, otherSlug, otherSlug);
            await ctx.call("tools.catalog.search", []);
            // A tag pushed after the session cache was filled reaches the second clone only through a new fetch.
            await addRelease(otherRemote, later, "1.0.0");
            await installToolset(ctx, id, { sourceKey: source.key });
            installed = true;
            ctx.expect(git(["--git-dir", repoPathFor(ctx, otherSource.key), "for-each-ref", "--format=%(refname)", "refs/tags/"])).not.toContain(later);
        } finally {
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (otherSource) await removeSourceThroughSettings(ctx, otherSource.key);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await removeFixture(otherSlug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2544 a record written by an older version keeps a published folder and still deletes an installed one", async (ctx) => {
        const id = newId("oldpub"); const other = newId("oldinst"); const slug = id;
        const parent = ctx.fixture(`us2472/${slug}`);
        let source; let root; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            source = await addSourceThroughSettings(ctx, slug, slug);
            root = await createLocalToolset(ctx, id, parent);
            ctx.expect((await publishItem(ctx, "toolset", id, slug)).error).toBe("");
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === root);
            await addRelease(remote, other, "1.0.0");
            await ctx.call("tools.catalog.refresh", []);
            await installToolset(ctx, other);
            installed = true;

            const records = await readRecords(ctx, RECORDS);
            const older = records.map((record) => {
                if (record.id !== id && record.id !== other) return record;
                const { origin, ...rest } = record;
                return rest;
            });
            await writeFile(path.join(dataPath(ctx), RECORDS), JSON.stringify(older, null, 2), "utf8");
            await ctx.restartApp();
            await ctx.app.pages.showToolsHubPage({ tab: "tools" }); // the app reads the records
            await waitRecord(ctx, RECORDS, id, (record) => record?.origin === "published");

            await confirmedCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Remove");
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false, { timeout: 15000 });
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);

            const installedRoot = path.join(dataPath(ctx), "tools", other);
            await removeToolset(ctx, other);
            installed = false;
            await ctx.waitFor((active) => active.app.fs.exists(installedRoot), (exists) => exists === false);
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, other); } catch { /* profile cleanup */ }
            if (root) try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* not registered */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(parent, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2472 a record with the old tag format loads and an unknown entry stays in the file", async (ctx) => {
        const id = newId("format"); const slug = id;
        const unknown = { kind: "toolset", id: "us2472-from-a-newer-version", format: 2 };
        let source; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            await addRelease(remote, id, "1.0.0");
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            const records = await readRecords(ctx, RECORDS);
            const old = records.map((record) => {
                if (record.id !== id) return record;
                const { ref, ...rest } = record;
                return { ...rest, tag: ref.tag };
            });
            await writeFile(path.join(dataPath(ctx), RECORDS), JSON.stringify([...old, unknown], null, 2), "utf8");
            await ctx.restartApp();

            await addRelease(remote, id, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            await confirmedCall(ctx, "tools.catalog.update", [id], "Update toolset?", "Update…");
            const updated = await waitRecord(ctx, RECORDS, id, (record) => record?.version === "1.1.0");
            ctx.expect(updated.ref).toEqual({ kind: "release", tag: `tools/${id}/v1.1.0` });
            ctx.expect((await readRecords(ctx, RECORDS)).find((record) => record.id === unknown.id)).toEqual(unknown);
            await removeToolset(ctx, id);
            installed = false;
            ctx.expect((await readRecords(ctx, RECORDS)).find((record) => record.id === unknown.id)).toEqual(unknown);
        } finally {
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            const rest = (await readRecords(ctx, RECORDS)).filter((record) => record.id !== unknown.id);
            await writeFile(path.join(dataPath(ctx), RECORDS), JSON.stringify(rest, null, 2), "utf8");
            await ctx.restartApp();
        }
    }, { requires: ["launch", "git"] }),
];
