import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { isWindows } from "../../../../../src/shared/platform.ts";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../../helpers/git-catalog.mjs";
import { closePublishDialog, confirmedCall, createLocalToolset, dataPath, installedPins, publishItem, pushToRemote,
    readRecords, registerToolset, releaseItem, setTestGitIdentity, toolsetCatalog, toolsetFiles, toolsetManifest, waitRecord,
} from "../../../helpers/catalog-items.mjs";
import { assertFixtureJunction, hubAction, hubOutcome, makeJunction, removeJunction } from "../../../helpers/linked-items.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";

const RECORDS = "installedToolsets.json";
const newId = (label) => `us2472-${label}-${randomUUID().slice(0, 8)}`;

async function installToolset(ctx, id, options) {
    await confirmedCall(ctx, "tools.catalog.install", options ? [id, options] : [id], "Install toolset?", "Install…");
    await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === `${id}/fixture`), { timeout: 30000 });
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

/** Move the toolset to packages/<id> in its repository and release `version` from there; returns the tagged commit. */
async function moveInRepository(remote, id, version) {
    git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
    await mkdir(path.join(remote.work, "packages"), { recursive: true });
    git(["-C", remote.work, "mv", `tools/${id}`, `packages/${id}`]);
    return pushToRemote(remote, {
        "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `packages/${id}` }] }),
        [`packages/${id}/tools-manifest.json`]: toolsetManifest(id, version),
        [`packages/${id}/fixture.js`]: `process.stdout.write('fixture ${version}');\n`,
    }, `tools/${id}/v${version}`);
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

    test("US-2618 an update does not write through a junction inside the item", async (ctx) => {
        const id = newId("inner"); const slug = id;
        const base = ctx.fixture(`us2618/${slug}`);
        const root = path.join(dataPath(ctx), "tools", id);
        const lib = path.join(root, "lib"); const extra = path.join(root, "extra");
        const outside = path.join(base, "outside"); const outside2 = path.join(base, "outside2");
        let source; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, { ...toolsetFiles(id, "1.0.0"), [`tools/${id}/lib/a.js`]: "// lib 1.0.0\n" }, `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            const original = await readFile(path.join(lib, "a.js"), "utf8");
            await mkdir(base, { recursive: true });
            await cp(lib, outside, { recursive: true });
            await writeFile(path.join(outside, "mine.txt"), "the user's own file", "utf8");
            await rm(lib, { recursive: true, force: true });
            makeJunction(ctx, outside, lib);
            await pushToRemote(remote, { ...toolsetFiles(id, "1.1.0"), [`tools/${id}/lib/a.js`]: "// lib 1.1.0\n" }, `tools/${id}/v1.1.0`);
            await ctx.call("tools.catalog.refresh", []);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            const version = async () => (await readRecords(ctx, RECORDS)).find((record) => record.id === id)?.version;

            assertFixtureJunction(ctx, lib);
            await hubAction(ctx, `[data-name="catalog-toolset-update-${id}"]`, "Update toolset?", "Update…");
            const refused = await hubOutcome(ctx, async () => await version() === "1.1.0");
            ctx.expect(await readFile(path.join(outside, "a.js"), "utf8")).toBe(original);
            ctx.expect(await readFile(path.join(outside, "mine.txt"), "utf8")).toBe("the user's own file");
            // Git for Windows follows the junction. Elsewhere Git itself sees that the folder was replaced.
            ctx.expect(refused.toast).toContain(isWindows ? "is a link" : "local changes");
            if (isWindows) ctx.expect(refused.toast).toContain("lib");
            ctx.expect(await version()).toBe("1.0.0");

            removeJunction(lib);
            await mkdir(lib);
            await writeFile(path.join(lib, "a.js"), original, "utf8");
            await hubAction(ctx, `[data-name="catalog-toolset-update-${id}"]`, "Update toolset?", "Update…");
            await waitRecord(ctx, RECORDS, id, (record) => record?.version === "1.1.0");
            ctx.expect(await readFile(path.join(lib, "a.js"), "utf8")).toContain("1.1.0");

            await mkdir(outside2, { recursive: true });
            await writeFile(path.join(outside2, "keep.txt"), "kept", "utf8");
            makeJunction(ctx, outside2, extra);
            assertFixtureJunction(ctx, extra);
            await removeToolset(ctx, id);
            installed = false;
            await ctx.waitFor((active) => active.app.fs.exists(root), (exists) => exists === false);
            ctx.expect(await readFile(path.join(outside2, "keep.txt"), "utf8")).toBe("kept");
        } finally {
            removeJunction(lib); removeJunction(extra);
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(base, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 a release refuses a linked folder", async (ctx) => {
        const id = newId("linkrel"); const slug = id;
        const base = ctx.fixture(`us2618/${slug}`);
        const lib = path.join(dataPath(ctx), "tools", id, "lib");
        let source; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, { ...toolsetFiles(id, "1.0.0"), [`tools/${id}/lib/a.js`]: "// lib 1.0.0\n" }, `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            const empty = path.join(base, "empty");
            await mkdir(empty, { recursive: true });
            await rm(lib, { recursive: true, force: true });
            makeJunction(ctx, empty, lib);
            const refs = () => git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname) %(objectname)"]);
            const before = refs();

            assertFixtureJunction(ctx, lib);
            const released = await releaseItem(ctx, "toolset", id, "1.1.0");
            ctx.expect(refs()).toBe(before);
            ctx.expect(released.error).toContain("lib");
            ctx.expect(released.error).toContain("is a link");
        } finally {
            removeJunction(lib);
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(base, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 a toolset moved in its repository is updated", async (ctx) => {
        const id = newId("mvupd"); const slug = id;
        let source; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, toolsetFiles(id, "1.0.0"), `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            const commit = await moveInRepository(remote, id, "2.0.0");
            await ctx.call("tools.catalog.refresh", []);
            await confirmedCall(ctx, "tools.catalog.update", [id], "Update toolset?", "Update…");
            const record = await waitRecord(ctx, RECORDS, id, (value) => value?.version === "2.0.0");
            ctx.expect(record).toMatchObject({ path: `packages/${id}`, commit });
            const root = path.join(dataPath(ctx), "tools", id);
            ctx.expect(await readFile(path.join(root, "fixture.js"), "utf8")).toContain("2.0.0");

            const released = await releaseItem(ctx, "toolset", id, "2.0.1");
            ctx.expect(released.error).toBe("");
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/tools/${id}/v2.0.1:packages/${id}/tools-manifest.json`])).toContain("2.0.1");
        } finally {
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 an update to a moved path that stopped halfway is finished", async (ctx) => {
        const id = newId("halfway"); const slug = id;
        const recordsFile = path.join(dataPath(ctx), RECORDS);
        const script = path.join(dataPath(ctx), "tools", id, "fixture.js");
        const update = `[data-name="catalog-toolset-update-${id}"]`;
        let source; let installed = false; let release;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, toolsetFiles(id, "1.0.0"), `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            await moveInRepository(remote, id, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            const stored = async () => (await readRecords(ctx, RECORDS)).find((record) => record.id === id);
            const old = await readFile(recordsFile, "utf8");
            const before = await stored();

            release = await lockFile(recordsFile, "Read");
            await hubAction(ctx, update, "Update toolset?", "Update…");
            const failed = await hubOutcome(ctx);
            ctx.expect(failed.toast).not.toContain("Rollback failed");
            await release(); release = undefined;
            ctx.expect(await readFile(script, "utf8")).toContain("1.0.0");
            ctx.expect(await stored()).toEqual(before);

            await hubAction(ctx, update, "Update toolset?", "Update…");
            await waitRecord(ctx, RECORDS, id, (record) => record?.version === "1.1.0");
            // What a crash after the files and the pin, before the record, leaves.
            await writeFile(recordsFile, old, "utf8");
            await ctx.restartApp();
            await ctx.call("tools.catalog.refresh", []);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            await hubAction(ctx, update, "Update toolset?", "Update…");
            const outcome = await hubOutcome(ctx, async () => (await stored())?.version === "1.1.0");
            ctx.expect(outcome.toast).toBe("");
            ctx.expect(await stored()).toMatchObject({ version: "1.1.0", path: `packages/${id}` });
            ctx.expect(await readFile(script, "utf8")).toContain("1.1.0");
            // A further update is refused on local changes, so it also shows that the status is clean.
            await pushToRemote(remote, { [`packages/${id}/tools-manifest.json`]: toolsetManifest(id, "1.2.0") }, `tools/${id}/v1.2.0`);
            await ctx.call("tools.catalog.refresh", []);
            await confirmedCall(ctx, "tools.catalog.update", [id], "Update toolset?", "Update…");
            await waitRecord(ctx, RECORDS, id, (record) => record?.version === "1.2.0");
        } finally {
            if (release) await release();
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2618 a release of a moved item is refused before the push", async (ctx) => {
        const id = newId("mvrel"); const slug = id;
        let source; let installed = false;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, toolsetFiles(id, "1.0.0"), `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            installed = true;
            // The repository moved the item; the old folder is still there.
            await pushToRemote(remote, {
                "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `packages/${id}` }] }),
                [`packages/${id}/tools-manifest.json`]: toolsetManifest(id, "1.0.0"),
                [`packages/${id}/fixture.js`]: "process.stdout.write('fixture 1.0.0');\n",
            });
            const refs = () => git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname) %(objectname)"]);
            const before = refs();
            const released = await releaseItem(ctx, "toolset", id, "1.1.0");
            ctx.expect(refs()).toBe(before);
            ctx.expect(released.error).toContain(`packages/${id}`);
        } finally {
            await closePublishDialog(ctx);
            if (installed) try { await removeToolset(ctx, id); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 a toolset is published from a folder behind a junction", async (ctx) => {
        const id = newId("behind"); const slug = id;
        const base = ctx.fixture(`us2618/${slug}`);
        const real = path.join(base, "real"); const link = path.join(base, "linked");
        let source; let root;
        try {
            setTestGitIdentity(ctx);
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog() });
            source = await addSourceThroughSettings(ctx, slug, slug);
            await mkdir(real, { recursive: true });
            makeJunction(ctx, real, link);
            root = await createLocalToolset(ctx, id, link);
            assertFixtureJunction(ctx, link);
            const published = await publishItem(ctx, "toolset", id, slug);
            ctx.expect(published.error).toBe("");
            await waitRecord(ctx, RECORDS, id, (record) => record?.root === root);
            ctx.expect(git(["--git-dir", remote.bare, "show", `main:tools/${id}/fixture.js`])).toContain("fixture 1.0.0");
        } finally {
            await closePublishDialog(ctx);
            if (root) try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* not registered */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            removeJunction(link);
            await rm(base, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2618 a record that points to a user's folder does not delete it", async (ctx) => {
        const id = newId("edited"); const slug = id;
        const base = ctx.fixture(`us2618/${slug}`);
        const userRoot = path.join(base, id);
        const installedRoot = path.join(dataPath(ctx), "tools", id);
        let source;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": toolsetCatalog(id) });
            await pushToRemote(remote, toolsetFiles(id, "1.0.0"), `tools/${id}/v1.0.0`);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.search", []);
            await installToolset(ctx, id);
            await mkdir(userRoot, { recursive: true });
            await writeFile(path.join(userRoot, "mine.txt"), "the user's own file", "utf8");
            const records = await readRecords(ctx, RECORDS);
            await writeFile(path.join(dataPath(ctx), RECORDS),
                JSON.stringify(records.map((record) => record.id === id ? { ...record, root: userRoot } : record), null, 2), "utf8");
            await ctx.restartApp();

            const pending = await ctx.call("tools.catalog.uninstall", [id], { dialog: true });
            ctx.expect(pending?.pending).toBe(true);
            const message = await dialogMessage(ctx, "Remove toolset?");
            const buttons = await ctx.call("dialogs[0].buttons", undefined, { dialog: true });
            await ctx.call("dialogs[0].click", [buttons.find((button) => button !== "Cancel")], { dialog: true });
            await ctx.waitFor(async () => (await readRecords(ctx, RECORDS)).some((record) => record.id === id), (present) => present === false, { timeout: 30000 });
            ctx.expect(await ctx.app.fs.exists(path.join(userRoot, "mine.txt"))).toBe(true);
            ctx.expect(message).toContain("stays");
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            try { await ctx.call("tools.unregisterToolset", [installedRoot]); } catch { /* not registered */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(base, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),
];
