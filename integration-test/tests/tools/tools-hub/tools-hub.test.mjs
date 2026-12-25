import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { waitRecord } from "../../helpers/catalog-items.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../helpers/git-catalog.mjs";

const HUB_ID = "tools-hub-page";
const HUB_EDITOR = "tools-hub-view";

async function openHub(ctx, tab) {
    const pagesBefore = await ctx.app.pages.all;
    const existed = pagesBefore.some((page) => page.id === HUB_ID);
    const previousTab = existed ? await ctx.app.pages[HUB_ID].editor.activeTab : undefined;
    const previousSearchTab = existed ? await ctx.app.pages[HUB_ID].editor.activeSearchTab : undefined;
    await ctx.app.pages.showToolsHubPage({ tab });
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (pages) => pages.some((page) => page.id === HUB_ID && page.editor === HUB_EDITOR),
    );
    return { existed, previousTab, previousSearchTab };
}

/** Load both on-demand catalogs through the call tree first: a cold load fetches every source (the default one
 *  from GitHub), which can outlast a 10-second screen wait. The hub views then render from the warm cache. */
async function warmCatalogs(ctx) {
    await ctx.call("tools.catalog.refresh", []);
    await ctx.call("siteExtensions.catalog.refresh", []);
}

/** Text of the installed-item details rows. The tree reveals trailing controls on hover (opacity 0 at rest), so a
 *  screen snapshot omits them; the DOM still holds them. */
async function installedDetailsText(ctx) {
    return ctx.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-type="catalog-installed-details"]')].map((element) => element.textContent).join("\\n")`);
}

async function closePage(ctx, pageId) {
    if (!pageId) return;
    try {
        const closed = await ctx.app.pages.closePage(pageId);
        if (closed) {
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (pages) => !pages.some((page) => page.id === pageId),
            );
        }
    } catch {
        // Keep cleanup from replacing the test's original assertion or error.
    }
}

async function closeHub(ctx, ownership) {
    if (!ownership) return;
    if (ownership.existed) {
        try {
            if (ownership.previousTab) await ctx.app.pages[HUB_ID].editor.setTab(ownership.previousTab);
            if (ownership.previousSearchTab) await ctx.app.pages[HUB_ID].editor.setSearchTab(ownership.previousSearchTab);
        } catch {
            // Preserve the test's original result if restoring the prior tab fails.
        }
        return;
    }
    await closePage(ctx, HUB_ID);
}

async function removeFixtureDirectory(ctx, folder) {
    try {
        await ctx.app.fs.removeDir(folder, true);
    } catch {
        // A missing fixture directory is already clean.
    }
}

async function cancelPendingDialog(ctx) {
    try {
        await ctx.call("dialogs[0].cancel", [], { dialog: true });
    } catch {
        // There may be no dialog to cancel.
    }
}

const catalogId = () => `us2420-${randomUUID().slice(0, 8)}`;
const toolManifest = (id, version, description = "Tools hub catalog fixture") => JSON.stringify({
    // The release check requires name === catalog id (EPIC-251 decision 8); the "US-2420 <id>" marker the screen
    // checks look for is carried by the description, which the card also shows.
    schemaVersion: 1, name: id, version, description: `US-2420 ${id} ${description}`,
    tools: [{ name: "echo", description: "Echo fixture", command: "node echo.js", env: ["TOKEN"] }],
});
const toolCatalogFiles = (id, version = "1.0.0") => ({
    "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] }),
    [`tools/${id}/tools-manifest.json`]: toolManifest(id, version),
    [`tools/${id}/echo.js`]: "process.stdin.resume();",
});
const extensionCatalogFiles = (id, version = "1.0.0") => ({
    "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id, path: `site-extensions/${id}` }] }),
    [`site-extensions/${id}/manifest.json`]: JSON.stringify({ name: `US-2420 ${id}`, version, description: "Site extension fixture", hosts: ["hub.example.test"], script: "extension.js" }),
    [`site-extensions/${id}/extension.js`]: "// catalog fixture",
});

async function waitHubDialog(ctx, title) {
    await ctx.waitFor(async (active) => {
        try { return await active.callText("dialogs[0].title", undefined, { dialog: true }); }
        catch { return undefined; }
    }, (value) => value === title, { dialog: true });
}

async function answerHubDialog(ctx, title, answer) {
    await waitHubDialog(ctx, title);
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
}

async function pushToolsetRelease(remote, id, version) {
    const folder = path.join(remote.work, "tools", id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "tools-manifest.json"), toolManifest(id, version, `Description ${version}`), "utf8");
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", `toolset ${version}`]);
    const tag = `tools/${id}/v${version}`;
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main", "--tags"]);
    return tag;
}

async function pushExtensionRelease(remote, id, version) {
    const file = path.join(remote.work, "site-extensions", id, "manifest.json");
    const manifest = { name: `US-2420 ${id}`, version, description: `Extension ${version}`, hosts: ["hub.example.test"], script: "extension.js" };
    await writeFile(file, JSON.stringify(manifest), "utf8");
    await writeFile(path.join(remote.work, "site-extensions", id, "extension.js"), "// updated catalog fixture", "utf8");
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", `extension ${version}`]);
    const tag = `extensions/${id}/v${version}`;
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main", "--tags"]);
    return tag;
}

export default [
    test("Tools & Editors hub opens and its tabs follow API and button selection", async (ctx) => {
        let hubOwnership;
        try {
            hubOwnership = await openHub(ctx, "editors");
            const hubPage = (await ctx.app.pages.all).find((page) => page.id === HUB_ID);
            ctx.expect(hubPage.editor).toBe(HUB_EDITOR);
            ctx.expect(await ctx.app.pages[HUB_ID].editor.activeTab).toBe("editors");

            for (const tab of ["search", "tools", "site-extensions"]) {
                await ctx.app.pages[HUB_ID].editor.setTab(tab);
                ctx.expect(await ctx.app.pages[HUB_ID].editor.activeTab).toBe(tab);
            }

            for (const [label, tab] of [
                ["Editors", "editors"],
                ["Search", "search"],
                ["Tools", "tools"],
                ["Site extensions", "site-extensions"],
            ]) {
                await ctx.app.window.screen.click(`[data-name="tools-hub-tab-${tab}"]`);
                await ctx.waitFor(
                    (activeContext) => activeContext.app.pages[HUB_ID].editor.activeTab,
                    (activeTab) => activeTab === tab,
                );
            }
            ctx.expect(await ctx.app.pages[HUB_ID].editor.activeTab).toBe("site-extensions");
        } finally {
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Hub toolbar retains each tab filter and shares Search text across sub-tabs", async (ctx) => {
        let hubOwnership;
        try {
            hubOwnership = await openHub(ctx, "editors");
            const filter = '[data-name="tools-hub-filter"] input';
            const readFilter = (active) => active.app.window.screen.evaluate("() => { const input = document.querySelector('[data-name=\"tools-hub-filter\"] input'); return { value: input?.value, placeholder: input?.placeholder }; }");
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, "editor query");
            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            ctx.expect((await readFilter(ctx)).value).toBe("");
            ctx.expect((await readFilter(ctx)).placeholder).toBe("Filter tools…");
            await ctx.app.window.screen.type(filter, "no-matching-toolset");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("No tools match."));
            await ctx.app.pages[HUB_ID].editor.setTab("site-extensions");
            ctx.expect((await readFilter(ctx)).value).toBe("");
            await ctx.app.window.screen.type(filter, "extension query");
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("boards");
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, "shared query");
            for (const [tab, placeholder] of [["tools", "Search tools…"], ["site-extensions", "Search site extensions…"], ["boards", "Search boards…"]]) {
                await ctx.app.pages[HUB_ID].editor.setSearchTab(tab);
                const value = await readFilter(ctx);
                ctx.expect(value.value).toBe("shared query");
                ctx.expect(value.placeholder).toBe(placeholder);
            }
            await ctx.app.pages[HUB_ID].editor.setTab("editors");
            ctx.expect((await readFilter(ctx)).value).toBe("editor query");
            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            ctx.expect((await readFilter(ctx)).value).toBe("no-matching-toolset");
            await ctx.app.pages[HUB_ID].editor.setTab("site-extensions");
            ctx.expect((await readFilter(ctx)).value).toBe("extension query");
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            ctx.expect((await readFilter(ctx)).value).toBe("shared query");
        } finally {
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Editors tab lists built-in editors and creates a JSON Grid page", async (ctx) => {
        const initialPages = await ctx.app.pages.all;
        const initialIds = new Set(initialPages.map((page) => page.id));
        let hubOwnership;
        let createdPageId;
        try {
            hubOwnership = await openHub(ctx, "editors");
            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot({ interactive: true }),
                (value) => ["Grid (JSON)", "Grid (CSV)", "Links"].every((label) => value.includes(label)),
            );
            for (const label of ["Grid (JSON)", "Grid (CSV)", "Links"]) {
                ctx.expect(snapshot).toContain(label);
            }

            await ctx.app.window.screen.click(`text=${JSON.stringify("Grid (JSON)")}`);
            const pagesAfterCreate = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (pages) => pages.find((page) => !initialIds.has(page.id) && page.editor === "grid-json"),
            );
            // waitFor returns the polled value (the page list), not the predicate's result.
            const createdPage = pagesAfterCreate.find((page) => !initialIds.has(page.id) && page.editor === "grid-json");
            createdPageId = createdPage.id;
            ctx.expect(createdPage.title).toBe("untitled.grid.json");
            ctx.expect(createdPage.editor).toBe("grid-json");
        } finally {
            await closePage(ctx, createdPageId);
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Tools tab lists a fixture toolset and unregister removes it", async (ctx) => {
        const folder = ctx.fixture("us-2067/toolsets");
        const root = path.join(folder, "ToolsHubProbe");
        let hubOwnership;
        try {
            await removeFixtureDirectory(ctx, folder);
            hubOwnership = await openHub(ctx, "editors");
            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[HUB_ID].editor.activeTab,
                (activeTab) => activeTab === "tools",
            );

            const pending = await ctx.call("tools.createToolset", ["ToolsHubProbe", folder], { dialog: true });
            ctx.expect(pending.pending).toBe(true);
            await ctx.waitFor(
                (activeContext) => activeContext.call("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title === "Register this toolset?",
                { dialog: true },
            );
            ctx.expect(await ctx.call("dialogs[0].toolsetName", undefined, { dialog: true })).toBe("ToolsHubProbe");
            ctx.expect(await ctx.call("dialogs[0].toolsetRoot", undefined, { dialog: true })).toBe(root);
            ctx.expect(await ctx.call("dialogs[0].buttons", undefined, { dialog: true })).toEqual(["Cancel", "Register toolset"]);
            await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });

            const searchResult = await ctx.waitFor(
                (activeContext) => activeContext.app.tools.search(""),
                (result) => result.tools.some((tool) => tool.id === "ToolsHubProbe/echo"),
            );
            ctx.expect(searchResult.tools.some((tool) => tool.id === "ToolsHubProbe/echo")).toBe(true);
            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (value) => value.includes("ToolsHubProbe"),
            );
            ctx.expect(snapshot).toContain("ToolsHubProbe");

            await ctx.call("window.screen.click", [{ text: "ToolsHubProbe" }, { button: "right" }], { dialog: true });
            await ctx.app.window.screen.click('text="Remove"');
            const afterUnregister = await ctx.waitFor(
                (activeContext) => activeContext.app.tools.search(""),
                (result) => !result.tools.some((tool) => tool.id === "ToolsHubProbe/echo"),
            );
            ctx.expect(afterUnregister.tools.some((tool) => tool.id === "ToolsHubProbe/echo")).toBe(false);
        } finally {
            await cancelPendingDialog(ctx);
            try {
                await ctx.app.tools.unregisterToolset(root);
            } catch {
                // Preserve the test failure when the fixture was never registered.
            }
            await removeFixtureDirectory(ctx, folder);
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Site Extensions tab lists an untrusted local fixture", async (ctx) => {
        const folder = ctx.fixture("us-2067/site-extensions");
        const extensionId = "tools-hub-probe";
        const previousPath = await ctx.app.settings.get("site-extensions.path");
        let hubOwnership;
        let created = false;
        try {
            await removeFixtureDirectory(ctx, folder);
            await ctx.app.settings.set("site-extensions.path", folder);
            const result = await ctx.app.siteExtensions.create(extensionId, {
                name: "Tools Hub Probe",
                hosts: ["tools-hub-probe.example.test"],
            });
            created = true;
            ctx.expect(result.id).toBe(extensionId);
            ctx.expect(result.requiresTrust).toBe(true);
            ctx.expect(await ctx.app.fs.exists(result.manifestPath)).toBe(true);
            await ctx.waitFor(
                (activeContext) => activeContext.app.siteExtensions.list(),
                (entries) => entries.some((entry) => entry.id === extensionId && entry.status === "valid" && entry.trustState === "untrusted"),
            );

            hubOwnership = await openHub(ctx, "editors");
            await ctx.app.pages[HUB_ID].editor.setTab("site-extensions");
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[HUB_ID].editor.activeTab,
                (activeTab) => activeTab === "site-extensions",
            );
            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (value) => value.includes("Tools Hub Probe") && value.includes("not trusted"),
            );
            ctx.expect(snapshot).toContain("Tools Hub Probe");
            ctx.expect(snapshot).toContain("not trusted");
            await ctx.call("window.screen.click", [`[data-name="site-extension-remove-${extensionId}"]`], { dialog: true });
            await answerHubDialog(ctx, "Remove site extension", "Delete");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (entries) => !entries.some((entry) => entry.id === extensionId));
            created = false;
        } finally {
            await cancelPendingDialog(ctx);
            if (created) {
                try {
                    const pending = await ctx.call("siteExtensions.remove", [extensionId], { dialog: true });
                    ctx.expect(pending.pending).toBe(true);
                    await ctx.waitFor(
                        (activeContext) => activeContext.call("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                        (title) => title === "Remove site extension",
                        { dialog: true },
                    );
                    ctx.expect(await ctx.call("dialogs[0].buttons", undefined, { dialog: true })).toEqual(["Delete", "Cancel"]);
                    await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
                    await ctx.waitFor(
                        (activeContext) => activeContext.app.siteExtensions.list(),
                        (entries) => !entries.some((entry) => entry.id === extensionId),
                    );
                } catch {
                    // Preserve the test failure; direct fixture cleanup follows.
                }
            }
            await removeFixtureDirectory(ctx, folder);
            try {
                await ctx.app.settings.set("site-extensions.path", previousPath);
            } catch {
                // Preserve the test failure if the setting cannot be restored.
            }
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Search boards shows the no-catalog state and keeps a typed query", async (ctx) => {
        let hubOwnership;
        try {
            hubOwnership = await openHub(ctx, "search");
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[HUB_ID].editor.activeTab,
                (activeTab) => activeTab === "search",
            );
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(
                    "() => Boolean(document.querySelector('[data-name=\"tools-hub-filter\"]'))",
                ),
                Boolean,
            );
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (snapshot) => snapshot.includes("No published boards available."),
            );

            // data-name sits on the Input wrapper; type into its <input>.
            const filter = '[data-name="tools-hub-filter"] input';
            await ctx.app.window.screen.type(filter, "alpha");
            // The seed has an empty catalog, so a query keeps the no-catalog message
            // (SearchBoardsTab.renderCards checks entries before filtered results).
            const typed = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(
                    "() => document.querySelector('[data-name=\"tools-hub-filter\"] input')?.value",
                ),
                (value) => value === "alpha",
            );
            ctx.expect(typed).toBe("alpha");
            const stillEmpty = await ctx.app.window.screen.snapshot();
            ctx.expect(stillEmpty).toContain("No published boards available.");

            await ctx.app.window.screen.clear(filter);
            const emptyAgain = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (snapshot) => snapshot.includes("No published boards available."),
            );
            ctx.expect(emptyAgain).toContain("No published boards available.");
        } finally {
            await closeHub(ctx, hubOwnership);
        }
    }),

    test("Search sub-tabs share a filter, remember selection, and retain partial source failures", async (ctx) => {
        const id = catalogId();
        const slugs = [id, `${id}-duplicate`, `${id}-invalid`, `${id}-extension`];
        const tags = [`tools/${id}/v1.0.0`];
        let hubOwnership;
        let invalidRemote;
        const sources = [];
        try {
            await createRemote(slugs[0], toolCatalogFiles(id), tags);
            await createRemote(slugs[1], toolCatalogFiles(id), tags);
            invalidRemote = await createRemote(slugs[2], { "tools-catalog.json": "{ invalid json" });
            await createRemote(slugs[3], extensionCatalogFiles(`${id}-extension`), [`extensions/${id}-extension/v1.0.0`]);
            for (const slug of slugs) sources.push(await addSourceThroughSettings(ctx, slug, slug));
            await warmCatalogs(ctx);

            hubOwnership = await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            const toolsSnapshot = await ctx.waitFor(
                (active) => active.app.window.screen.snapshot(),
                (snapshot) => snapshot.includes(`US-2420 ${id}`) && snapshot.includes(`${slugs[2]}:`),
            );
            ctx.expect(toolsSnapshot).toContain("also in 1 other repository");
            ctx.expect(toolsSnapshot).toContain("TOKEN");
            const failedSource = sources[2];
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-search-toolset-${failedSource.key}-retry"]'))`)).toBe(true);

            const filter = '[data-name="tools-hub-filter"] input';
            await ctx.app.window.screen.type(filter, "Tools hub catalog fixture");
            const byDescription = await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`));
            ctx.expect(byDescription).toContain(`US-2420 ${id}`);
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, id);
            ctx.expect(await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`))).toContain(id);
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, "US-2420");
            ctx.expect(await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`))).toContain(`US-2420 ${id}`);
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, "no-such-catalog-entry");
            const empty = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.body.textContent ?? ''"),
                (text) => text.includes(`No toolsets match "no-such-catalog-entry".`),
            );
            ctx.expect(empty).toContain(`No toolsets match "no-such-catalog-entry".`);
            await ctx.app.window.screen.clear(filter);

            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
            const extensionSnapshot = await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`${id}-extension`) && snapshot.includes("hub.example.test"));
            ctx.expect(extensionSnapshot).toContain("Site extension fixture");
            await ctx.app.window.screen.clear(filter);
            await ctx.app.window.screen.type(filter, "no-such-extension");
            ctx.expect(await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.body.textContent ?? ''"),
                (text) => text.includes(`No site extensions match "no-such-extension".`),
            )).toContain("No site extensions match");
            await ctx.app.window.screen.clear(filter);
            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            ctx.expect(await ctx.app.pages[HUB_ID].editor.activeSearchTab).toBe("site-extensions");

            await ctx.app.pages[HUB_ID].editor.setSearchTab("boards");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("No published boards available."));
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`));
            // The app has fetched this clone by now; only now inspect its refs.
            ctx.expect(await readRefs(repoPathFor(ctx, sources[0].key))).toContain(`refs/tags/${tags[0]}`);

            const repairedId = `${id}-repaired`;
            const repairedFolder = path.join(invalidRemote.work, "tools", repairedId);
            await mkdir(repairedFolder, { recursive: true });
            await writeFile(path.join(repairedFolder, "tools-manifest.json"), toolManifest(repairedId, "1.0.0"), "utf8");
            await writeFile(path.join(invalidRemote.work, "tools-catalog.json"), JSON.stringify({ schemaVersion: 1, toolsets: [{ id: repairedId, path: `tools/${repairedId}` }] }), "utf8");
            git(["-C", invalidRemote.work, "add", "--all"]);
            git(["-C", invalidRemote.work, "commit", "-m", "repair tools catalog"]);
            const repairedTag = `tools/${repairedId}/v1.0.0`;
            git(["-C", invalidRemote.work, "tag", repairedTag]);
            git(["-C", invalidRemote.work, "push", "origin", "main"]);
            git(["-C", invalidRemote.work, "push", "origin", repairedTag]);
            await ctx.app.window.screen.click(`[data-name="catalog-search-toolset-${failedSource.key}-retry"]`);
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(repairedId));
            ctx.expect(await readRefs(repoPathFor(ctx, failedSource.key))).toContain(`refs/tags/${repairedTag}`);
        } finally {
            await closeHub(ctx, hubOwnership);
            for (const source of sources) await removeSourceThroughSettings(ctx, source.key);
            for (const slug of slugs) await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("Search toolset card installs, updates, and tracks installed-tab actions", async (ctx) => {
        const id = catalogId();
        const slug = `${id}-install`;
        let source;
        let hubOwnership;
        let installed = false;
        try {
            const remote = await createRemote(slug, toolCatalogFiles(id), [`tools/${id}/v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await warmCatalogs(ctx);
            hubOwnership = await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`));

            await ctx.call("window.screen.click", [`[data-name="catalog-search-toolset-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Install toolset?", "Cancel");
            const afterCancel = await ctx.app.tools.search(id);
            ctx.expect(afterCancel.tools.some((tool) => tool.id === `${id}/echo`)).toBe(false);

            await ctx.call("window.screen.click", [`[data-name="catalog-search-toolset-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Install toolset?", "Install…");
            await ctx.waitFor((active) => active.app.tools.search(id), (result) => result.tools.some((tool) => tool.id === `${id}/echo`));
            installed = true;
            const data = path.dirname(path.dirname(path.dirname(repoPathFor(ctx, source.key))));
            const registry = path.join(data, "installedToolsets.json");
            await ctx.waitFor(async () => JSON.parse(await readFile(registry, "utf8")).find((record) => record.id === id), (record) => record?.version === "1.0.0");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Installed"));

            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            const installedTab = await ctx.waitFor(() => installedDetailsText(ctx), (text) => text.includes("Installed from") && text.includes("v1.0.0"));
            ctx.expect(installedTab).toContain("Installed from");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-remove-${id}"]'))`)).toBe(true);
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");

            await pushToolsetRelease(remote, id, "1.1.0");
            await ctx.app.window.screen.click('[data-name="tools-hub-search-refresh"]');
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Update…"));
            await ctx.app.pages[HUB_ID].editor.setTab("tools");
            const updateLabel = await ctx.waitFor(() => installedDetailsText(ctx), (text) => text.includes("Update to v1.1.0"));
            ctx.expect(updateLabel).toContain("Update to v1.1.0");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="catalog-toolset-update-${id}"]'))`)).toBe(true);
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.call("window.screen.click", [`[data-name="catalog-search-toolset-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Update toolset?", "Update…");
            await ctx.waitFor(async () => JSON.parse(await readFile(registry, "utf8")).find((record) => record.id === id), (record) => record?.version === "1.1.0", { timeout: 60000 });
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Installed"));
            ctx.expect(await readRefs(repoPathFor(ctx, source.key))).toContain("refs/tags/tools/" + id + "/v1.1.0");
        } finally {
            await cancelPendingDialog(ctx);
            if (installed && source) {
                try {
                    await ctx.call("tools.catalog.uninstall", [id], { dialog: true });
                    await answerHubDialog(ctx, "Remove toolset?", "Delete");
                    await ctx.waitFor((active) => active.app.tools.search(""), (result) => !result.tools.some((tool) => tool.id.startsWith(`${id}/`)));
                } catch { /* Profile cleanup is the final boundary. */ }
            }
            await closeHub(ctx, hubOwnership);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("Search site extension card installs, updates, and preserves installed source details", async (ctx) => {
        const id = catalogId();
        const slug = `${id}-extension`;
        let source;
        let hubOwnership;
        let installed = false;
        try {
            const remote = await createRemote(slug, extensionCatalogFiles(id), [`extensions/${id}/v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await warmCatalogs(ctx);
            hubOwnership = await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes(`US-2420 ${id}`));

            await ctx.call("window.screen.click", [`[data-name="catalog-search-siteExtension-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Install site extension?", "Cancel");
            ctx.expect((await ctx.app.siteExtensions.list()).some((entry) => entry.id === id)).toBe(false);

            await ctx.call("window.screen.click", [`[data-name="catalog-search-siteExtension-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Install site extension?", "Install…");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (entries) => entries.some((entry) => entry.id === id && entry.version === "1.0.0"));
            installed = true;
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Installed"));

            await ctx.app.pages[HUB_ID].editor.setTab("site-extensions");
            const installedSnapshot = await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Installed from") && snapshot.includes("v1.0.0"));
            ctx.expect(installedSnapshot).toContain("hub.example.test");
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");

            await pushExtensionRelease(remote, id, "1.1.0");
            await ctx.app.window.screen.click('[data-name="tools-hub-search-refresh"]');
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Update…"));
            await ctx.app.pages[HUB_ID].editor.setTab("site-extensions");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Update to v1.1.0"));
            await ctx.app.pages[HUB_ID].editor.setTab("search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("site-extensions");
            await ctx.call("window.screen.click", [`[data-name="catalog-search-siteExtension-${id}"]`], { dialog: true });
            await answerHubDialog(ctx, "Update site extension?", "Update…");
            await ctx.waitFor((active) => active.app.siteExtensions.list(), (entries) => entries.some((entry) => entry.id === id && entry.version === "1.1.0"), { timeout: 60000 });
            // The record follows the files: a removal before that is refused as "changed".
            await waitRecord(ctx, "installedSiteExtensions.json", id, (record) => record?.version === "1.1.0");
            ctx.expect(await readRefs(repoPathFor(ctx, source.key))).toContain(`refs/tags/extensions/${id}/v1.1.0`);
        } finally {
            await cancelPendingDialog(ctx);
            if (installed) {
                try {
                    await ctx.call("siteExtensions.remove", [id], { dialog: true });
                    await answerHubDialog(ctx, "Remove site extension", "Delete");
                    await ctx.waitFor((active) => active.app.siteExtensions.list(), (entries) => !entries.some((entry) => entry.id === id));
                } catch { /* Profile cleanup is the final boundary. */ }
            }
            await closeHub(ctx, hubOwnership);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("a duplicate catalog card keeps updates tied to its installed non-primary source", async (ctx) => {
        const id = catalogId();
        const slugs = [`${id}-primary`, `${id}-installed`];
        const sources = [];
        let installedRemote;
        let hubOwnership;
        let installed = false;
        try {
            for (const slug of slugs) {
                const remote = await createRemote(slug, toolCatalogFiles(id), [`tools/${id}/v1.0.0`]);
                if (slug === slugs[1]) installedRemote = remote;
                sources.push(await addSourceThroughSettings(ctx, slug, slug));
            }
            await warmCatalogs(ctx);
            hubOwnership = await openHub(ctx, "search");
            await ctx.app.pages[HUB_ID].editor.setSearchTab("tools");
            await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("also in 1 other repository"));
            await ctx.call("tools.catalog.install", [id, { sourceKey: sources[1].key }], { dialog: true });
            await answerHubDialog(ctx, "Install toolset?", "Install…");
            await ctx.waitFor((active) => active.app.tools.search(id), (result) => result.tools.some((tool) => tool.id === `${id}/echo`));
            installed = true;

            if (!installedRemote) throw new Error("The installed catalog remote was not initialized.");
            await pushToolsetRelease(installedRemote, id, "1.1.0");
            await ctx.app.window.screen.click('[data-name="tools-hub-search-refresh"]');
            const card = await ctx.waitFor((active) => active.app.window.screen.snapshot(), (snapshot) => snapshot.includes("Installed from") && snapshot.includes("Update…"));
            ctx.expect(card).toContain(slugs[1]);
            await ctx.call("window.screen.click", [`[data-name="catalog-search-toolset-${id}"]`], { dialog: true });
            await waitHubDialog(ctx, "Update toolset?");
            const confirmation = await ctx.callText("dialogs[0].message", undefined, { dialog: true });
            ctx.expect(confirmation).toContain(slugs[1]);
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            ctx.expect(await readRefs(repoPathFor(ctx, sources[1].key))).toContain(`refs/tags/tools/${id}/v1.1.0`);
        } finally {
            await cancelPendingDialog(ctx);
            if (installed) {
                try {
                    await ctx.call("tools.catalog.uninstall", [id], { dialog: true });
                    await answerHubDialog(ctx, "Remove toolset?", "Delete");
                    await ctx.waitFor((active) => active.app.tools.search(""), (result) => !result.tools.some((tool) => tool.id.startsWith(`${id}/`)));
                } catch { /* Profile cleanup is the final boundary. */ }
            }
            await closeHub(ctx, hubOwnership);
            for (const source of sources) await removeSourceThroughSettings(ctx, source.key);
            for (const slug of slugs) await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),
];
