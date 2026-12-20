import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repositoryMenuAction, waitForSourceRow } from "../../helpers/git-catalog.mjs";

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
    return JSON.stringify({ schemaVersion: 1, name: id, version, description: "Repository fixture", tools: [] });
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
    test("opening Search does not load the on-demand catalogs", async (ctx) => {
        await openHub(ctx, "search");
        await ctx.app.pages[HUB_ID].editor.setSearchTab("boards");
        await ctx.waitFor((active) => active.app.pages[HUB_ID].editor.activeTab, (tab) => tab === "search");
        const defaultKey = await ctx.waitFor(
            (active) => active.app.window.screen.evaluate("() => [...document.querySelectorAll('[data-part=\"repository-row\"]')].find((row) => row.textContent.includes('(default)'))?.dataset.sourceKey"),
            Boolean,
        );
        await ctx.app.window.screen.click(`[data-name="repositories-source-${defaultKey}"]`);
        const details = await ctx.app.window.screen.evaluate("() => document.querySelector('[data-part=\"repository-details\"]')?.textContent ?? ''");
        ctx.expect(details).toContain("(default)");
        ctx.expect(details).not.toContain("toolset");
        ctx.expect(details).not.toContain("site extension");
    }, { requires: ["launch", "git"] }),

    test("Search manages ordered sources and refreshes counts through the existing caches", async (ctx) => {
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
            await openHub(ctx, "search");
            await warmCatalogs(ctx);
            await waitForSourceRow(ctx, source.key);
            await ctx.app.window.screen.click(`[data-name="repositories-source-${source.key}"]`);
            const detailsText = (active) => active.app.window.screen.evaluate("() => document.querySelector('[data-part=\"repository-details\"]')?.textContent ?? ''");
            const text = await ctx.waitFor(detailsText, (value) => value.includes("1 board") && value.includes("1 toolset"));
            ctx.expect(text).toContain(slug);
            ctx.expect(text).toMatch(/\d{4}.*\d{1,2}:\d{2}/);

            await addToolRelease(remote, `us2423-extra-${randomUUID().slice(0, 8)}`, "1.0.0");
            await repositoryMenuAction(ctx, source.key, "Refresh");
            const refreshed = await ctx.waitFor(detailsText, (value) => value.includes("2 toolsets"), { timeout: 60000 });
            ctx.expect(refreshed).toContain("1 board");
            ctx.expect(refreshed).toMatch(/\d{4}.*\d{1,2}:\d{2}/);

            const rowKeys = (active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`);
            await repositoryMenuAction(ctx, source.key, "Move up");
            await ctx.waitFor(rowKeys, (keys) => keys[0] === source.key);
            await repositoryMenuAction(ctx, source.key, "Move down");
            await ctx.waitFor(rowKeys, (keys) => keys[1] === source.key);
            await repositoryMenuAction(ctx, source.key, "Move up");
            await ctx.waitFor(rowKeys, (keys) => keys[0] === source.key);
            await repositoryMenuAction(ctx, source.key, "Disable");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.dataset.disabled`), (value) => value === "true");
            const disabledDetails = await ctx.waitFor(detailsText, (value) => value.includes("Disabled") && !value.includes("2 toolsets"));
            ctx.expect(disabledDetails).toContain("Disabled");
            await repositoryMenuAction(ctx, source.key, "Enable");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${source.key}"]')?.dataset.disabled`), (value) => value === "false");
            await ctx.waitFor(detailsText, (value) => !value.includes("2 toolsets"));

            await repositoryMenuAction(ctx, source.key, "Remove");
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

    test("Search distinguishes absent kinds and its Add action opens the dialog", async (ctx) => {
        await warmCatalogs(ctx);
        await openHub(ctx, "search");
        for (const [tab, message] of [["tools", "No toolsets in your repositories"], ["site-extensions", "No site extensions in your repositories"]]) {
            await ctx.app.pages[HUB_ID].editor.setSearchTab(tab);
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.body.textContent"), (text) => text.includes(message));
            await ctx.call("window.screen.click", ['[data-part="search-body"] [data-name="repositories-add-open"]'], { dialog: true });
            await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => Boolean(document.querySelector('[data-name=\"add-repository-dialog\"] [data-name=\"board-catalog-url\"]'))"], { dialog: true }), Boolean, { dialog: true });
            await ctx.call("window.screen.click", ['[data-name="repositories-add-cancel"]'], { dialog: true });
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => !document.querySelector('[data-name=\"add-repository-dialog\"]')"), Boolean);
        }
    }, { requires: ["launch", "git"] }),

    test("Settings retains Catalogs discovery and navigates to Search", async (ctx) => {
        await ctx.app.settings.highlight("board-catalogs");
        await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\"settings-section-board-catalogs\"]'))"), Boolean);
        await ctx.app.window.screen.click('[data-name="settings-open-repositories"]');
        await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === HUB_ID && page.editor === HUB_EDITOR));
        const tab = await ctx.app.pages[HUB_ID].editor.activeTab;
        ctx.expect(tab).toBe("search");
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
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="tools-hub-footer"] [data-name="catalog-search-siteExtension-${failed.key}-retry"]'))`)).toBe(true);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="tools-hub-status"]')?.dataset.tone`)).toBe("error");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("boards");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-name="catalog-search-siteExtension-${failed.key}-retry"]')`)).toBe(true);
            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="tools-hub-footer"] [data-name="catalog-search-siteExtension-${failed.key}-retry"]'))`), Boolean);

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
