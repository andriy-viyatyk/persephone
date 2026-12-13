import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, waitForSourceRow } from "../../helpers/git-catalog.mjs";

const HUB_ID = "tools-hub-page";
const HUB_EDITOR = "tools-hub-view";

async function openHub(ctx, tab) {
    await ctx.app.pages.showToolsHubPage({ tab });
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB_ID && page.editor === HUB_EDITOR));
}

async function warmCatalogs(ctx) {
    await ctx.call("tools.catalog.refresh", []);
    await ctx.call("siteExtensions.catalog.refresh", []);
}

function toolManifest(id, version) {
    return JSON.stringify({ schemaVersion: 1, name: id, version, description: "Repository tab fixture", tools: [] });
}

async function addToolRelease(remote, id, version) {
    const folder = path.join(remote.work, "tools", id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "tools-manifest.json"), toolManifest(id, version), "utf8");
    const catalogPath = path.join(remote.work, "tools-catalog.json");
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    catalog.toolsets.push({ id, path: `tools/${id}` });
    await writeFile(catalogPath, JSON.stringify(catalog), "utf8");
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", `toolset ${version}`]);
    const tag = `tools/${id}/v${version}`;
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main"]);
    git(["-C", remote.work, "push", "origin", tag]);
}

function extensionCatalog(id, name = id) {
    return {
        "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }),
        "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id, path: `site-extensions/${id}` }] }),
        [`site-extensions/${id}/manifest.json`]: JSON.stringify({ name, version: "1.0.0", description: "Search fixture extension", hosts: ["example.com"], script: "extension.js" }),
        [`site-extensions/${id}/extension.js`]: "// fixture",
    };
}

export default [
    test("opening Repositories does not load the on-demand catalogs", async (ctx) => {
        await openHub(ctx, "repositories");
        await ctx.app.pages[HUB_ID].editor.setTab("repositories");
        await ctx.waitFor((active) => active.app.pages[HUB_ID].editor.activeTab, (tab) => tab === "repositories");
        const rows = await ctx.waitFor(
            (active) => active.app.window.screen.evaluate("() => [...document.querySelectorAll('[data-part=\\\"repository-row\\\"]')].map((row) => row.textContent).join('\\n')"),
            (text) => Boolean(text.trim()),
        );
        ctx.expect(rows).toContain("(default)");
        ctx.expect(rows).not.toContain("Loaded ");
    }, { requires: ["launch", "git"] }),

    test("Repositories manages ordered sources and refreshes counts through the existing caches", async (ctx) => {
        const slug = `us2423-repositories-${randomUUID()}`;
        const id = `us2423-tool-${randomUUID().slice(0, 8)}`;
        const boardId = `us2423-board-${randomUUID().slice(0, 8)}`;
        const firstCatalog = { schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] };
        const files = {
            "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [{ id: boardId, path: `boards/${boardId}` }] }),
            "tools-catalog.json": JSON.stringify(firstCatalog),
            [`tools/${id}/tools-manifest.json`]: toolManifest(id, "1.0.0"),
            [`boards/${boardId}/board-manifest.json`]: JSON.stringify({
                schemaVersion: 1, id: boardId, name: "Repository count fixture", version: "1.0.0", minBridgeVersion: "1.30.0",
                permissions: { execute: false, service: false, fileSystem: false, openExternal: false, appScripting: false,
                    network: false, clipboardRead: false, camera: false, microphone: false, computerAudio: false,
                    geolocation: false, notifications: false, themes: false },
            }),
            [`boards/${boardId}/index.html`]: "<main>fixture</main>",
        };
        let source;
        try {
            const remote = await createRemote(slug, files, [`${boardId}-v1.0.0`, `tools/${id}/v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await openHub(ctx, "repositories");
            await warmCatalogs(ctx);
            await waitForSourceRow(ctx, source.key);
            const text = await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.textContent ?? ''`);
            ctx.expect(text).toContain("1 board");
            ctx.expect(text).toContain("1 toolset");
            ctx.expect(text.includes("refreshed ") || text.includes("Loaded ")).toBe(true);

            await addToolRelease(remote, `us2423-extra-${randomUUID().slice(0, 8)}`, "1.0.0");
            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-refresh"]`);
            const refreshed = await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.textContent ?? ''`), (value) => value.includes("2 toolsets"), { timeout: 60000 });
            ctx.expect(refreshed).toContain("1 board");
            ctx.expect(refreshed.includes("refreshed ") || refreshed.includes("Loaded ")).toBe(true);

            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-move-up"]`);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`), (keys) => keys[0] === source.key);
            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-move-down"]`);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`), (keys) => keys[1] === source.key);
            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-move-up"]`);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`), (keys) => keys[0] === source.key);
            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-enabled"]`);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="board-catalog-${source.key}-enabled"]')?.dataset.checked === "true"`), (enabled) => enabled === false);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.textContent ?? ''`)).not.toContain("2 toolsets");
            await ctx.app.window.screen.click(`[data-name="board-catalog-${source.key}-enabled"]`);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="board-catalog-${source.key}-enabled"]')?.dataset.checked === "true"`), (enabled) => enabled === true);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.textContent ?? ''`)).not.toContain("2 toolsets");

            await ctx.call("window.screen.click", [`[data-name="board-catalog-${source.key}-remove"]`], { dialog: true });
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title.startsWith("Remove "), { dialog: true });
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            const remainingRows = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`),
                (keys) => !keys.includes(source.key),
            );
            ctx.expect(remainingRows).not.toContain(source.key);
            source = undefined;
        } finally {
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("Search distinguishes absent kinds and its Add action opens the inline form", async (ctx) => {
        await warmCatalogs(ctx);
        await openHub(ctx, "search");
        await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.body.textContent"), (text) => text.includes("No toolsets in your repositories"));
        await ctx.app.window.screen.click('[data-name="repositories-add-open"]');
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => !document.querySelector('[data-type=\"repositories-add-form\"]')?.hidden"), Boolean);
        await ctx.app.window.screen.click('[data-name="repositories-add-cancel"]');

        await ctx.app.pages[HUB_ID].editor.setTab("search");
        await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.body.textContent"), (text) => text.includes("No site extensions in your repositories"));
        await ctx.app.window.screen.click('[data-name="repositories-add-open"]');
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => !document.querySelector('[data-type=\"repositories-add-form\"]')?.hidden"), Boolean);
    }, { requires: ["launch", "git"] }),

    test("Settings retains Catalogs discovery and navigates to Repositories", async (ctx) => {
        await ctx.app.settings.highlight("board-catalogs");
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\"settings-section-board-catalogs\"]'))"), Boolean);
        await ctx.app.window.screen.click('[data-name="settings-open-repositories"]');
        await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB_ID && page.editor === HUB_EDITOR));
        const tab = await ctx.app.pages[HUB_ID].editor.activeTab;
        ctx.expect(tab).toBe("repositories");
    }, { requires: ["launch", "git"] }),

    test("Site extensions Search keeps successful cards beside a failed source and retries after repair", async (ctx) => {
        const validSlug = `us2423-extension-good-${randomUUID()}`;
        const invalidSlug = `us2423-extension-invalid-${randomUUID()}`;
        const goodId = `us2423-extension-${randomUUID().slice(0, 8)}`;
        const repairedId = `us2423-repaired-extension-${randomUUID().slice(0, 8)}`;
        const sources = [];
        try {
            await createRemote(validSlug, extensionCatalog(goodId, "Good extension"), [`extensions/${goodId}/v1.0.0`]);
            const good = await addSourceThroughSettings(ctx, validSlug, validSlug); sources.push(good);
            const bad = await createRemote(invalidSlug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }), "extensions-catalog.json": "{ invalid json" });
            const failed = await addSourceThroughSettings(ctx, invalidSlug, invalidSlug); sources.push(failed);
            await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Good extension") && snapshot.includes(`${invalidSlug}:`));
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-search-siteExtension-${failed.key}-retry"]'))`)).toBe(true);

            const folder = path.join(bad.work, "site-extensions", repairedId);
            await mkdir(folder, { recursive: true });
            await writeFile(path.join(folder, "manifest.json"), JSON.stringify({ name: "Repaired extension", version: "1.0.0", description: "Repaired search fixture", hosts: ["example.com"], script: "extension.js" }), "utf8");
            await writeFile(path.join(folder, "extension.js"), "// repaired", "utf8");
            await writeFile(path.join(bad.work, "extensions-catalog.json"), JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id: repairedId, path: `site-extensions/${repairedId}` }] }), "utf8");
            git(["-C", bad.work, "add", "--all"]); git(["-C", bad.work, "commit", "-m", "repair extension catalog"]);
            const tag = `extensions/${repairedId}/v1.0.0`;
            git(["-C", bad.work, "tag", tag]); git(["-C", bad.work, "push", "origin", "main"]); git(["-C", bad.work, "push", "origin", tag]);
            await ctx.app.window.screen.click(`[data-name="catalog-search-siteExtension-${failed.key}-retry"]`);
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Repaired extension"));
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-name="catalog-search-siteExtension-${failed.key}-retry"]')`)).toBe(true);
        } finally {
            for (const source of sources.reverse()) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(validSlug); await removeFixture(invalidSlug);
        }
    }, { requires: ["launch", "git"] }),

    test("Search keeps failed, absent, and present-empty catalogs distinct", async (ctx) => {
        const badSlug = `us2423-tools-failed-${randomUUID()}`;
        const emptySlug = `us2423-tools-empty-${randomUUID()}`;
        const sources = [];
        try {
            await createRemote(badSlug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }), "tools-catalog.json": "{ invalid json" });
            const failed = await addSourceThroughSettings(ctx, badSlug, badSlug); sources.push(failed);
            await openHub(ctx, "search"); await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`${badSlug}:`));
            const allFailed = await ctx.app.window.screen.snapshot();
            ctx.expect(allFailed).not.toContain("No toolsets in your repositories");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-search-toolset-${failed.key}-retry"]'))`)).toBe(true);

            await createRemote(emptySlug, {
                "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }),
                "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }),
            });
            sources.push(await addSourceThroughSettings(ctx, emptySlug, emptySlug));
            await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("No toolsets in these catalogs."));
            const empty = await ctx.app.window.screen.snapshot();
            ctx.expect(empty).not.toContain("No toolsets in your repositories");
        } finally {
            for (const source of sources.reverse()) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(badSlug); await removeFixture(emptySlug);
        }
    }, { requires: ["launch", "git"] }),
];
