import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { closeBrowserPage, openBrowserPage } from "../../helpers.mjs";
import {
    addSourceThroughSettings,
    createRemote,
    git,
    readRefs,
    removeFixture,
    removeSourceThroughSettings,
    repoPathFor,
    sourceUrl,
} from "../../../helpers/git-catalog.mjs";

const HOST = "127.0.0.1";
const FIXTURE = "/browser/site-extensions/trust.html";
const INSTALL_BUTTON = "Install…";
const UPDATE_BUTTON = "Update…";

function uniqueId(label) {
    return `us2418-${label}-${randomUUID().slice(0, 8)}`;
}

function extensionFiles(id, version, hosts = [HOST], scriptValue = "catalog-ready") {
    const folder = `site-extensions/${id}`;
    const manifest = {
        name: `US-2418 ${id}`,
        version,
        description: "Catalog-installed test extension",
        hosts,
        fetchHosts: ["example.com"],
        requestRules: [{ match: "||ads.example^", action: "block" }],
        script: "extension.js",
    };
    const script = `const remote = window.__persephoneSiteRuntime.expose({ status: ${JSON.stringify(scriptValue)}, aiVision: { kind: "SiteExtension", summary: "Catalog test", members: [{ name: "status", kind: "property", summary: "Catalog install status" }], help: "US-2418 catalog extension." } }); remote.refresh();`;
    return {
        "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id, path: folder }] }),
        [`${folder}/manifest.json`]: JSON.stringify(manifest, null, 2),
        [`${folder}/extension.js`]: script,
    };
}

async function pushRelease(remote, id, version, hosts = [HOST], scriptValue = `catalog-${version}`) {
    for (const [relative, content] of Object.entries(extensionFiles(id, version, hosts, scriptValue))) {
        const target = path.join(remote.work, relative);
        await writeFile(target, content, "utf8");
    }
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", `site extension ${version}`]);
    const tag = `extensions/${id}/v${version}`;
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main", "--tags"]);
    return { tag, commit: git(["-C", remote.work, "rev-parse", "HEAD"]) };
}

async function begin(ctx, label) {
    const folder = ctx.fixture(`us2418/${label}/site-extensions`);
    try { await ctx.app.fs.removeDir(folder, true); } catch { /* The fixture folder may not exist yet. */ }
    const previousPath = await ctx.app.settings.get("site-extensions.path");
    await ctx.app.settings.set("site-extensions.path", folder);
    return { folder, previousPath, ids: new Set(), sources: new Set(), remotes: new Set(), removed: new Set() };
}

async function addCatalog(ctx, state, label, id, versions = ["1.0.0"], hosts = [HOST]) {
    const slug = uniqueId(label);
    const remote = await createRemote(slug, extensionFiles(id, versions[0], hosts), versions.map((version) => `extensions/${id}/v${version}`));
    state.remotes.add(slug);
    const source = await addSourceThroughSettings(ctx, slug, `US-2418 ${label}`);
    state.sources.add(source.key);
    ctx.expect(source.url).toBe(sourceUrl(slug));
    return { slug, remote, source, repo: repoPathFor(ctx, source.key) };
}

async function waitDialog(ctx, title) {
    await ctx.waitFor(async (active) => {
        try { return await active.callText("dialogs[0].title", undefined, { dialog: true }); }
        catch { return undefined; }
    }, (value) => value === title, { dialog: true });
}

async function answerDialog(ctx, title, answer) {
    await waitDialog(ctx, title);
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
}

async function confirmedCall(ctx, member, args, title, answer) {
    const pending = await ctx.call(member, args, { dialog: true });
    ctx.expect(pending?.pending).toBe(true);
    await answerDialog(ctx, title, answer);
    return pending;
}

async function removeExtension(ctx, id) {
    await confirmedCall(ctx, "siteExtensions.remove", [id], "Remove site extension", "Delete");
    await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => !items.some((item) => item.id === id));
}

async function cleanup(ctx, state) {
    if (!state) return;
    for (const id of state.ids) {
        if (state.removed.has(id)) continue;
        try { await removeExtension(ctx, id); }
        catch (error) { ctx.log(`US-2418 cleanup could not remove ${id}: ${String(error)}`); }
    }
    for (const sourceKey of state.sources) {
        try { await removeSourceThroughSettings(ctx, sourceKey); }
        catch (error) { ctx.log(`US-2418 cleanup could not remove catalog ${sourceKey}: ${String(error)}`); }
    }
    for (const slug of state.remotes) {
        try { await removeFixture(slug); }
        catch (error) { ctx.log(`US-2418 cleanup could not remove remote ${slug}: ${String(error)}`); }
    }
    try { await ctx.app.fs.removeDir(state.folder, true); }
    catch (error) { ctx.log(`US-2418 cleanup could not remove extension folder: ${String(error)}`); }
    try { await ctx.app.settings.set("site-extensions.path", state.previousPath); }
    catch (error) { ctx.log(`US-2418 cleanup could not restore site-extensions.path: ${String(error)}`); }
}

/** A path as it may be spelled in a message: one kind of separator, one case. */
const spelled = (value) => value.replaceAll("\\", "/").toLowerCase();

/** Start a removal and return the question it asks. */
async function removalQuestion(ctx, id) {
    const pending = await ctx.call("siteExtensions.remove", [id], { dialog: true });
    ctx.expect(pending?.pending).toBe(true);
    await waitDialog(ctx, "Remove site extension");
    return ctx.callText("dialogs[0].message", undefined, { dialog: true });
}

function registryPath(ctx, sourceKey) {
    const data = path.dirname(path.dirname(path.dirname(repoPathFor(ctx, sourceKey))));
    return path.join(data, "installedSiteExtensions.json");
}

export default [
    test("confirmed install validates, trusts, survives restart, runs, and uninstalls", async (ctx) => {
        const state = await begin(ctx, "install-success");
        const id = uniqueId("install");
        state.ids.add(id);
        let page;
        try {
            const catalog = await addCatalog(ctx, state, "install", id);
            await ctx.app.siteExtensions.catalog.refresh();
            ctx.expect((await readRefs(catalog.repo)).some((ref) => ref === "refs/tags/extensions/" + id + "/v1.0.0")).toBe(true);
            const pending = await ctx.call("siteExtensions.catalog.install", [id], { dialog: true });
            ctx.expect(pending?.pending).toBe(true);
            await waitDialog(ctx, "Install site extension?");
            const message = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
            ctx.expect(message).toContain("US-2418 install");
            ctx.expect(message).toContain(HOST);
            ctx.expect(message).toContain("example.com");
            ctx.expect(message).toContain("||ads.example^");
            ctx.expect(await ctx.call("dialogs[0].buttons", undefined, { dialog: true })).toEqual([INSTALL_BUTTON, "Cancel"]);
            await ctx.call("dialogs[0].click", [INSTALL_BUTTON], { dialog: true });
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === id && item.trustState === "trusted"));
            const installedFolder = path.join(state.folder, id);
            ctx.expect(await ctx.app.fs.exists(path.join(installedFolder, "manifest.json"))).toBe(true);
            const recordFile = JSON.parse(await readFile(registryPath(ctx, catalog.source.key), "utf8"));
            const record = recordFile.find((item) => item.id === id);
            ctx.expect(record).toMatchObject({ kind: "siteExtension", version: "1.0.0", sourceKey: catalog.source.key });
            ctx.expect(record.commit).toBe(catalog.remote.commit);
            ctx.expect((await readRefs(catalog.repo)).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);

            await ctx.restartApp();
            ctx.expect(await ctx.app.fs.exists(path.join(installedFolder, "manifest.json"))).toBe(true);
            ctx.expect(JSON.parse(await readFile(registryPath(ctx, catalog.source.key), "utf8")).some((item) => item.id === id)).toBe(true);
            ctx.expect((await ctx.app.siteExtensions.list()).find((item) => item.id === id).trustState).toBe("trusted");
            page = await openBrowserPage(ctx, ctx.httpsUrl(FIXTURE));
            const status = await ctx.waitFor(async (active) => {
                try { return await active.app.pages[page.id].editor.app.status; }
                catch { return undefined; }
            }, (value) => value === "catalog-ready");
            ctx.expect(status).toBe("catalog-ready");
            await closeBrowserPage(ctx, page);
            page = undefined;
            const question = await removalQuestion(ctx, id);
            ctx.expect(question).toContain("Permanently");
            ctx.expect(spelled(question)).toContain(spelled(installedFolder));
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => !items.some((item) => item.id === id));
            state.removed.add(id);
            ctx.expect(await ctx.app.fs.exists(installedFolder)).toBe(false);
            await ctx.waitFor(async () => (await readRefs(catalog.repo)).some((ref) => ref.startsWith("refs/persephone/installed/")), (present) => present === false);
            await ctx.waitFor(async () => JSON.parse(await readFile(registryPath(ctx, catalog.source.key), "utf8")).some((item) => item.id === id), (present) => present === false);
            const recreated = await ctx.app.siteExtensions.create(id, { name: "Trust revocation probe", hosts: [HOST] });
            state.removed.delete(id);
            // The uninstall revokes trust as its last step, after the folder and the record are gone.
            await ctx.waitFor((active) => active.app.siteExtensions.list(),
                (items) => items.find((item) => item.id === id)?.trustState === "untrusted");
            ctx.expect(recreated.requiresTrust).toBe(true);
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closeBrowserPage(ctx, page);
            await cleanup(ctx, state);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2544 an installed record without origin keeps the folder, and the local extension then deletes it", async (ctx) => {
        const state = await begin(ctx, "older-record");
        const id = uniqueId("older");
        state.ids.add(id);
        try {
            const catalog = await addCatalog(ctx, state, "older", id);
            await ctx.app.siteExtensions.catalog.refresh();
            await confirmedCall(ctx, "siteExtensions.catalog.install", [id], "Install site extension?", INSTALL_BUTTON);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === id && item.trustState === "trusted"));
            const folder = path.join(state.folder, id);
            const registry = registryPath(ctx, catalog.source.key);
            const readRecords = async () => JSON.parse(await readFile(registry, "utf8"));
            const older = (await readRecords()).map((record) => {
                if (record.id !== id) return record;
                const { origin, ...rest } = record;
                return rest;
            });
            await writeFile(registry, JSON.stringify(older, null, 2), "utf8");
            await ctx.restartApp();

            const first = await removalQuestion(ctx, id);
            ctx.expect(first).toContain("stays");
            ctx.expect(spelled(first)).toContain(spelled(folder));
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            await ctx.waitFor(async () => (await readRecords()).some((record) => record.id === id), (present) => present === false);
            ctx.expect(await ctx.app.fs.exists(path.join(folder, "manifest.json"))).toBe(true);
            await ctx.waitFor((active) => active.app.siteExtensions.list(),
                (items) => items.find((item) => item.id === id)?.trustState === "untrusted");

            const second = await removalQuestion(ctx, id);
            ctx.expect(second).toContain("Permanently");
            ctx.expect(spelled(second)).toContain(spelled(folder));
            await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
            await ctx.waitFor((active) => active.app.fs.exists(folder), (exists) => exists === false);
            state.removed.add(id);
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await cleanup(ctx, state);
        }
    }, { requires: ["launch", "git"] }),

    test("cancel, foreign folders, and duplicate IDs leave catalog installs unchanged", async (ctx) => {
        const state = await begin(ctx, "refusals");
        const id = uniqueId("refusal");
        try {
            const first = await addCatalog(ctx, state, "first", id);
            const second = await addCatalog(ctx, state, "second", id);
            await ctx.app.siteExtensions.catalog.refresh();
            const cancelled = await ctx.call("siteExtensions.catalog.install", [id, { sourceKey: first.source.key }], { dialog: true });
            ctx.expect(cancelled?.pending).toBe(true);
            await answerDialog(ctx, "Install site extension?", "Cancel");
            ctx.expect(await ctx.app.fs.exists(path.join(state.folder, id))).toBe(false);
            ctx.expect(JSON.parse(await readFile(registryPath(ctx, first.source.key), "utf8")).some((item) => item.id === id)).toBe(false);

            const foreignId = uniqueId("foreign");
            state.ids.add(foreignId);
            const foreign = await addCatalog(ctx, state, "foreign", foreignId);
            await ctx.app.siteExtensions.catalog.refresh();
            const foreignFolder = path.join(state.folder, foreignId);
            await ctx.app.fs.mkdir(state.folder);
            await ctx.app.fs.mkdir(foreignFolder);
            await ctx.app.fs.write(path.join(foreignFolder, "keep.txt"), "foreign data");
            let refused = false;
            try { await ctx.call("siteExtensions.catalog.install", [foreignId, { sourceKey: foreign.source.key }], { dialog: true }); }
            catch { refused = true; }
            ctx.expect(refused).toBe(true);
            ctx.expect(await ctx.callText("fs.read", [path.join(foreignFolder, "keep.txt")])).toBe("foreign data");
            await ctx.app.fs.removeDir(foreignFolder, true);
            state.ids.delete(foreignId);

            await confirmedCall(ctx, "siteExtensions.catalog.install", [id, { sourceKey: first.source.key }], "Install site extension?", INSTALL_BUTTON);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === id && item.trustState === "trusted"));
            state.ids.add(id);
            let duplicateRefused = false;
            try { await ctx.call("siteExtensions.catalog.install", [id, { sourceKey: second.source.key }], { dialog: true }); }
            catch { duplicateRefused = true; }
            ctx.expect(duplicateRefused).toBe(true);
            ctx.expect((await ctx.app.siteExtensions.list()).find((item) => item.id === id).trustState).toBe("trusted");
            await removeExtension(ctx, id);
            state.removed.add(id);
        } finally { await cleanup(ctx, state); }
    }, { requires: ["launch", "git"] }),

    test("updates block tracked edits, keep grants disabled, and source removal detaches files and trust", async (ctx) => {
        const state = await begin(ctx, "updates-detach");
        const id = uniqueId("update");
        state.ids.add(id);
        try {
            const catalog = await addCatalog(ctx, state, "update", id);
            await ctx.app.siteExtensions.catalog.refresh();
            await confirmedCall(ctx, "siteExtensions.catalog.install", [id], "Install site extension?", INSTALL_BUTTON);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === id && item.trustState === "trusted"));
            const folder = path.join(state.folder, id);

            await ctx.app.pages.showToolsHubPage({ tab: "editors" });
            await ctx.waitFor((active) => active.app.pages.all, (items) => items.some((item) => item.id === "tools-hub-page"));
            await ctx.app.pages["tools-hub-page"].editor.setTab("site-extensions");
            await ctx.waitFor((active) => active.app.pages["tools-hub-page"].editor.activeTab, (tab) => tab === "site-extensions");
            await ctx.app.window.screen.click(`[data-name="site-extension-trusted-${id}"]`);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.find((item) => item.id === id)?.trustState === "untrusted");
            await ctx.app.siteExtensions.catalog.refresh();
            const second = await pushRelease(catalog.remote, id, "1.1.0");
            await ctx.app.siteExtensions.catalog.refresh();
            ctx.expect((await readRefs(catalog.repo)).some((ref) => ref === `refs/tags/${second.tag}`)).toBe(true);
            const originalScript = await ctx.callText("fs.read", [path.join(folder, "extension.js")]);
            await ctx.app.fs.write(path.join(folder, "extension.js"), `${originalScript}\n// local tracked edit`);
            let blocked = false;
            try { await ctx.call("siteExtensions.catalog.update", [id], { dialog: true }); }
            catch (error) { blocked = String(error).includes("local changes"); }
            ctx.expect(blocked).toBe(true);
            await ctx.app.fs.write(path.join(folder, "extension.js"), originalScript);
            const updatePending = await ctx.call("siteExtensions.catalog.update", [id], { dialog: true });
            ctx.expect(updatePending?.pending).toBe(true);
            await answerDialog(ctx, "Update site extension?", UPDATE_BUTTON);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), async (items) => {
                const record = JSON.parse(await readFile(registryPath(ctx, catalog.source.key), "utf8")).find((entry) => entry.id === id);
                return items.find((item) => item.id === id)?.version === "1.1.0" && record?.version === "1.1.0";
            });
            ctx.expect((await ctx.app.siteExtensions.list()).find((item) => item.id === id).trustState).toBe("untrusted");
            await ctx.call("window.screen.click", [`[data-name="site-extension-trusted-${id}"]`], { dialog: true });
            await answerDialog(ctx, "Trust site extension", "Yes");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.find((item) => item.id === id)?.trustState === "trusted");

            const third = await pushRelease(catalog.remote, id, "1.2.0", [HOST, "catalog-extra.example"]);
            await ctx.app.siteExtensions.catalog.refresh();
            const nextPending = await ctx.call("siteExtensions.catalog.update", [id], { dialog: true });
            ctx.expect(nextPending?.pending).toBe(true);
            await answerDialog(ctx, "Update site extension?", UPDATE_BUTTON);
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.find((item) => item.id === id)?.version === "1.2.0");
            ctx.expect((await readRefs(catalog.repo)).some((ref) => ref === `refs/tags/${third.tag}`)).toBe(true);
            const page = await openBrowserPage(ctx, ctx.httpsUrl(FIXTURE));
            const prompt = await ctx.waitFor((active) => active.app.pages[page.id].editor.siteExtensionTrustPrompt,
                (value) => value?.id === id && value.otherHosts?.includes("catalog-extra.example"));
            ctx.expect(prompt.otherHosts).toContain("catalog-extra.example");
            await closeBrowserPage(ctx, page);

            await ctx.app.siteExtensions.catalog.refresh();
            git(["-C", catalog.remote.work, "tag", "-d", third.tag]);
            git(["-C", catalog.remote.work, "push", "origin", `:refs/tags/${third.tag}`]);
            await ctx.app.siteExtensions.catalog.refresh();
            ctx.expect((await readRefs(catalog.repo)).some((ref) => ref.startsWith("refs/persephone/installed/"))).toBe(true);
            ctx.expect((await ctx.app.siteExtensions.list()).find((item) => item.id === id).version).toBe("1.2.0");

            await ctx.app.pages.showToolsHubPage({ tab: "search" });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="repositories-source-${catalog.source.key}"]'))`), Boolean);
            await ctx.call("window.screen.click", [`[data-name="repositories-source-${catalog.source.key}"]`, { button: "right" }], { dialog: true });
            await ctx.call("menus[0].click", ["Remove"], { dialog: true });
            await waitDialog(ctx, `Remove US-2418 update?`);
            const detachMessage = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
            ctx.expect(detachMessage).toContain(id);
            ctx.expect(detachMessage).toContain("local extensions");
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => !document.querySelector('[data-name="repositories-source-${catalog.source.key}"]')`), Boolean);
            state.sources.delete(catalog.source.key);
            ctx.expect(await ctx.app.fs.exists(path.join(folder, "manifest.json"))).toBe(true);
            ctx.expect((await ctx.app.siteExtensions.list()).find((item) => item.id === id).trustState).toBe("trusted");
            ctx.expect(JSON.parse(await readFile(registryPath(ctx, catalog.source.key), "utf8")).some((entry) => entry.id === id)).toBe(false);
            await removeExtension(ctx, id);
            state.removed.add(id);
        } finally { await cleanup(ctx, state); }
    }, { requires: ["launch", "git"] }),
];
