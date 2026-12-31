import { rmSync, symlinkSync, unlinkSync } from "node:fs";
import { pathsAreCaseInsensitive } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import {
    chooseTreeMenuItem,
    closeExplorerFixture,
    deniedReadCode,
    denyRead,
    elementText,
    openTreeContextMenu,
    openExplorerFixture,
} from "../../helpers/sidebar-helpers.mjs";
import { shellPagePath } from "../../helpers/shell-helpers.mjs";

const QUERY_INPUT = '[data-type="file-search"] .fs-query-row input';
const EXCLUDE_INPUT = '[data-type="file-search"] input[placeholder^="Exclude"]';

/** The `filePath` of the file rows, sorted. */
const filePaths = (rows) => (rows ?? []).filter((row) => row.type === "file").map((row) => row.filePath).sort();

/** Line rows on screen; pooled rows that are parked are not counted. */
const shownLineRows = (ctx) => ctx.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="file-search"] .fs-line-row'))
    .filter((row) => row.getClientRects().length && row.checkVisibility({ visibilityProperty: true })).length`);

const waitForLineRows = (ctx, count) => ctx.waitFor(() => shownLineRows(ctx), (value) => value === count,
    { message: `${count} line rows are shown` });

// By its text: the row has no `title` while the mouse is on it, because the tooltip has it then.
const clickChevron = (ctx, fileName) => ctx.app.window.screen.click(
    `[data-type="file-search"] .fs-file-row:has-text("${fileName}") >> .fs-file-icon`);

async function openSearchPanel(ctx, fixture) {
    await fixture.pageRoot.panels.explorer.openSearch();
    await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
}

/** Wait until the finished search has listed exactly these files. */
const waitForFiles = (ctx, searchPath, expected) => ctx.waitFor(async () => filePaths(await searchPath.results),
    (files) => JSON.stringify(files) === JSON.stringify([...expected].sort()),
    { timeout: 15000, message: `the search lists ${expected.join(", ")}` });

export default [
    test("Explorer name search filters entries and restores expanded folders when cleared", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2040/search-file-names", {
            "matching-notes.txt": "Matching filename.\n",
            "unrelated.txt": "This filename should be filtered out.\n",
            "nested/inside.txt": "Nested file should reappear after clearing search.\n",
        });
        try {
            await fixture.pageRoot.panels.explorer.expand(ctx.fixture("us-2040/search-file-names/nested"));
            const expandedSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "inside.txt"'),
            );
            ctx.expect(expandedSnapshot).toContain('treeitem "inside.txt"');

            await ctx.app.window.screen.pressKey("Control+f", { target: '[data-type="tree-provider-view"]' });
            await ctx.app.window.screen.type('[data-name="tree-provider-search-input"] input', "matching");

            const filteredSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "matching-notes.txt"'),
            );
            ctx.expect(filteredSnapshot).toContain('treeitem "matching-notes.txt"');
            ctx.expect(filteredSnapshot.includes('treeitem "unrelated.txt"')).toBe(false);
            ctx.expect(filteredSnapshot.includes('treeitem "inside.txt"')).toBe(false);

            await ctx.app.window.screen.pressKey("Escape");
            const restoredSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "unrelated.txt"'),
            );
            ctx.expect(restoredSnapshot).toContain('treeitem "matching-notes.txt"');
            ctx.expect(restoredSnapshot).toContain('treeitem "unrelated.txt"');
            ctx.expect(restoredSnapshot).toContain('treeitem "inside.txt"');
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("Search in Folder limits content results to the selected folder", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2040/search-folder-scope", {
            "inside-only/inside.txt": "A shared scope-token is here.\n",
            "outside.txt": "A shared scope-token is outside the folder.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        const scopeFolder = ctx.fixture("us-2040/search-folder-scope/inside-only");
        const insideFile = ctx.fixture("us-2040/search-folder-scope/inside-only/inside.txt");
        try {
            await openTreeContextMenu(ctx, "inside-only");
            await chooseTreeMenuItem(ctx, "search-in-folder");
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            ctx.expect(await ctx.waitFor(() => searchPath.searchFolder, (folder) => folder === scopeFolder)).toBe(scopeFolder);

            await ctx.app.window.screen.type('[data-type="file-search"] .fs-query-row input', "scope-token");
            const results = await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.some((row) => row.type === "line" && row.lineText.includes("scope-token")),
            );
            const files = results.filter((row) => row.type === "file").map((row) => row.filePath);
            ctx.expect(files).toEqual([insideFile]);
            ctx.expect(files.includes(ctx.fixture("us-2040/search-folder-scope/outside.txt"))).toBe(false);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("a failed search says it failed", async (ctx) => {
        const folder = "us-2471/search-failed";
        const lockedFolder = ctx.fixture(`${folder}/locked`);
        const insidePath = ctx.fixture(`${folder}/locked/inside.txt`);
        const query = '[data-type="file-search"] .fs-query-row input';
        let fixture;
        let restore;
        try {
            fixture = await openExplorerFixture(ctx, folder, {
                "locked/inside.txt": "A needle-token in a folder that cannot be listed.\n",
            });
            const searchPath = ctx.app.pages[fixture.pageId].panels.search;
            await openTreeContextMenu(ctx, "locked");
            await chooseTreeMenuItem(ctx, "search-in-folder");
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.waitFor(() => searchPath.searchFolder, (value) => value === lockedFolder);
            restore = await denyRead(lockedFolder);
            await ctx.app.window.screen.type(query, "needle-token");

            const status = () => elementText(ctx, '[data-type="file-search"] .fs-status');
            await ctx.waitFor(status, (text) => text.startsWith("Search failed:"),
                { timeout: 15000, message: "the status line says the search failed" });
            ctx.expect(await status()).toContain(deniedReadCode);
            ctx.expect(await ctx.app.window.screen.evaluate(
                "() => Boolean(document.querySelector('[data-type=file-search] .fs-empty')?.offsetParent)",
            )).toBe(false);

            await restore();
            restore = undefined;
            await ctx.app.window.screen.pressKey("Enter", { target: query });
            await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.some((row) => row.type === "file" && row.filePath === insidePath),
            );
            await ctx.waitFor(status, (text) => !text.includes("failed"));
        } finally {
            if (restore) await restore();
            await closeExplorerFixture(ctx, fixture);
            rmSync(ctx.fixture(folder), { recursive: true, force: true });
        }
    }),

    test("a search skips what it cannot read and says how many", async (ctx) => {
        const folder = "us-2508/search-unreadable";
        const names = ["a-first.txt", "b-locked.txt", "c-noext", "d-last.txt"];
        const restores = [];
        let fixture;
        try {
            fixture = await openExplorerFixture(ctx, folder,
                Object.fromEntries(names.map((name) => [name, "A needle-token.\n"])));
            const searchPath = ctx.app.pages[fixture.pageId].panels.search;
            for (const name of ["b-locked.txt", "c-noext"]) {
                restores.push(await denyRead(ctx.fixture(`${folder}/${name}`)));
            }
            await fixture.pageRoot.panels.explorer.openSearch();
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.app.window.screen.type('[data-type="file-search"] .fs-query-row input', "needle-token");

            const status = () => elementText(ctx, '[data-type="file-search"] .fs-status');
            await ctx.waitFor(status, (text) => text.includes("2 files or folders could not be read."),
                { timeout: 15000, message: "the status says two items could not be read" });
            const results = await searchPath.results;
            ctx.expect(results.filter((row) => row.type === "file").map((row) => row.fileName).sort())
                .toEqual(["a-first.txt", "d-last.txt"]);
            ctx.expect(await searchPath.unreadableCount).toBe(2);
        } finally {
            for (const restore of restores) await restore();
            await closeExplorerFixture(ctx, fixture);
            rmSync(ctx.fixture(folder), { recursive: true, force: true });
        }
    }),

    test("content search lists matching files and lines and opens a result at its matching line", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2040/search-content-results", {
            "match.txt": "First line.\nSecond line has needle-token.\nThird line.\n",
            "other.txt": "No matching phrase is in this file.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        const matchPath = ctx.fixture("us-2040/search-content-results/match.txt");
        try {
            await fixture.pageRoot.panels.explorer.openSearch();
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.app.window.screen.type('[data-type="file-search"] .fs-query-row input', "needle-token");

            const results = await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.some((row) => row.type === "line" && row.lineText.includes("needle-token")),
            );
            const fileRows = results.filter((row) => row.type === "file");
            const matchingLines = results.filter((row) => row.type === "line");
            ctx.expect(fileRows.map((row) => row.fileName)).toEqual(["match.txt"]);
            ctx.expect(matchingLines.map((row) => row.lineNumber)).toEqual([2]);
            ctx.expect(matchingLines[0].lineText).toBe("Second line has needle-token.");

            await ctx.app.window.screen.click('[data-type="file-search"] .fs-line-row');
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].filePath, (filePath) => filePath === matchPath);
            ctx.expect(await ctx.app.pages[fixture.pageId].editor.getCursorPosition()).toEqual({ lineNumber: 2, column: 1 });
            ctx.expect(await ctx.callText(shellPagePath(fixture.pageId, "content"))).toBe("First line.\nSecond line has needle-token.\nThird line.\n");
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("content search shows the empty state when the fixture has no matches", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2040/search-no-results", {
            "present.txt": "The fixture contains different text.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        try {
            await fixture.pageRoot.panels.explorer.openSearch();
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.app.window.screen.type('[data-type="file-search"] .fs-query-row input', "missing-needle");

            const emptyState = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate("() => { const empty = document.querySelector('[data-type=\"file-search\"] .fs-empty'); return empty ? { text: empty.textContent, hidden: empty.hasAttribute('data-hidden'), visible: getComputedStyle(empty).display !== 'none' } : null; }"),
                (state) => state?.text === "No results found" && !state.hidden && state.visible,
            );
            ctx.expect(await searchPath.results).toEqual([]);
            ctx.expect(await searchPath.totalFiles).toBe(0);
            ctx.expect(emptyState.text).toBe("No results found");
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("content search Include and Exclude globs narrow matching files", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2040/search-glob-filters", {
            "plain.txt": "The shared filter-token appears here.\n",
            "match.md": "The shared filter-token appears here too.\n",
            "excluded/match.md": "The shared filter-token is inside the excluded folder.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        const rootText = ctx.fixture("us-2040/search-glob-filters/plain.txt");
        const rootMarkdown = ctx.fixture("us-2040/search-glob-filters/match.md");
        const nestedMarkdown = ctx.fixture("us-2040/search-glob-filters/excluded/match.md");
        const filePaths = (rows) => rows.filter((row) => row.type === "file").map((row) => row.filePath).sort();
        try {
            await fixture.pageRoot.panels.explorer.openSearch();
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.app.window.screen.click('[data-type="file-search"] .fs-query-row button');
            await ctx.app.window.screen.type('[data-type="file-search"] .fs-query-row input', "filter-token");

            const unfiltered = await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.filter((row) => row.type === "file").length === 3,
            );
            ctx.expect(filePaths(unfiltered)).toEqual([rootText, rootMarkdown, nestedMarkdown].sort());

            await ctx.app.window.screen.type('[data-type="file-search"] input[placeholder^="Include"]', "*.md");
            const included = await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.filter((row) => row.type === "file").length === 2,
            );
            ctx.expect(await ctx.waitFor(() => searchPath.includePattern, (pattern) => pattern === "*.md")).toBe("*.md");
            ctx.expect(filePaths(included)).toEqual([rootMarkdown, nestedMarkdown].sort());

            await ctx.app.window.screen.type('[data-type="file-search"] input[placeholder^="Exclude"]', "excluded");
            const excluded = await ctx.waitFor(
                () => searchPath.results,
                (rows) => rows?.filter((row) => row.type === "file").length === 1,
            );
            ctx.expect(await ctx.waitFor(() => searchPath.excludePattern, (pattern) => pattern === "excluded")).toBe("excluded");
            ctx.expect(filePaths(excluded)).toEqual([rootMarkdown]);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("a finished result can be collapsed, also after the sidebar is closed and opened", async (ctx) => {
        const folder = "us-2581/collapse";
        const fixture = await openExplorerFixture(ctx, folder, {
            "a.txt": "A needle-token.\n",
            "b.txt": "Another needle-token.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        try {
            await openSearchPanel(ctx, fixture);
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await ctx.waitFor(() => searchPath.totalFiles, (value) => value === 2);
            await waitForLineRows(ctx, 2);

            await clickChevron(ctx, "a.txt");
            await waitForLineRows(ctx, 1);
            await clickChevron(ctx, "a.txt");
            await waitForLineRows(ctx, 2);

            await clickChevron(ctx, "a.txt");
            await waitForLineRows(ctx, 1);
            await ctx.app.pages[fixture.pageId].panels.toggleSidebar();
            await ctx.app.pages[fixture.pageId].panels.toggleSidebar();
            await waitForLineRows(ctx, 1);
            await clickChevron(ctx, "a.txt");
            await waitForLineRows(ctx, 2);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("saved results come back after a restart and can be collapsed", async (ctx) => {
        const folder = "us-2581/restart";
        const fixture = await openExplorerFixture(ctx, folder, {
            "a.txt": "A needle-token.\n",
            "b.txt": "Another needle-token.\n",
        });
        const searchPath = () => ctx.app.pages[fixture.pageId].panels.search;
        const expected = [ctx.fixture(`${folder}/a.txt`), ctx.fixture(`${folder}/b.txt`)];
        try {
            await openSearchPanel(ctx, fixture);
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await ctx.waitFor(() => searchPath().totalFiles, (value) => value === 2);

            await ctx.restartApp();

            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.explorer, Boolean);
            await ctx.app.pages[fixture.pageId].panels.explorer.openSearch();
            await waitForFiles(ctx, searchPath(), expected);
            await waitForLineRows(ctx, 2);
            await clickChevron(ctx, "a.txt");
            await waitForLineRows(ctx, 1);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }, { requires: ["launch"] }),

    test("an exclude name skips only folders with exactly that name", async (ctx) => {
        const folder = "us-2581/exclude-names";
        const fixture = await openExplorerFixture(ctx, folder, {
            "out/a.txt": "A needle-token.\n",
            "src/layout/b.txt": "A needle-token.\n",
            "dist/c.txt": "A needle-token.\n",
            "mydist/d.txt": "A needle-token.\n",
            "package.json": "{ \"name\": \"needle-token\" }\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        const at = (name) => ctx.fixture(`${folder}/${name}`);
        try {
            await openSearchPanel(ctx, fixture);
            await ctx.app.window.screen.click('[data-type="file-search"] .fs-query-row button');
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await ctx.waitFor(() => searchPath.totalFiles, (value) => value === 5);

            await ctx.app.window.screen.type(EXCLUDE_INPUT, "out, dist, package.json");
            await ctx.waitFor(() => searchPath.excludePattern, (value) => value === "out, dist, package.json");
            await waitForFiles(ctx, searchPath, [at("src/layout/b.txt"), at("mydist/d.txt"), at("package.json")]);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("an exclude name takes a trailing slash and follows the platform's case rule", async (ctx) => {
        const folder = "us-2581/exclude-slash-case";
        const fixture = await openExplorerFixture(ctx, folder, {
            "dist/a.txt": "A needle-token.\n",
            "keep.txt": "A needle-token.\n",
        });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        const kept = ctx.fixture(`${folder}/keep.txt`);
        const inDist = ctx.fixture(`${folder}/dist/a.txt`);
        try {
            await openSearchPanel(ctx, fixture);
            await ctx.app.window.screen.click('[data-type="file-search"] .fs-query-row button');
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await ctx.waitFor(() => searchPath.totalFiles, (value) => value === 2);

            await ctx.app.window.screen.type(EXCLUDE_INPUT, "dist/");
            await waitForFiles(ctx, searchPath, [kept]);

            await ctx.app.window.screen.type(EXCLUDE_INPUT, "DIST");
            await ctx.waitFor(() => searchPath.excludePattern, (value) => value === "DIST");
            await waitForFiles(ctx, searchPath, pathsAreCaseInsensitive ? [kept] : [kept, inDist]);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("a link to a parent folder ends the search, and a folder that is a link can be searched", async (ctx) => {
        const folder = "us-2581/links";
        const root = ctx.fixture(folder);
        const real = ctx.fixture(`${folder}/real`);
        const links = [ctx.fixture(`${folder}/real/sub/loop`), ctx.fixture(`${folder}/linked`)];
        const unlink = () => {
            for (const link of links) {
                try { unlinkSync(link); } catch (error) { if (error.code !== "ENOENT") throw error; }
            }
        };
        let fixture;
        let linkedPageId;
        try {
            unlink();
            fixture = await openExplorerFixture(ctx, folder, {
                "real/a.txt": "A needle-token.\n",
                "real/sub/other.txt": "Nothing here.\n",
            });
            symlinkSync(real, links[0], "junction");
            symlinkSync(real, links[1], "junction");
            const searchPath = ctx.app.pages[fixture.pageId].panels.search;
            await openSearchPanel(ctx, fixture);
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await waitForFiles(ctx, searchPath, [ctx.fixture(`${folder}/real/a.txt`)]);

            const page = await ctx.app.pages.openFile(links[1]);
            linkedPageId = page.id;
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].panels.explorer, Boolean);
            await ctx.app.pages[page.id].panels.explorer.openSearch();
            await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].panels.search, Boolean);
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await waitForFiles(ctx, ctx.app.pages[page.id].panels.search, [ctx.fixture(`${folder}/linked/a.txt`)]);
        } finally {
            await closeExplorerFixture(ctx, { pageId: linkedPageId });
            await closeExplorerFixture(ctx, fixture);
            unlink();
            rmSync(root, { recursive: true, force: true });
        }
    }),

    test("Enter runs the search once", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2581/enter", { "a.txt": "A needle-token.\n" });
        const searchPath = ctx.app.pages[fixture.pageId].panels.search;
        try {
            await openSearchPanel(ctx, fixture);
            // One script: no time passes between the typed text and Enter.
            await ctx.script(`
                const { ipcRenderer } = require("electron");
                const original = ipcRenderer.send;
                window.__searchSends = 0;
                window.__restoreSearchSend = () => { ipcRenderer.send = original; };
                ipcRenderer.send = function (channel, ...args) {
                    if (channel === "search:start") window.__searchSends++;
                    return original.call(this, channel, ...args);
                };
                const input = document.querySelector(${JSON.stringify(QUERY_INPUT)});
                input.value = "needle-token";
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                return "ok";
            `);
            await ctx.waitFor(() => searchPath.totalFiles, (value) => value === 1);
            // An absence needs time: let the delay of a waiting search pass.
            const start = Date.now();
            await ctx.waitFor(() => Date.now() - start, (elapsed) => elapsed > 1200, { timeout: 5000 });
            ctx.expect(await ctx.script("return String(window.__searchSends);")).toBe("1");
        } finally {
            await ctx.script('window.__restoreSearchSend?.(); return "ok";');
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("Search in Folder for another folder while Search is open searches that folder", async (ctx) => {
        const folder = "us-2581/rescope";
        const fixture = await openExplorerFixture(ctx, folder, {
            "first/x.txt": "A needle-token.\n",
            "second/y.txt": "A needle-token.\n",
        });
        const panels = () => ctx.app.pages[fixture.pageId].panels;
        const first = ctx.fixture(`${folder}/first/x.txt`);
        const second = ctx.fixture(`${folder}/second/y.txt`);
        try {
            await openTreeContextMenu(ctx, "first");
            await chooseTreeMenuItem(ctx, "search-in-folder");
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].panels.search, Boolean);
            await ctx.app.window.screen.type(QUERY_INPUT, "needle-token");
            await waitForFiles(ctx, panels().search, [first]);

            // From the Explorer panel, as a user does it.
            await panels().expand("explorer");
            await openTreeContextMenu(ctx, "second");
            await chooseTreeMenuItem(ctx, "search-in-folder");
            await waitForFiles(ctx, panels().search, [second]);
            ctx.expect(await panels().search.searchFolder).toBe(ctx.fixture(`${folder}/second`));

            // While the Search panel itself is the shown one.
            await panels().explorer.openSearch(ctx.fixture(`${folder}/first`));
            await waitForFiles(ctx, panels().search, [first]);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),
];
