import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor, sourceUrl } from "../../../helpers/git-catalog.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";
import { answeredCall, holdManifest, holdScript, processGone, waitStarted } from "../../helpers.mjs";

const INSTALL = "Install…";
const echo = 'let input="";process.stdin.setEncoding("utf8");process.stdin.on("data",chunk=>input+=chunk);process.stdin.on("end",()=>{const args=JSON.parse(input||"{}");process.stdout.write("##PERSEPHONE_RESULT##"+JSON.stringify({received:args})+"\\n")});';
const idFor = () => "us2419-" + randomUUID().slice(0, 10);
const manifest = (id, version, tools = [{ name: "echo", description: "Echo input", command: "node echo.js", env: ["TOKEN"] }]) => JSON.stringify({ schemaVersion: 1, name: id, version, description: "Echo fixture", tools });
async function waitDialog(ctx, title) {
    await ctx.waitFor(async (active) => { try { return await active.callText("dialogs[0].title", undefined, { dialog: true }); } catch { return undefined; } }, (value) => value === title);
}
async function confirmed(ctx, member, args, title, answer) {
    const pending = await ctx.call(member, args, { dialog: true }); ctx.expect(pending?.pending).toBe(true);
    await waitDialog(ctx, title); await ctx.call("dialogs[0].click", [answer], { dialog: true });
}
async function pushRelease(remote, id, version, tools, trackedEnv = false) {
    const folder = path.join(remote.work, "tools", id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "tools-manifest.json"), manifest(id, version, tools), "utf8");
    await writeFile(path.join(folder, "echo.js"), echo, "utf8");
    if (trackedEnv) await writeFile(path.join(folder, ".ENV"), "TOKEN=published-secret\n", "utf8");
    git(["-C", remote.work, "add", "--all"]); git(["-C", remote.work, "commit", "-m", "toolset " + version]);
    const tag = "tools/" + id + "/v" + version; const commit = git(["-C", remote.work, "rev-parse", "HEAD"]);
    git(["-C", remote.work, "tag", tag]); git(["-C", remote.work, "push", "origin", "main"]); git(["-C", remote.work, "push", "origin", tag]);
    return { tag, commit };
}
function dataPath(ctx, sourceKey) { return path.dirname(path.dirname(path.dirname(repoPathFor(ctx, sourceKey)))); }

async function createToolsetSource(ctx, slug, id) {
    const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
    const source = await addSourceThroughSettings(ctx, slug, slug);
    return { remote, source };
}
async function pushHoldRelease(remote, id) {
    const folder = path.join(remote.work, "tools", id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "tools-manifest.json"), holdManifest(id, "1.0.0"), "utf8");
    await writeFile(path.join(folder, "hold.cjs"), holdScript, "utf8");
    git(["-C", remote.work, "add", "--all"]); git(["-C", remote.work, "commit", "-m", "hold toolset"]);
    const tag = "tools/" + id + "/v1.0.0";
    git(["-C", remote.work, "tag", tag]); git(["-C", remote.work, "push", "origin", "main", tag]);
}
async function installToolset(ctx, id) {
    await ctx.call("tools.catalog.search", []);
    await confirmed(ctx, "tools.catalog.install", [id], "Install toolset?", INSTALL);
    await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id.startsWith(id + "/")), { timeout: 30000 });
}
/** What is left of an installed toolset: its folder, its record and its line. */
async function installState(data, id) {
    const root = path.join(data, "tools", id);
    const records = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8"));
    const lines = (await readFile(path.join(data, "trustedTools.txt"), "utf8")).split(/\r?\n/);
    return { folder: existsSync(root), record: records.some((item) => item.id === id), line: lines.includes(root) };
}
const nothingLeft = { folder: false, record: false, line: false };
const profileData = (ctx) => path.join(path.dirname(ctx.fixture(".")), "data");
/** Cleanup that works for every state a failed test can leave. */
async function removeInstalled(ctx, id, source, slug) {
    try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
    const root = path.join(profileData(ctx), "tools", id);
    try { await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete"); } catch { /* not installed */ }
    try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* not registered */ }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    if (source) await removeSourceThroughSettings(ctx, source.key);
    await removeFixture(slug);
}

export default [
    test("confirmed install registers and executes a toolset, persists across restart, then removes its .env", async (ctx) => {
        const id = idFor(); const slug = id; let source; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
            source = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(source.url).toBe(sourceUrl(slug));
            const folder = path.join(remote.work, "tools", id); await mkdir(folder, { recursive: true });
            await writeFile(path.join(folder, "tools-manifest.json"), manifest(id, "1.0.0"), "utf8");
            await writeFile(path.join(folder, "echo.js"), echo, "utf8");
            git(["-C", remote.work, "add", "--all"]); git(["-C", remote.work, "commit", "-m", "toolset 1.0.0"]);
            const tag = "tools/" + id + "/v1.0.0"; const commit = git(["-C", remote.work, "rev-parse", "HEAD"]);
            git(["-C", remote.work, "tag", tag]); git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            const results = await ctx.call("tools.catalog.search", []);
            ctx.expect(results.find((item) => item.sourceKey === source.key).entries[0].stable.tag).toBe(tag);
            ctx.expect(await readRefs(repoPathFor(ctx, source.key))).toContain("refs/tags/" + tag);
            const cancelled = await ctx.call("tools.catalog.install", [id], { dialog: true }); ctx.expect(cancelled?.pending).toBe(true);
            await waitDialog(ctx, "Install toolset?"); await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            const data = dataPath(ctx, source.key); const root = path.join(data, "tools", id);
            ctx.expect(await ctx.app.fs.exists(root)).toBe(false);
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).some((item) => item.id === id)).toBe(false);
            await ctx.app.fs.mkdir(root);
            let foreignFolderRejected = false;
            try { await ctx.call("tools.catalog.install", [id], { dialog: true }); } catch (error) { foreignFolderRejected = String(error).includes("already exists"); }
            ctx.expect(foreignFolderRejected).toBe(true); ctx.expect(await ctx.app.fs.listDir(root)).toEqual([]);
            await ctx.app.fs.removeDir(root, true);
            const pending = await ctx.call("tools.catalog.install", [id], { dialog: true }); ctx.expect(pending?.pending).toBe(true);
            await waitDialog(ctx, "Install toolset?");
            const text = await ctx.callText("dialogs[0].message", undefined, { dialog: true }); ctx.expect(text).toContain("echo: Echo input"); ctx.expect(text).toContain("TOKEN");
            await ctx.call("dialogs[0].click", [INSTALL], { dialog: true });
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/echo")); installed = true;
            await ctx.app.fs.write(path.join(root, ".env"), "TOKEN=private-value\n");
            ctx.expect((await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);
            const execution = await ctx.app.tools.execute(id + "/echo", { value: "fixture" });
            ctx.expect(execution.ok).toBe(true); ctx.expect(execution.result).toEqual({ received: { value: "fixture" } });
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((item) => item.id === id)).toMatchObject({ sourceKey: source.key, version: "1.0.0", ref: { kind: "release", tag }, commit });
            await ctx.restartApp();
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/echo"));
            ctx.expect(await ctx.app.fs.read(path.join(root, ".env"))).toBe("TOKEN=private-value\n");
            await ctx.call("tools.catalog.uninstall", [id], { dialog: true }); await waitDialog(ctx, "Remove toolset?");
            const question = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
            ctx.expect(question).toContain("Permanently");
            ctx.expect(question.replaceAll("\\", "/").toLowerCase()).toContain(root.replaceAll("\\", "/").toLowerCase());
            ctx.expect(question).toContain(".env");
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            ctx.expect(await ctx.app.fs.exists(root)).toBe(true);
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).some((item) => item.id === id)).toBe(true);
            ctx.expect((await readFile(path.join(data, "trustedTools.txt"), "utf8")).split(/\r?\n/)).toContain(root);
            await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
            await ctx.waitFor((active) => active.app.tools.search(""), (value) => !value.tools.some((tool) => tool.id.startsWith(id + "/")));
            installed = false;
            await ctx.waitFor(async () => JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).some((item) => item.id === id), (present) => present === false);
            ctx.expect(await ctx.app.fs.exists(root)).toBe(false);
            ctx.expect((await readFile(path.join(data, "trustedTools.txt"), "utf8")).split(/\r?\n/)).not.toContain(root);
            // The grant ends before the pin is dropped, so the toolset leaves the list while the removal still runs.
            await ctx.waitFor(async () => (await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/")), (pinned) => pinned === false);
            ctx.expect(await readdir(path.join(repoPathFor(ctx, source.key), "catalog-index"))).toEqual([]);
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            if (installed) try { await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete"); } catch { /* profile cleanup remains */ }
            if (source) { await removeSourceThroughSettings(ctx, source.key); await removeFixture(slug); }
        }
    }, { requires: ["launch", "git"] }),

    test("source removal detaches the record while preserving tool files and registration", async (ctx) => {
        const id = idFor(); const slug = id + "-source"; let source; let root; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
            source = await addSourceThroughSettings(ctx, slug, slug);
            const folder = path.join(remote.work, "tools", id); await mkdir(folder, { recursive: true });
            await writeFile(path.join(folder, "tools-manifest.json"), manifest(id, "1.0.0"), "utf8");
            await writeFile(path.join(folder, "echo.js"), echo, "utf8");
            git(["-C", remote.work, "add", "--all"]); git(["-C", remote.work, "commit", "-m", "toolset 1.0.0"]);
            const tag = "tools/" + id + "/v1.0.0"; git(["-C", remote.work, "tag", tag]); git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            await ctx.call("tools.catalog.search", []); await confirmed(ctx, "tools.catalog.install", [id], "Install toolset?", INSTALL);
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/echo"));
            installed = true; root = path.join(dataPath(ctx, source.key), "tools", id);
            await removeSourceThroughSettings(ctx, source.key); source.removed = true;
            ctx.expect(await ctx.app.fs.exists(path.join(root, "tools-manifest.json"))).toBe(true);
            ctx.expect((await ctx.app.tools.search(id)).tools.some((tool) => tool.id === id + "/echo")).toBe(true);
            const data = dataPath(ctx, source.key);
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).some((item) => item.id === id)).toBe(false);
            ctx.expect((await readFile(path.join(data, "trustedTools.txt"), "utf8")).split(/\r?\n/)).toContain(root);
        } finally {
            if (installed && root) { try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* profile cleanup */ } try { await ctx.app.fs.removeDir(root, true); } catch { /* already removed */ } }
            if (source && !source.removed) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("offers only a newer stable release, blocks tracked edits, and preserves its pin when a tag disappears", async (ctx) => {
        const id = idFor(); const slug = id + "-update"; let source; let installed = false;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
            source = await addSourceThroughSettings(ctx, slug, slug); await pushRelease(remote, id, "1.0.0");
            await ctx.call("tools.catalog.search", []); await confirmed(ctx, "tools.catalog.install", [id], "Install toolset?", INSTALL);
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/echo")); installed = true;
            const root = path.join(dataPath(ctx, source.key), "tools", id); await ctx.app.fs.write(path.join(root, ".env"), "TOKEN=keep-this\n");
            const next = await pushRelease(remote, id, "1.1.0", [
                { name: "echo", description: "Echo input", command: "node echo.js", env: ["TOKEN"] },
                { name: "extra", description: "New tool", command: "node echo.js", env: ["NEW_KEY"] },
            ]);
            await ctx.call("tools.catalog.refresh", []);
            const original = await ctx.app.fs.read(path.join(root, "echo.js"));
            await ctx.app.fs.write(path.join(root, "echo.js"), original + "\n// tracked edit");
            let blocked = false;
            try { await ctx.call("tools.catalog.update", [id], { dialog: true }); } catch (error) { blocked = String(error).toLowerCase().includes("local changes"); }
            ctx.expect(blocked).toBe(true);
            await ctx.app.fs.write(path.join(root, "echo.js"), original);
            const pending = await ctx.call("tools.catalog.update", [id], { dialog: true }); ctx.expect(pending?.pending).toBe(true);
            await waitDialog(ctx, "Update toolset?");
            const message = await ctx.callText("dialogs[0].message", undefined, { dialog: true }); ctx.expect(message).toContain("extra: New tool"); ctx.expect(message).toContain("NEW_KEY");
            await ctx.call("dialogs[0].click", ["Update…"], { dialog: true });
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/extra"), { timeout: 30000 });
            ctx.expect(await ctx.app.fs.read(path.join(root, ".env"))).toBe("TOKEN=keep-this\n");
            const data = dataPath(ctx, source.key);
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((item) => item.id === id).version).toBe("1.1.0");
            ctx.expect(await readRefs(repoPathFor(ctx, source.key))).toContain("refs/tags/" + next.tag);
            git(["-C", remote.work, "tag", "-d", next.tag]); git(["-C", remote.work, "push", "origin", ":refs/tags/" + next.tag]);
            const refreshed = await ctx.call("tools.catalog.refresh", []);
            ctx.expect(refreshed.find((item) => item.sourceKey === source.key).entries[0].stable.version).toBe("1.0.0");
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((item) => item.id === id).version).toBe("1.1.0");
            ctx.expect((await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);
        } finally {
            if (installed && source) try { await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete"); } catch { /* profile cleanup */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("refuses a release tree that tracks the root .env", async (ctx) => {
        const id = idFor(); const slug = id + "-tracked-env"; let source;
        try {
            const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
            source = await addSourceThroughSettings(ctx, slug, slug);
            const release = await pushRelease(remote, id, "1.0.0", undefined, true);
            await ctx.call("tools.catalog.search", []);
            const pending = await ctx.call("tools.catalog.install", [id], { dialog: true }); ctx.expect(pending?.pending).toBe(true);
            await waitDialog(ctx, "Install toolset?"); await ctx.call("dialogs[0].click", [INSTALL], { dialog: true });
            const root = path.join(dataPath(ctx, source.key), "tools", id);
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.length === 0);
            ctx.expect(await ctx.app.fs.exists(root)).toBe(false);
            ctx.expect(JSON.parse(await readFile(path.join(dataPath(ctx, source.key), "installedToolsets.json"), "utf8")).some((item) => item.id === id)).toBe(false);
            ctx.expect(await readRefs(repoPathFor(ctx, source.key))).toContain("refs/tags/" + release.tag);
            ctx.expect((await readRefs(repoPathFor(ctx, source.key))).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(false);
        } finally { if (source) await removeSourceThroughSettings(ctx, source.key); await removeFixture(slug); }
    }, { requires: ["launch", "git"] }),

    test("rejects the same catalog id from a second source", async (ctx) => {
        const id = idFor(); const firstSlug = id + "-first"; const secondSlug = id + "-second";
        let first; let second; let installed = false;
        try {
            const catalogJson = JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] });
            const firstRemote = await createRemote(firstSlug, { "tools-catalog.json": catalogJson, "README.md": "first" });
            first = await addSourceThroughSettings(ctx, firstSlug, firstSlug); await pushRelease(firstRemote, id, "1.0.0");
            await ctx.call("tools.catalog.search", []); await confirmed(ctx, "tools.catalog.install", [id, { sourceKey: first.key }], "Install toolset?", INSTALL);
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === id + "/echo")); installed = true;
            const secondRemote = await createRemote(secondSlug, { "tools-catalog.json": catalogJson, "README.md": "second" });
            second = await addSourceThroughSettings(ctx, secondSlug, secondSlug); await pushRelease(secondRemote, id, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            let conflict = false;
            try { await ctx.call("tools.catalog.install", [id, { sourceKey: second.key }], { dialog: true }); }
            catch (error) { conflict = String(error).includes("already installed from"); }
            ctx.expect(conflict).toBe(true);
            const data = dataPath(ctx, first.key);
            ctx.expect(JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8")).find((item) => item.id === id).sourceKey).toBe(first.key);
        } finally {
            if (installed) try { await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete"); } catch { /* profile cleanup */ }
            if (second) { await removeSourceThroughSettings(ctx, second.key); await removeFixture(secondSlug); }
            if (first) { await removeSourceThroughSettings(ctx, first.key); await removeFixture(firstSlug); }
        }
    }, { requires: ["launch", "git"] }),

    test("rejects a catalog toolset name already claimed by another registered root", async (ctx) => {
        const id = idFor(); const slug = id + "-name"; const localFolder = ctx.fixture("us2419-name-conflict");
        let source; let localRoot;
        try {
            const registration = await ctx.call("tools.createToolset", [id, localFolder], { dialog: true });
            ctx.expect(registration?.pending).toBe(true);
            await waitDialog(ctx, "Register this toolset?");
            localRoot = path.join(localFolder, id);
            ctx.expect(await ctx.call("dialogs[0].toolsetRoot", undefined, { dialog: true })).toBe(localRoot);
            await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
            await ctx.waitFor(async (active) => { try { return await active.call(`tools.toolsets[${JSON.stringify(id)}].valid`); } catch { return false; } }, (valid) => valid === true);
            const remote = await createRemote(slug, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: "tools/" + id }] }), "README.md": "fixture" });
            source = await addSourceThroughSettings(ctx, slug, slug); await pushRelease(remote, id, "1.0.0");
            await ctx.call("tools.catalog.search", []);
            let blocked = false;
            try { await ctx.call("tools.catalog.install", [id, { sourceKey: source.key }], { dialog: true }); }
            catch (error) { blocked = String(error).includes("already registered from another folder"); }
            ctx.expect(blocked).toBe(true);
            ctx.expect(await ctx.app.fs.exists(path.join(dataPath(ctx, source.key), "tools", id))).toBe(false);
        } finally {
            if (localRoot) { try { await ctx.call("tools.unregisterToolset", [localRoot]); } catch { /* profile cleanup */ } try { await ctx.app.fs.removeDir(localFolder, true); } catch { /* already removed */ } }
            if (source) { await removeSourceThroughSettings(ctx, source.key); await removeFixture(slug); }
        }
    }, { requires: ["launch", "git"] }),

    test("US-2614 a toolset whose folder was deleted, and one with a stale registration, install again", async (ctx) => {
        const id = "us2614-" + randomUUID().slice(0, 10); const slug = id + "-again"; let source;
        try {
            const fixture = await createToolsetSource(ctx, slug, id); source = fixture.source;
            await pushRelease(fixture.remote, id, "1.0.0");
            await installToolset(ctx, id);
            const data = profileData(ctx); const root = path.join(data, "tools", id);
            // "installed" means the question was asked, the answer taken, and the folder, record and line are there.
            const install = async () => {
                try {
                    const answered = await answeredCall(ctx, "tools.catalog.install", [id], "Install toolset?", INSTALL);
                    if (answered.error) return answered.error;
                    await ctx.waitFor(() => installState(data, id), (state) => state.folder && state.record && state.line);
                    return "installed";
                } catch (error) { return String(error.message ?? error); }
            };
            await rm(root, { recursive: true, force: true });
            const afterDelete = await install();
            if (afterDelete === "installed") ctx.expect((await ctx.app.tools.execute(id + "/echo", { value: "again" })).ok).toBe(true);
            if (afterDelete === "installed") await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
            else await ctx.call("tools.unregisterToolset", [root]);
            await ctx.waitFor(() => installState(data, id), (state) => !state.folder && !state.record && !state.line);

            await ctx.restartApp(async () => {
                const file = path.join(data, "trustedTools.txt");
                await writeFile(file, `${await readFile(file, "utf8")}\n${root}`, "utf8");
            });
            const afterStaleLine = await install();
            ctx.expect({ afterDelete, afterStaleLine }).toEqual({ afterDelete: "installed", afterStaleLine: "installed" });
        } finally { await removeInstalled(ctx, id, source, slug); }
    }, { requires: ["launch", "git"] }),

    test("US-2614 removing an installed toolset stops its running tool", async (ctx) => {
        const id = "us2614-" + randomUUID().slice(0, 10); const slug = id + "-running"; let source; let run;
        const root = path.join(profileData(ctx), "tools", id);
        try {
            const fixture = await createToolsetSource(ctx, slug, id); source = fixture.source;
            await pushHoldRelease(fixture.remote, id);
            await installToolset(ctx, id);
            const data = profileData(ctx);
            run = ctx.call("tools.execute", [id + "/hold"], { timeout: 60000 }).then((value) => ({ value }), (error) => ({ error: String(error) }));
            const pid = await waitStarted(ctx, root);
            const removal = await answeredCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
            ctx.log(`uninstall with a running tool: ${JSON.stringify(removal)}`);
            const gone = await processGone(ctx, pid);
            ctx.expect({ processGone: gone, ...await installState(data, id) }).toEqual({ processGone: true, ...nothingLeft });
            let outcome = await run;
            // The removal's question opens while the tool's call waits, so that call answers "pending".
            const pending = /script\.result\(\W*([0-9a-f-]{36})/.exec(outcome.error ?? "");
            if (pending) outcome = { value: await ctx.call("script.result", [pending[1]], { timeout: 60000 }) };
            ctx.expect(outcome.value?.ok).toBe(false);
            ctx.expect(existsSync(root)).toBe(false);
        } finally {
            if (existsSync(root)) await writeFile(path.join(root, "release"), "");
            await run;
            await removeInstalled(ctx, id, source, slug);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2614 a registration that cannot be written during a removal is ended later", async (ctx) => {
        const id = "us2614-" + randomUUID().slice(0, 10); const slug = id + "-middle"; let source; let release;
        try {
            const fixture = await createToolsetSource(ctx, slug, id); source = fixture.source;
            await pushRelease(fixture.remote, id, "1.0.0");
            await installToolset(ctx, id);
            const data = profileData(ctx);
            release = await lockFile(path.join(data, "trustedTools.txt"), "Read");
            const removal = await answeredCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
            ctx.log(`uninstall with a locked list: ${JSON.stringify(removal)}`);
            const locked = await installState(data, id);
            await release(); release = undefined;
            ctx.expect({ failed: Boolean(removal.error), ...locked }).toEqual({ failed: true, folder: false, record: true, line: true });

            await installToolset(ctx, id);
            ctx.expect(await installState(data, id)).toEqual({ folder: true, record: true, line: true });
            await confirmed(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
            await ctx.waitFor(() => installState(data, id), (state) => !state.folder && !state.record && !state.line);
        } finally {
            await release?.();
            await removeInstalled(ctx, id, source, slug);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test('US-2614 "Remove from tools" in the Boards panel removes the catalog toolset', async (ctx) => {
        const id = "us2614-" + randomUUID().slice(0, 10); const slug = id + "-menu"; let source; let pageId;
        try {
            const fixture = await createToolsetSource(ctx, slug, id); source = fixture.source;
            await pushRelease(fixture.remote, id, "1.0.0");
            await installToolset(ctx, id);
            const data = profileData(ctx);
            pageId = (await ctx.app.pages.openFile(path.join(data, "tools"))).id;
            await ctx.app.pages[pageId].panels.explorer.openBoards();
            await ctx.call("window.screen.click", ['[data-name="boards-tools-switch"] button[role="radio"]:has-text("Tools")']);
            const row = `[data-type="tools-tree"] [role="treeitem"]:has-text(${JSON.stringify(id)})`;
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="tools-tree"] [role="treeitem"]')).some((node) => node.textContent.includes(${JSON.stringify(id)}))`), Boolean);
            await ctx.call("window.screen.click", [row, { button: "right" }], { dialog: true });
            await ctx.call("menus[0].click", ["remove-from-tools"], { dialog: true });
            let title = "";
            try {
                await ctx.waitFor(async (active) => { try { title = await active.callText("dialogs[0].title", undefined, { dialog: true }); } catch { title = ""; } return title; },
                    (value) => value === "Remove toolset?", { dialog: true });
            } catch { /* The assertion below reports the missing question. */ }
            ctx.expect({ title, ...await installState(data, id) }).toEqual({ title: "Remove toolset?", folder: true, record: true, line: true });
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            await ctx.waitFor(() => installState(data, id), (state) => !state.folder && !state.record && !state.line);
        } finally {
            if (pageId) await ctx.call("pages.closePage", [pageId]).catch(() => undefined);
            await removeInstalled(ctx, id, source, slug);
        }
    }, { requires: ["launch", "git"] }),
];
