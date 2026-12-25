import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor, repositoryMenuAction } from "../../../helpers/git-catalog.mjs";

const HUB = "tools-hub-page";
const shortId = (label) => `us2473-${label}-${randomUUID().slice(0, 8)}`;
const toolsetManifest = (id, version) => JSON.stringify({ schemaVersion: 1, name: id, version, description: "US-2473 toolset fixture",
    tools: [{ name: "echo", description: "Echo fixture", command: "node echo.js" }] });
const toolsetFiles = (id, version = "1.0.0") => ({
    [`tools/${id}/tools-manifest.json`]: toolsetManifest(id, version),
    [`tools/${id}/echo.js`]: "process.stdin.resume();",
});
const toolsetCatalogFile = (...ids) => ({ "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: ids.map((id) => ({ id, path: `tools/${id}` })) }) });

async function answer(ctx, title, button) {
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (value) => value === title, { dialog: true });
    await ctx.call("dialogs[0].click", [button], { dialog: true });
}

async function confirmedCall(ctx, member, args, title, button) {
    const pending = await ctx.call(member, args, { dialog: true });
    ctx.expect(pending?.pending).toBe(true);
    await answer(ctx, title, button);
}

const dataFolder = (ctx, sourceKey) => path.dirname(path.dirname(path.dirname(repoPathFor(ctx, sourceKey))));
const readRecords = async (data, file) => JSON.parse(await readFile(path.join(data, file), "utf8"));
const trustedToolsets = async (data) => (await readFile(path.join(data, "trustedTools.txt"), "utf8")).split(/\r?\n/);

async function installToolset(ctx, id) {
    await confirmedCall(ctx, "tools.catalog.install", [id], "Install toolset?", "Install…");
    await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === `${id}/echo`));
}

async function removeToolset(ctx, id) {
    try { await confirmedCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete"); }
    catch (error) { ctx.log(`US-2473 cleanup could not remove toolset ${id}: ${String(error)}`); }
}

async function closeHub(ctx) {
    try {
        if ((await ctx.app.pages.all).some((page) => page.id === HUB)) await ctx.app.pages.closePage(HUB);
    } catch { /* Cleanup only. */ }
}

async function openHub(ctx, tab) {
    await ctx.app.pages.showToolsHubPage({ tab });
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB));
    await ctx.app.pages[HUB].editor.setTab(tab);
}

const screenExists = (ctx, selector) => ctx.waitFor(
    (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(selector)}))`), Boolean);
const textOf = (active, selector) => active.app.window.screen.evaluate(
    `() => [...document.querySelectorAll(${JSON.stringify(selector)})].map((element) => element.textContent).join("\\n")`);

export default [
    test("US-2473 a toolset name conflict blocks only the conflicting item, which can still be removed", async (ctx) => {
        const taken = shortId("taken");
        const other = shortId("other");
        const slug = shortId("conflict");
        const localFolder = ctx.fixture(`us2473/${slug}`);
        const localName = shortId("local");
        const localRoot = path.join(localFolder, localName);
        const installed = [];
        let source;
        try {
            // The user's own toolset is registered first, so it keeps the name it later takes.
            await confirmedCall(ctx, "tools.createToolset", [localName, localFolder], "Register this toolset?", "Register toolset");
            await ctx.waitFor(async (active) => active.call(`tools.toolsets[${JSON.stringify(localName)}].valid`).catch(() => false), Boolean);
            const remote = await createRemote(slug, { ...toolsetCatalogFile(taken, other), ...toolsetFiles(taken), ...toolsetFiles(other) },
                [`tools/${taken}/v1.0.0`, `tools/${other}/v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.call("tools.catalog.refresh", []);
            for (const id of [taken, other]) { await installToolset(ctx, id); installed.push(id); }
            const data = dataFolder(ctx, source.key);
            const takenRoot = path.join(data, "tools", taken);

            const manifestPath = path.join(localRoot, "tools-manifest.json");
            const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
            await writeFile(manifestPath, JSON.stringify({ ...manifest, name: taken }), "utf8");
            await ctx.call("tools.toolsets.refresh", []);

            for (const [file, content] of Object.entries(toolsetFiles(other, "1.1.0"))) await writeFile(path.join(remote.work, file), content, "utf8");
            git(["-C", remote.work, "add", "--all"]);
            git(["-C", remote.work, "commit", "-m", "toolset 1.1.0"]);
            git(["-C", remote.work, "tag", `tools/${other}/v1.1.0`]);
            git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            await ctx.call("tools.catalog.refresh", []);

            await confirmedCall(ctx, "tools.catalog.update", [other], "Update toolset?", "Update…");
            await ctx.waitFor(async () => (await readRecords(data, "installedToolsets.json")).find((record) => record.id === other)?.version,
                (version) => version === "1.1.0", { timeout: 60000 });

            await closeHub(ctx);
            await openHub(ctx, "tools");
            await screenExists(ctx, `[data-name="catalog-toolset-remove-${other}"]`);
            await screenExists(ctx, `[data-name="catalog-toolset-remove-${taken}"]`);
            await ctx.call("window.screen.click", [`[data-name="catalog-toolset-remove-${taken}"]`], { dialog: true });
            await answer(ctx, "Remove toolset?", "Delete");
            await ctx.waitFor((active) => active.app.fs.exists(takenRoot), (exists) => exists === false);
            installed.splice(installed.indexOf(taken), 1);
            await ctx.waitFor(async () => (await readRecords(data, "installedToolsets.json")).some((record) => record.id === taken), (present) => present === false);
            await ctx.waitFor(() => trustedToolsets(data), (roots) => !roots.includes(takenRoot), { message: "the removed toolset is no longer registered" });
            ctx.expect(await trustedToolsets(data)).toContain(localRoot);
            ctx.expect(await ctx.app.fs.exists(manifestPath)).toBe(true);
        } finally {
            // Give the local toolset its own name back, so that cleanup works on the unfixed code too.
            try {
                const manifestPath = path.join(localRoot, "tools-manifest.json");
                const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
                await writeFile(manifestPath, JSON.stringify({ ...manifest, name: localName }), "utf8");
                await ctx.call("tools.toolsets.refresh", []);
            } catch { /* The local toolset was not created. */ }
            for (const id of installed) await removeToolset(ctx, id);
            await closeHub(ctx);
            try { await ctx.call("tools.unregisterToolset", [localRoot]); } catch { /* Not registered. */ }
            try { await ctx.app.fs.removeDir(localFolder, true); } catch { /* Already removed. */ }
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2473 installed items of a disabled repository show the repository name", async (ctx) => {
        const toolset = shortId("named-tool");
        const extension = shortId("named-ext");
        const slug = shortId("named");
        const name = `US-2473 named ${randomUUID().slice(0, 4)}`;
        const extensionsFolder = ctx.fixture(`us2473/${slug}/site-extensions`);
        const previousPath = await ctx.app.settings.get("site-extensions.path");
        let source; let toolsetInstalled = false; let extensionInstalled = false;
        try {
            await ctx.app.settings.set("site-extensions.path", extensionsFolder);
            await createRemote(slug, {
                ...toolsetCatalogFile(toolset), ...toolsetFiles(toolset),
                "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id: extension, path: `site-extensions/${extension}` }] }),
                [`site-extensions/${extension}/manifest.json`]: JSON.stringify({ name: extension, version: "1.0.0", description: "US-2473 extension fixture",
                    hosts: ["us2473-named.example"], script: "extension.js" }),
                [`site-extensions/${extension}/extension.js`]: "// fixture",
            }, [`tools/${toolset}/v1.0.0`, `extensions/${extension}/v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, name);
            await ctx.call("tools.catalog.refresh", []);
            await ctx.app.siteExtensions.catalog.refresh();
            await installToolset(ctx, toolset); toolsetInstalled = true;
            await confirmedCall(ctx, "siteExtensions.catalog.install", [extension], "Install site extension?", "Install…");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (items) => items.some((item) => item.id === extension && item.trustState === "trusted"));
            extensionInstalled = true;

            await closeHub(ctx);
            await openHub(ctx, "search");
            await repositoryMenuAction(ctx, source.key, "Disable");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(
                `() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.dataset.disabled`), (value) => value === "true");

            await openHub(ctx, "tools");
            const toolsText = await ctx.waitFor((active) => textOf(active, '[data-type="catalog-installed-details"]'), (text) => text.includes(`Installed from ${name}`));
            ctx.expect(toolsText).not.toContain(source.key);

            await openHub(ctx, "site-extensions");
            const selector = `[data-extension-id="${extension}"] [data-part="installed-source"]`;
            const extensionText = await ctx.waitFor((active) => textOf(active, selector), (text) => text.includes(`Installed from ${name}`));
            ctx.expect(extensionText).not.toContain(source.key);
        } finally {
            if (toolsetInstalled) await removeToolset(ctx, toolset);
            if (extensionInstalled) {
                try { await confirmedCall(ctx, "siteExtensions.remove", [extension], "Remove site extension", "Delete"); }
                catch (error) { ctx.log(`US-2473 cleanup could not remove ${extension}: ${String(error)}`); }
            }
            await closeHub(ctx);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            try { await ctx.app.settings.set("site-extensions.path", previousPath); } catch { /* Cleanup only. */ }
            try { await ctx.app.fs.removeDir(extensionsFolder, true); } catch { /* Never created. */ }
        }
    }, { requires: ["launch", "git"] }),

    test("US-2473 a failed catalog load is not repeated until Refresh, which recovers", async (ctx) => {
        const toolset = shortId("retry-tool");
        const slug = shortId("retry");
        let source;
        try {
            await createRemote(slug, { ...toolsetCatalogFile(toolset), ...toolsetFiles(toolset) }, [`tools/${toolset}/v1.0.0`]);
            await closeHub(ctx);
            // Adding a source drops the cached catalogs, so the next view has to load them.
            source = await addSourceThroughSettings(ctx, slug, slug);
            await closeHub(ctx);
            // Answer every catalog load with an error, and count the requests.
            await ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage; let count = 0;
                bridge.sendMessage = (channel, args, id) => {
                    if (channel !== "loadOnDemandCatalog") return original.call(bridge, channel, args, id);
                    count += 1;
                    setTimeout(() => require("electron").ipcRenderer.emit("endpoint-reply", {}, { id, ok: false, error: { message: "us2473 forced failure" } }), 100);
                };
                window.__us2473 = { count: () => count, restore: () => { bridge.sendMessage = original; } };
                return true;`);
            await openHub(ctx, "search");
            await ctx.app.pages[HUB].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.script("return window.__us2473.count();"), (count) => Number(count) > 0);
            await new Promise((resolve) => setTimeout(resolve, 3000));
            const count = Number(await ctx.script("return window.__us2473.count();"));
            ctx.expect(count <= 3).toBe(true);
            ctx.expect(await textOf(ctx, '[data-name="tools-hub-status"]')).toContain("us2473 forced failure");

            await ctx.script("window.__us2473.restore(); return true;");
            await ctx.app.window.screen.click('[data-name="tools-hub-search-refresh"]');
            await screenExists(ctx, `[data-name="catalog-search-toolset-${toolset}"]`);
        } finally {
            try { await ctx.script("window.__us2473?.restore(); delete window.__us2473; return true;"); } catch { /* Cleanup only. */ }
            await closeHub(ctx);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),
];
