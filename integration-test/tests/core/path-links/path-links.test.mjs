import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { closePage } from "../../editors/helpers.mjs";

// No character of this name fits in Latin-1, so `btoa` alone cannot encode a path that holds it.
const U = "Тест Ω 漢字";
const E = "café";
const BOARD_FILES = ["app.js", "board-base.css", "board-manifest.json", "index.html"];
const TOOLSET_NAME = "PathLinkProbe";
const CONFIG_PAGE_ID = "mneme-config-page";
const MNEME_PORT = 17700;

const oldLink = (scheme, value, encoding = "latin1") =>
    `${scheme}://${Buffer.from(JSON.stringify(value), encoding).toString("base64")}`;

async function bestEffort(run) {
    try { await run(); } catch { /* cleanup must not hide the test failure */ }
}

/** Run a case in its own folder, then close its pages and restore the recent list and settings. */
async function withCase(ctx, name, run) {
    const base = ctx.fixture(`us-2454/${name}`);
    const initialPageIds = new Set((await ctx.app.pages.all).map((page) => page.id));
    await ctx.app.recent.load();
    const originalRecent = await ctx.app.recent.files;
    const originalGit = await ctx.app.settings.get("git.enabled");
    const cleanups = [];
    try {
        await bestEffort(() => ctx.app.fs.removeDir(base, true));
        await ctx.app.fs.mkdir(base);
        await ctx.app.settings.set("git.enabled", true);
        await run({ base, initialPageIds, defer: (cleanup) => cleanups.push(cleanup) });
    } finally {
        await bestEffort(() => ctx.call("dialogs[0].cancel", [], { dialog: true }));
        await bestEffort(() => closeNewPages(ctx, initialPageIds));
        for (const cleanup of cleanups.reverse()) await bestEffort(cleanup);
        await bestEffort(() => ctx.app.settings.set("git.enabled", originalGit));
        await bestEffort(async () => {
            await ctx.app.recent.clear();
            for (const recentPath of originalRecent) await ctx.app.recent.add(recentPath);
        });
        await bestEffort(() => ctx.app.fs.removeDir(base, true));
    }
}

async function closeNewPages(ctx, initialPageIds) {
    for (const page of await ctx.app.pages.all) {
        if (!initialPageIds.has(page.id) && page.id !== CONFIG_PAGE_ID) await bestEffort(() => closePage(ctx, page.id));
    }
}

async function waitForPage(ctx, initialPageIds, editorId) {
    const pages = await ctx.waitFor(
        (active) => active.app.pages.all,
        (current) => current.some((page) => !initialPageIds.has(page.id) && page.editor === editorId),
        { timeout: 15000 },
    );
    return pages.find((page) => !initialPageIds.has(page.id) && page.editor === editorId).id;
}

async function waitForRoot(ctx, pageId, property, expected) {
    const value = await ctx.waitFor(
        (active) => active.app.pages[pageId].editor[property],
        (current) => typeof current === "string" && current.length > 0,
        { timeout: 15000 },
    );
    ctx.expect(samePath(value, expected) ? expected : value).toBe(expected);
}

async function waitForElement(ctx, selector) {
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(selector)}))`),
        Boolean,
        { timeout: 15000 },
    );
}

async function clickTreeRow(ctx, name) {
    const isRow = (line) => line.includes("treeitem ") && line.includes(name) && /\[ref=e\d+\]/u.test(line);
    const snapshot = await ctx.waitFor(
        (active) => active.app.window.screen.snapshot({ interactive: true }),
        (value) => value.split("\n").some(isRow),
        { timeout: 15000 },
    );
    const ref = snapshot.split("\n").find(isRow).match(/\[ref=(e\d+)\]/u)[1];
    await ctx.app.window.screen.click({ ref });
}

async function makeRepository(ctx, root) {
    await ctx.app.fs.mkdir(path.join(root, ".git", "objects"));
    await ctx.app.fs.write(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
}

async function makeBoard(ctx, root, defer) {
    await ctx.app.fs.mkdir(root);
    for (const file of BOARD_FILES) {
        const content = await ctx.app.fs.read(ctx.fixture(`boards/lifecycle/foreign/${file}`));
        await ctx.app.fs.write(path.join(root, file), content);
    }
    defer(() => untrustBoard(ctx, root));
    await trustFixtureBoard(ctx, root);
}

async function makeToolset(ctx, root, defer) {
    await ctx.app.fs.mkdir(root);
    await ctx.app.fs.write(path.join(root, "tools-manifest.json"), JSON.stringify({
        schemaVersion: 1,
        name: TOOLSET_NAME,
        tools: [{ name: "echo", description: "Echo fixture args", command: "node echo.js" }],
    }, null, 2));
    defer(() => ctx.app.tools.unregisterToolset(root));
}

async function openToolsetFromExplorer(ctx, root, initialPageIds) {
    await ctx.app.pages.openFile(root);
    await waitForElement(ctx, '[data-name="explorer-open-toolset"]');
    await ctx.call("window.screen.click", ['[data-name="explorer-open-toolset"]'], { dialog: true });
    await ctx.waitFor(
        (active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => null),
        (title) => title === "Register this toolset?",
    );
    await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
    return waitForPage(ctx, initialPageIds, "toolset-view");
}

async function enableMneme(ctx, defer) {
    const previousEnabled = await ctx.app.settings.get("mneme.enabled");
    const previousPort = await ctx.app.settings.get("mneme.port");
    const configPageOwned = !(await ctx.app.pages.all).some((page) => page.id === CONFIG_PAGE_ID);
    const waitRunning = (expected) => ctx.waitFor(
        (active) => active.app.pages[CONFIG_PAGE_ID].editor.running,
        (running) => running === expected,
        { timeout: 30000 },
    );
    defer(async () => {
        await bestEffort(async () => {
            await ctx.app.settings.set("mneme.enabled", false);
            await waitRunning(false);
        });
        await bestEffort(() => ctx.app.settings.set("mneme.port", previousPort));
        await bestEffort(() => ctx.app.settings.set("mneme.enabled", previousEnabled));
        if (configPageOwned) await closePage(ctx, CONFIG_PAGE_ID);
    });
    await ctx.app.pages.showMnemeConfigPage();
    await ctx.app.settings.set("mneme.port", MNEME_PORT);
    await ctx.app.settings.set("mneme.enabled", true);
    await waitRunning(true);
}

export default [
    test("Git Tree opens from Explorer under a non-Latin-1 path", (ctx) => withCase(ctx, "git", async ({ base, initialPageIds }) => {
        const repo = path.join(base, U);
        await makeRepository(ctx, repo);
        await ctx.app.pages.openFile(repo);
        await clickTreeRow(ctx, ".git");
        const pageId = await waitForPage(ctx, initialPageIds, "git-tree");
        await waitForRoot(ctx, pageId, "repoRoot", repo);
    })),

    test("a board opens from the Explorer icon under a non-Latin-1 path", (ctx) => withCase(ctx, "board", async ({ base, initialPageIds, defer }) => {
        const root = path.join(base, U);
        await makeBoard(ctx, root, defer);
        await ctx.app.pages.openFile(root);
        await waitForElement(ctx, '[data-name="explorer-open-board"]');
        await ctx.app.window.screen.click('[data-name="explorer-open-board"]');
        const pageId = await waitForPage(ctx, initialPageIds, "board-view");
        await waitForRoot(ctx, pageId, "boardRoot", root);
        await ctx.waitFor((active) => active.app.pages[pageId].editor.frameReady, (ready) => ready === true, { timeout: 15000 });
        const heading = await ctx.app.pages[pageId].editor.evaluate('() => document.querySelector("h1")?.textContent');
        ctx.expect(heading).toBe("Foreign fixture board");
    })),

    test("openBoard records a v1 link for a non-Latin-1 root and the old form for an é root", (ctx) => withCase(ctx, "recent", async ({ base, defer }) => {
        const unicodeRoot = path.join(base, U);
        const latinRoot = path.join(base, E);
        await makeBoard(ctx, unicodeRoot, defer);
        await makeBoard(ctx, latinRoot, defer);
        await ctx.app.recent.clear();

        await ctx.app.boards.openBoard(latinRoot);
        const expected = oldLink("persephone-board", { boardRoot: latinRoot });
        await ctx.waitFor((active) => active.app.recent.files, (files) => files.includes(expected));

        await ctx.app.boards.openBoard(unicodeRoot);
        await ctx.waitFor(
            (active) => active.app.recent.files,
            (files) => files.some((file) => file.startsWith("persephone-board://v1.")),
        );
    })),

    test("a toolset opens from the Explorer icon under a non-Latin-1 path", (ctx) => withCase(ctx, "toolset", async ({ base, initialPageIds, defer }) => {
        const root = path.join(base, U);
        await makeToolset(ctx, root, defer);
        const pageId = await openToolsetFromExplorer(ctx, root, initialPageIds);
        await waitForRoot(ctx, pageId, "toolsetRoot", root);
    })),

    test("a wiki folder opens from Explorer under a non-Latin-1 path", (ctx) => withCase(ctx, "mneme", async ({ base, initialPageIds, defer }) => {
        const root = path.join(base, U);
        await ctx.app.fs.mkdir(path.join(root, ".mneme"));
        await enableMneme(ctx, defer);
        await ctx.app.pages.openFile(root);
        await clickTreeRow(ctx, ".mneme");
        const pageId = await waitForPage(ctx, initialPageIds, "mneme-root");
        await waitForRoot(ctx, pageId, "rootFolder", root);
    }), { requires: ["mneme"] }),

    test("saved unprefixed links still open", (ctx) => withCase(ctx, "saved", async ({ base, initialPageIds, defer }) => {
        // `folder-editor://` only carries board folder editors; this fixture claims folders named folder-target.
        const folderBoard = fixtureBoard(ctx, "extensions/ext-board");
        defer(() => untrustBoard(ctx, folderBoard));
        await trustFixtureBoard(ctx, folderBoard);
        for (const name of ["plain", E]) {
            const root = path.join(base, name);
            const anchorFolder = path.join(root, "folder-target");
            await makeRepository(ctx, root);
            await ctx.app.fs.mkdir(anchorFolder);
            const category = { type: "file", url: root, category: root };
            const cases = [
                [oldLink("git-tree", { repoRoot: root }), "git-tree", "repoRoot"],
                [oldLink("mneme-folder", { rootFolder: root }), "mneme-root", "rootFolder"],
                [oldLink("persephone-board", { boardRoot: root }), "board-view", "boardRoot"],
                [oldLink("persephone-toolset", { toolsetRoot: root }), "toolset-view", "toolsetRoot"],
                [oldLink("tree-category", category), "category-view", "categoryPath"],
                [
                    oldLink("folder-editor", { editorId: `board-editor:${folderBoard}`, anchorFolder }, "utf8"),
                    `board-editor:${folderBoard}`, "folderPath", anchorFolder,
                ],
            ];
            for (const [link, editorId, property, expected = root] of cases) {
                await ctx.app.pages.openUrl(link);
                const pageId = await waitForPage(ctx, initialPageIds, editorId);
                const value = await ctx.waitFor(
                    (active) => active.app.pages[pageId].editor[property],
                    (current) => typeof current === "string" && current.length > 0,
                );
                ctx.expect(value).toBe(expected);
                await closeNewPages(ctx, initialPageIds);
            }
        }
    })),

    test("path link pages restore after a restart", (ctx) => withCase(ctx, "restart", async ({ base, initialPageIds, defer }) => {
        const repo = path.join(base, U, "repo");
        const boardRoot = path.join(base, U, "board");
        const toolsetRoot = path.join(base, U, "toolset");
        const subfolder = path.join(base, U, "sub");
        const latinBoardRoot = path.join(base, E);
        await makeRepository(ctx, repo);
        await ctx.app.fs.mkdir(subfolder);
        await makeBoard(ctx, boardRoot, defer);
        await makeBoard(ctx, latinBoardRoot, defer);
        await makeToolset(ctx, toolsetRoot, defer);

        const opened = [];
        const track = async (editorId, property, expected) => {
            const known = new Set([...initialPageIds, ...opened.map((page) => page.id)]);
            const id = await waitForPage(ctx, known, editorId);
            await waitForRoot(ctx, id, property, expected);
            opened.push({ id, property, expected });
        };
        await ctx.app.pages.openFolder(path.join(repo, ".git"));
        await track("git-tree", "repoRoot", repo);
        await ctx.app.boards.openBoard(boardRoot);
        await track("board-view", "boardRoot", boardRoot);
        await openToolsetFromExplorer(ctx, toolsetRoot, initialPageIds);
        await track("toolset-view", "toolsetRoot", toolsetRoot);
        await ctx.app.pages.openFolder(path.join(base, U));
        await clickTreeRow(ctx, "sub");
        await track("category-view", "categoryPath", subfolder);
        await ctx.app.pages.openUrl(oldLink("persephone-board", { boardRoot: latinBoardRoot }));
        await track("board-view", "boardRoot", latinBoardRoot);

        await ctx.restartApp();

        for (const page of opened) {
            await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((entry) => entry.id === page.id));
            await ctx.app.pages.showPage(page.id);
            await waitForRoot(ctx, page.id, page.property, page.expected);
        }
    }), { requires: ["launch"] }),
];
