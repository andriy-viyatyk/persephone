import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor, repositoryMenuAction, sourceKeyFor, sourceUrl, waitForSourceRow } from "../../helpers/git-catalog.mjs";
import { confirmedCall, readRecords, toolsetCatalog, toolsetFiles } from "../../helpers/catalog-items.mjs";
import { denyAccess, restoreAccess } from "../../helpers/deny-access.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";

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


// US-2620: the repository list file and the clone folders of the isolated test profile.
const MARKER = "discard-allowed";
const CUT = '{"cut';

const listPath = (ctx) => path.join(path.dirname(ctx.fixture(".")), "data", "board-catalog-sources.json");
const sourceFolder = (ctx, key) => path.dirname(repoPathFor(ctx, key));
const marker = (ctx, key) => path.join(sourceFolder(ctx, key), MARKER);
const readList = async (ctx) => JSON.parse(await readFile(listPath(ctx), "utf8"));
const entryOf = (list, slug) => list.sources.find((entry) => entry.url === sourceUrl(slug));
const badCopies = async (ctx) => (await readdir(path.dirname(listPath(ctx))))
    .filter((name) => name.startsWith("board-catalog-sources.json.") && name.endsWith(".bad"));
const alertMessages = async (ctx) => (await ctx.app.ui.alerts.list()).map((alert) => alert.message);
/** Close the persistent messages, as a user does: they cover the buttons at the top of the page. */
const dismissAlerts = (ctx) => ctx.app.ui.alerts.closeAll();
const emptyCatalog = () => ({ "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }) });

const rowKeys = (ctx) => ctx.app.window.screen.evaluate(
    `() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`);

/** Open Search and return the repository keys once the list, with its default, is shown. */
async function shownRows(ctx) {
    await openHub(ctx, "search");
    await ctx.waitFor((active) => active.app.window.screen.evaluate(
        `() => [...document.querySelectorAll('[data-part="repository-row"]')].some((row) => row.textContent.includes("(default)"))`), Boolean);
    return rowKeys(ctx);
}

/** The repository list text, or undefined while the file does not exist. */
async function originalList(ctx) {
    return existsSync(listPath(ctx)) ? readFile(listPath(ctx), "utf8") : undefined;
}

/** Restart with the list the test started with, without the folders and `.bad` copies the test made. */
async function restoreRepositories(ctx, original, slugs, keys = []) {
    await ctx.restartApp(async () => {
        if (original === undefined) await rm(listPath(ctx), { force: true });
        else await writeFile(listPath(ctx), original, "utf8");
        for (const key of [...slugs.map((slug) => sourceKeyFor(sourceUrl(slug))), ...keys]) {
            await rm(sourceFolder(ctx, key), { recursive: true, force: true });
        }
        for (const name of await badCopies(ctx)) await rm(path.join(path.dirname(listPath(ctx)), name), { force: true });
    });
    try { await ctx.app.ui.alerts.closeAll(); } catch { /* cleanup */ }
    try { await ctx.app.pages.closePage(HUB_ID); } catch { /* not open */ }
    for (const slug of slugs) await removeFixture(slug);
}

/** Choose Remove for a repository, confirm, and wait until the row is gone or the Hub reports an error. */
async function removeAndSettle(ctx, key) {
    await openHub(ctx, "search");
    await waitForSourceRow(ctx, key);
    // The error of an earlier attempt stays in the status line until this one finishes.
    const earlier = await ctx.app.window.screen.evaluate(`() => document.querySelector('[data-name="tools-hub-status"]')?.textContent ?? ""`);
    await repositoryMenuAction(ctx, key, "Remove");
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title.startsWith("Remove "), { dialog: true });
    await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
    return ctx.waitFor((active) => active.app.window.screen.evaluate(`() => ({
        listed: Boolean(document.querySelector('[data-name="repositories-source-${key}"]')),
        error: document.querySelector('[data-name="tools-hub-status"]')?.dataset.tone === "error"
            ? document.querySelector('[data-name="tools-hub-status"]').textContent : "",
    })`), (state) => !state.listed || Boolean(state.error) && state.error !== earlier, { timeout: 60000 });
}

async function indexFiles(ctx, key) {
    const root = path.join(repoPathFor(ctx, key), "catalog-index");
    const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name)).sort();
    return Promise.all(files.map(async (file) => [path.relative(root, file), await readFile(file, "base64")]));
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

    test("US-2620: a damaged entry costs only itself", async (ctx) => {
        const [slugA, slugB, slugC] = ["a", "b", "c"].map((label) => `us2620-${label}-${randomUUID().slice(0, 8)}`);
        const keyB = sourceKeyFor(sourceUrl(slugB));
        const original = await originalList(ctx);
        try {
            for (const slug of [slugA, slugB, slugC]) await createRemote(slug, emptyCatalog());
            const a = await addSourceThroughSettings(ctx, slugA, slugA);
            await addSourceThroughSettings(ctx, slugB, slugB);
            await ctx.restartApp(async () => {
                const list = await readList(ctx);
                entryOf(list, slugA)["x-note"] = "kept";
                entryOf(list, slugB).enabled = "yes";
                await writeFile(listPath(ctx), JSON.stringify(list), "utf8");
            });

            const rows = await shownRows(ctx);
            ctx.expect(rows).toContain(a.key);
            ctx.expect(rows).not.toContain(keyB);
            ctx.expect(await badCopies(ctx)).toEqual([]);
            const alerts = await ctx.waitFor((active) => alertMessages(active), (messages) => messages.some((message) => message.includes(`catalog.test/${slugB}`)));
            ctx.expect(alerts.filter((message) => message.includes("repository list"))).toHaveLength(1);
            await dismissAlerts(ctx);
            const damaged = JSON.stringify(entryOf(await readList(ctx), slugB));

            await addSourceThroughSettings(ctx, slugC, slugC);
            ctx.expect(existsSync(repoPathFor(ctx, keyB))).toBe(true);

            await openHub(ctx, "search");
            await repositoryMenuAction(ctx, a.key, "Move up");
            await ctx.waitFor((active) => rowKeys(active), (keys) => keys[0] === a.key);
            await repositoryMenuAction(ctx, a.key, "Disable");
            await ctx.waitFor(async () => entryOf(await readList(ctx), slugA)?.enabled, (value) => value === false);
            await repositoryMenuAction(ctx, a.key, "Enable");
            await ctx.waitFor(async () => entryOf(await readList(ctx), slugA)?.enabled, (value) => value === true);
            const list = await readList(ctx);
            ctx.expect(entryOf(list, slugA)["x-note"]).toBe("kept");
            ctx.expect(JSON.stringify(entryOf(list, slugB))).toBe(damaged);

            // No restart: the cleanup of this session ran when C was added, so only the add of B sees the marker.
            const kept = path.join(repoPathFor(ctx, keyB), "us2620-keep");
            await writeFile(marker(ctx, keyB), "add", "utf8");
            await writeFile(kept, "kept", "utf8");
            const again = await addSourceThroughSettings(ctx, slugB, slugB);
            ctx.expect(again.error).toBeUndefined();
            await waitForSourceRow(ctx, keyB);
            ctx.expect(existsSync(kept)).toBe(true);
            ctx.expect(existsSync(marker(ctx, keyB))).toBe(false);

            ctx.expect((await removeAndSettle(ctx, keyB)).listed).toBe(false);
            ctx.expect(entryOf(await readList(ctx), slugB)).toBeUndefined();
            ctx.expect(existsSync(sourceFolder(ctx, keyB))).toBe(false);
        } finally {
            await restoreRepositories(ctx, original, [slugA, slugB, slugC]);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2620: an unreadable list deletes no clone, and adding again reuses it", async (ctx) => {
        const [slugA, slugC, slugD] = ["a", "c", "d"].map((label) => `us2620-${label}-${randomUUID().slice(0, 8)}`);
        const id = `us2620-tool-${randomUUID().slice(0, 8)}`;
        const keyA = sourceKeyFor(sourceUrl(slugA));
        const original = await originalList(ctx);
        let installed = false;
        try {
            await createRemote(slugA, { "tools-catalog.json": toolsetCatalog(id), ...toolsetFiles(id, "1.0.0") }, [`tools/${id}/v1.0.0`]);
            for (const slug of [slugC, slugD]) await createRemote(slug, emptyCatalog());
            await addSourceThroughSettings(ctx, slugA, slugA);
            await confirmedCall(ctx, "tools.catalog.install", [id], "Install toolset?", "Install…");
            installed = true;
            await ctx.waitFor((active) => active.app.tools.search(id), (value) => value.tools.some((tool) => tool.id === `${id}/fixture`));
            const index = await indexFiles(ctx, keyA);
            ctx.expect(index.length).toBeGreaterThan(0);

            await ctx.restartApp(() => writeFile(listPath(ctx), CUT, "utf8"));
            ctx.expect(await shownRows(ctx)).toHaveLength(1);
            ctx.expect(await badCopies(ctx)).toHaveLength(1);
            await ctx.waitFor((active) => alertMessages(active), (messages) => messages.some((message) => message.includes("board catalog sources could not be read")));
            await dismissAlerts(ctx);

            await addSourceThroughSettings(ctx, slugC, slugC);
            ctx.expect(existsSync(repoPathFor(ctx, keyA))).toBe(true);
            await ctx.restartApp();
            await addSourceThroughSettings(ctx, slugD, slugD);
            ctx.expect(existsSync(repoPathFor(ctx, keyA))).toBe(true);

            const again = await addSourceThroughSettings(ctx, slugA, slugA);
            ctx.expect(again.error).toBeUndefined();
            ctx.expect(await indexFiles(ctx, keyA)).toEqual(index);
            await ctx.app.pages.showToolsHubPage({ tab: "tools" });
            const sourceText = await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="catalog-toolset-remove-${id}"]')?.closest('[data-type="catalog-installed-details"]')?.querySelector('[data-part="source-version"]')?.textContent ?? ''`), Boolean);
            ctx.expect(sourceText).toContain(slugA);
            const results = await ctx.call("tools.catalog.search", []);
            ctx.expect(JSON.stringify(results.find((result) => result.sourceKey === keyA))).toContain(id);
        } finally {
            if (installed) {
                try {
                    await confirmedCall(ctx, "tools.catalog.uninstall", [id], "Remove toolset?", "Delete");
                    await ctx.waitFor(async () => (await readRecords(ctx, "installedToolsets.json")).some((record) => record.id === id), (present) => present === false);
                } catch { /* the profile reset is the last cleanup */ }
            }
            await restoreRepositories(ctx, original, [slugA, slugC, slugD]);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2620: a newer list without the default repository is read", async (ctx) => {
        const slug = `us2620-a-${randomUUID().slice(0, 8)}`;
        const original = await originalList(ctx);
        try {
            await createRemote(slug, emptyCatalog());
            const a = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.restartApp(async () => {
                const list = await readList(ctx);
                await writeFile(listPath(ctx), JSON.stringify({ version: 3, "x-top": "kept", sources: [entryOf(list, slug)] }), "utf8");
            });
            const rows = await shownRows(ctx);
            ctx.expect(rows).toContain(a.key);
            ctx.expect(rows).toHaveLength(2);
            ctx.expect(await badCopies(ctx)).toEqual([]);

            await repositoryMenuAction(ctx, a.key, "Move down");
            await ctx.waitFor((active) => rowKeys(active), (keys) => keys[1] === a.key);
            const list = await readList(ctx);
            ctx.expect(list.version).toBe(3);
            ctx.expect(list["x-top"]).toBe("kept");
        } finally {
            await restoreRepositories(ctx, original, [slug]);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2620: only a marked folder is cleaned up", async (ctx) => {
        const slug = `us2620-a-${randomUUID().slice(0, 8)}`;
        const [marked, unmarked] = [randomBytes(8).toString("hex"), randomBytes(8).toString("hex")];
        const original = await originalList(ctx);
        try {
            await createRemote(slug, emptyCatalog());
            await ctx.restartApp(async () => {
                for (const key of [marked, unmarked]) {
                    await mkdir(sourceFolder(ctx, key), { recursive: true });
                    await writeFile(path.join(sourceFolder(ctx, key), "leftover.txt"), "fixture", "utf8");
                }
                await writeFile(marker(ctx, marked), "add", "utf8");
            });
            const added = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(added.error).toBeUndefined();
            ctx.expect(existsSync(sourceFolder(ctx, marked))).toBe(false);
            ctx.expect(existsSync(path.join(sourceFolder(ctx, unmarked), "leftover.txt"))).toBe(true);
        } finally {
            await restoreRepositories(ctx, original, [slug], [marked, unmarked]);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2620: a failed add keeps a clone that was there", async (ctx) => {
        const slug = `us2620-a-${randomUUID().slice(0, 8)}`;
        const unknown = `us2620-unknown-${randomUUID().slice(0, 8)}`;
        const original = await originalList(ctx);
        try {
            await createRemote(slug, emptyCatalog());
            const a = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.restartApp(() => writeFile(listPath(ctx), CUT, "utf8"));
            await shownRows(ctx);
            await ctx.waitFor((active) => alertMessages(active), (messages) => messages.some((message) => message.includes("board catalog sources could not be read")));
            await dismissAlerts(ctx);
            await removeFixture(slug);
            const again = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(Boolean(again.error)).toBe(true);
            ctx.expect(existsSync(repoPathFor(ctx, a.key))).toBe(true);

            const missing = await addSourceThroughSettings(ctx, unknown, unknown);
            ctx.expect(Boolean(missing.error)).toBe(true);
            ctx.expect(existsSync(sourceFolder(ctx, missing.key))).toBe(false);
        } finally {
            await restoreRepositories(ctx, original, [slug, unknown]);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2620: a removal with a locked file is finished at the next start", async (ctx) => {
        const [slugA, slugB] = ["a", "b"].map((label) => `us2620-${label}-${randomUUID().slice(0, 8)}`);
        const original = await originalList(ctx);
        let release;
        try {
            for (const slug of [slugA, slugB]) await createRemote(slug, emptyCatalog());
            const a = await addSourceThroughSettings(ctx, slugA, slugA);
            release = await lockFile(path.join(repoPathFor(ctx, a.key), "config"));
            const state = await removeAndSettle(ctx, a.key);
            ctx.expect(state).toEqual({ listed: false, error: "" });
            ctx.expect(existsSync(sourceFolder(ctx, a.key))).toBe(true);
            ctx.expect(existsSync(marker(ctx, a.key))).toBe(true);
            await release();
            release = undefined;

            await ctx.restartApp();
            await addSourceThroughSettings(ctx, slugB, slugB);
            ctx.expect(existsSync(sourceFolder(ctx, a.key))).toBe(false);
        } finally {
            if (release) await release();
            await restoreRepositories(ctx, original, [slugA, slugB]);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2620: a removal that cannot mark the folder deletes nothing", async (ctx) => {
        const slug = `us2620-a-${randomUUID().slice(0, 8)}`;
        const original = await originalList(ctx);
        let denied;
        try {
            await createRemote(slug, emptyCatalog());
            const a = await addSourceThroughSettings(ctx, slug, slug);
            denied = sourceFolder(ctx, a.key);
            denyAccess(denied, "(WD)");
            const state = await removeAndSettle(ctx, a.key);
            ctx.expect({ listed: state.listed, clone: existsSync(path.join(repoPathFor(ctx, a.key), "config")) }).toEqual({ listed: true, clone: true });
            ctx.expect(state.error).toContain("Could not remove");

            restoreAccess(denied);
            ctx.expect((await removeAndSettle(ctx, a.key)).listed).toBe(false);
            ctx.expect(existsSync(denied)).toBe(false);
        } finally {
            if (denied) restoreAccess(denied);
            await restoreRepositories(ctx, original, [slug]);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2620: a locked list is read again", async (ctx) => {
        const slug = `us2620-a-${randomUUID().slice(0, 8)}`;
        const original = await originalList(ctx);
        let release;
        try {
            await createRemote(slug, emptyCatalog());
            // Make sure the list file is there to be locked.
            await shownRows(ctx);
            const before = await readFile(listPath(ctx), "utf8");
            await ctx.restartApp(async () => { release = await lockFile(listPath(ctx)); });
            await openHub(ctx, "search");
            const refused = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(Boolean(refused.error)).toBe(true);
            await release();
            release = undefined;
            ctx.expect(await readFile(listPath(ctx), "utf8")).toBe(before);

            const added = await addSourceThroughSettings(ctx, slug, slug);
            ctx.expect(added.error).toBeUndefined();
            ctx.expect(Boolean(entryOf(await readList(ctx), slug))).toBe(true);
        } finally {
            if (release) await release();
            await restoreRepositories(ctx, original, [slug]);
        }
    }, { requires: ["launch", "git", "windows"] }),
];
