import { rm } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import path from "node:path";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";

const FOREIGN_BOARD = "lifecycle/foreign";
const FIXTURE_INDEX = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>US-2091 Foreign Fixture</title><link rel="stylesheet" href="board-base.css"></head>
<body><main><h1>Foreign fixture board</h1><p id="fixture-ready">US-2091 fixture marker</p></main><script src="app.js"></script></body>
</html>
`;

const sameRoot = samePath;

async function removeWork(ctx, dir) {
    if (!dir) return;
    try { await ctx.app.fs.removeDir(dir, true); } catch { /* the test work folder may already be gone */ }
}

async function prepareWork(ctx, rel) {
    const dir = ctx.fixture(`boards/lifecycle-work/${rel}`);
    await removeWork(ctx, dir);
    await ctx.app.fs.mkdir(dir);
    return dir;
}

async function cleanupBoard(ctx, root, pageId, dir) {
    if (!pageId && root) {
        try { pageId = await findBoardPage(ctx, root); } catch { /* the page may already be gone */ }
    }
    await closeBoardPage(ctx, pageId);
    await untrustBoard(ctx, root);
    await removeWork(ctx, dir);
}

async function findBoardPage(ctx, root) {
    const pages = await ctx.app.pages.all;
    for (const page of pages) {
        if (page.editor === "board-view" || page.editor?.startsWith("board-editor:")) {
            const candidateRoot = await ctx.app.pages[page.id].editor.boardRoot;
            if (sameRoot(candidateRoot, root)) return page.id;
        }
    }
    return null;
}

/** The numbers of the open windows. A window that was closed leaves a gap. */
async function openWindowIndexes(ctx) {
    const indexes = [];
    const count = await ctx.call("windows.count");
    for (let index = 0; index < count + 8 && indexes.length < count; index++) {
        const status = await ctx.call(`windows[${index}].status`).catch(() => undefined);
        if (status === "open") indexes.push(index);
    }
    return indexes;
}

/** The number of the window that opened after `before` was read. */
const newWindowIndex = (ctx, before) => ctx.waitFor(
    async () => (await openWindowIndexes(ctx)).find((index) => !before.includes(index)) ?? null,
    (index) => index !== null, { timeout: 15000, message: "a new window opened" });

export default [
    test("createBoard scaffolds and auto-trusts an all-false blank board", async (ctx) => {
        const dir = await prepareWork(ctx, "create-board");
        let root;
        let page;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            ctx.expect(typeof root).toBe("string");
            ctx.expect(sameRoot(root, path.join(dir, "Blank"))).toBe(true);
            const expectedFiles = [
                "board-manifest.json", "index.html", "style.css", "app.js", "lang/en.json", "scripts/hello.mjs",
                "lib/ui-kit/core.js", "lib/ui-kit/core.css", "lib/ui-kit/render-grid.js", "lib/ui-kit/VERSION.txt", "lib/ui-kit/LICENSE.txt",
            ];
            for (const relative of expectedFiles) ctx.expect(await ctx.app.fs.exists(`${root}/${relative}`)).toBe(true);
            const manifest = JSON.parse(await ctx.callText("fs.read", [`${root}/board-manifest.json`]));
            ctx.expect(Object.values(manifest.permissions).every((allowed) => allowed === false)).toBe(true);
            ctx.expect(manifest.permissions.computerAudio).toBe(false);
            const listing = (await ctx.app.boards.list()).find((board) => sameRoot(board.root, root));
            ctx.expect(listing.trusted).toBe(true);
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.renderState).toBe("trusted");
            ctx.expect(await page.editor.frameReady).toBe(true);
        } finally {
            await cleanupBoard(ctx, root, page?.id, dir);
        }
    }),

    test("createBoard rejects a name collision without replacing the existing board", async (ctx) => {
        const dir = await prepareWork(ctx, "create-board-collision");
        let root;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const originalManifest = await ctx.callText("fs.read", [`${root}/board-manifest.json`]);
            await ctx.expect.rejects(() => ctx.app.boards.createBoard("Blank", dir), { message: /already exists|exists/i });
            ctx.expect(await ctx.callText("fs.read", [`${root}/board-manifest.json`])).toBe(originalManifest);
            const listing = (await ctx.app.boards.list()).find((board) => sameRoot(board.root, root));
            ctx.expect(listing.trusted).toBe(true);
        } finally {
            await cleanupBoard(ctx, root, null, dir);
        }
    }),

    test("copyUiKit adds packages, refuses a copy of another version, and replaces it with update", async (ctx) => {
        const dir = await prepareWork(ctx, "copy-ui-kit");
        let root;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const file = (name) => `${root}/lib/ui-kit/${name}`;
            const read = (name) => ctx.callText("fs.read", [file(name)]);
            ctx.expect((await ctx.app.boards.getUiKit(root)).board.packages).toEqual(["render-grid", "core"]);

            // The grid brings what it needs; the files that are there stay untouched.
            const added = await ctx.app.boards.copyUiKit(root, { packages: ["av-grid"] });
            ctx.expect(added.packages).toEqual(["render-grid", "core", "dates", "advanced", "av-grid"]);
            ctx.expect(added.written).not.toContain("core.js");
            ctx.expect(added.stylesheets.map((line) => /ui-kit\/([\w-]+)\.css/.exec(line)[1])).toEqual(["core", "dates", "advanced", "av-grid"]);
            for (const name of ["dates.js", "advanced.css", "av-grid.js"]) ctx.expect(await ctx.app.fs.exists(file(name))).toBe(true);
            await ctx.expect.rejects(() => ctx.app.boards.copyUiKit(root, { packages: ["table"] }), { message: /No such package.*table/i });

            // A copy that broke off has no VERSION.txt: the same call goes on, but never over a file that differs.
            for (const name of ["VERSION.txt", "advanced.js"]) await rm(file(name));
            const repaired = await ctx.app.boards.copyUiKit(root);
            ctx.expect([...repaired.written].sort()).toEqual(["VERSION.txt", "advanced.js"]);
            const wholeCore = await read("core.js");
            await rm(file("VERSION.txt"));
            await resetBoardFile(ctx, root, "lib/ui-kit/core.js", wholeCore.slice(0, 1000));
            await ctx.expect.rejects(() => ctx.app.boards.copyUiKit(root), { message: /no VERSION\.txt.*core\.js/i });
            await ctx.app.boards.copyUiKit(root, { update: true });
            ctx.expect(await read("core.js")).toBe(wholeCore);

            // A copy of another version, with a file of the board beside it.
            const version = await read("VERSION.txt");
            const core = await read("core.js");
            await resetBoardFile(ctx, root, "lib/ui-kit/VERSION.txt", version.replace(/^Commit: \w+/m, `Commit: ${"0".repeat(40)}`));
            await resetBoardFile(ctx, root, "lib/ui-kit/core.js", "old");
            await resetBoardFile(ctx, root, "lib/ui-kit/note.txt", "mine");
            ctx.expect((await ctx.app.boards.getUiKit(root)).board.isSame).toBe(false);
            await ctx.expect.rejects(() => ctx.app.boards.copyUiKit(root, { packages: ["markdown-viewer"] }), { message: /another version/i });
            ctx.expect(await ctx.app.fs.exists(file("markdown-viewer.js"))).toBe(false);
            ctx.expect(await read("core.js")).toBe("old");

            const updated = await ctx.app.boards.copyUiKit(root, { update: true });
            ctx.expect(updated.packages).toEqual(added.packages);
            ctx.expect(updated.previous.commit).toBe("0".repeat(40));
            ctx.expect(updated.otherFiles).toEqual(["note.txt"]);
            ctx.expect(await read("core.js")).toBe(core);
            ctx.expect(await read("VERSION.txt")).toBe(version);
            ctx.expect(await read("note.txt")).toBe("mine");
        } finally {
            await cleanupBoard(ctx, root, null, dir);
        }
    }),

    test("createDemoBoard copies and opens the bundled Demo board", async (ctx) => {
        const dir = await prepareWork(ctx, "create-demo-board");
        let root;
        let page;
        try {
            root = await ctx.app.boards.createDemoBoard("Demo", dir);
            ctx.expect(typeof root).toBe("string");
            for (const relative of ["board-manifest.json", "index.html", "app.js"]) {
                ctx.expect(await ctx.app.fs.exists(`${root}/${relative}`)).toBe(true);
            }
            ctx.expect((await ctx.app.boards.list()).find((board) => sameRoot(board.root, root)).trusted).toBe(true);
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate("() => document.querySelector('h1')?.innerText")).toBe("Persephone Boards");
        } finally {
            await cleanupBoard(ctx, root, page?.id, dir);
        }
    }),

    test("openBoard opens a tab once and reuses it; list reports root, trust, and page ids", async (ctx) => {
        const root = fixtureBoard(ctx, FOREIGN_BOARD);
        let pageId;
        try {
            await resetBoardFile(ctx, root, "index.html", FIXTURE_INDEX);
            await trustFixtureBoard(ctx, root);
            const before = await ctx.app.pages.all;
            await ctx.app.boards.openBoard(root);
            pageId = await ctx.app.pages.activePage.id;
            if (!sameRoot(await ctx.app.pages[pageId].editor.boardRoot, root)) pageId = await findBoardPage(ctx, root);
            ctx.expect(pageId !== null && pageId !== undefined).toBe(true);
            ctx.expect(before.some((page) => page.id === pageId)).toBe(false);
            ctx.expect(await ctx.app.pages.activePage.id).toBe(pageId);
            await ctx.app.boards.openBoard(root);
            ctx.expect(await ctx.app.pages.activePage.id).toBe(pageId);
            const listing = (await ctx.app.boards.list()).find((board) => sameRoot(board.root, root));
            ctx.expect(listing.name).toBe("US-2091 Foreign Fixture");
            ctx.expect(listing.trusted).toBe(true);
            ctx.expect(listing.openPageIds).toEqual([pageId]);
            ctx.expect(Object.hasOwn(listing, "installed")).toBe(false);
            ctx.expect(Object.hasOwn(listing, "service")).toBe(false);
            ctx.expect(Object.hasOwn(listing, "deprecationNote")).toBe(false);
        } finally {
            if (!pageId) {
                try { pageId = await findBoardPage(ctx, root); } catch { /* the page may already be gone */ }
            }
            await closeBoardPage(ctx, pageId);
            await untrustBoard(ctx, root);
        }
    }),

    test("reload reads updated board HTML from disk", async (ctx) => {
        const root = fixtureBoard(ctx, FOREIGN_BOARD);
        let page;
        try {
            await resetBoardFile(ctx, root, "index.html", FIXTURE_INDEX);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const replacement = FIXTURE_INDEX.replace("US-2091 fixture marker", "US-2091 reloaded marker");
            await resetBoardFile(ctx, root, "index.html", replacement);
            const result = await page.editor.reload();
            ctx.expect(result.refreshed).toBe(true);
            ctx.expect(result.frameReady).toBe(true);
            ctx.expect(await page.editor.evaluate("() => document.querySelector('#fixture-ready')?.innerText")).toBe("US-2091 reloaded marker");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("a blank board runs its commented executeNode example once execute is granted", async (ctx) => {
        const dir = await prepareWork(ctx, "starter-backend");
        let root;
        let page;
        // The text in #out next to the message the starter should show there; null while the frame is not up.
        const output = async (key) => {
            try {
                return await page.editor.evaluate(`() => ({ shown: document.querySelector('#out')?.innerText, expected: window.persephone.i18n.t('${key}') })`);
            } catch { return null; }
        };
        const waitForOutput = (key) => ctx.waitFor(
            () => output(key),
            (value) => value !== null && value.shown === value.expected,
            { timeout: 15000 },
        );
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            page = await openBoardPage(ctx, root);
            // The button has the look of the kit, so the board's own copy of it is loaded.
            const size = await page.editor.evaluate("() => ({ height: getComputedStyle(document.querySelector('#run')).height, kit: getComputedStyle(document.querySelector('.pk-page')).getPropertyValue('--pk-height').trim() })");
            ctx.expect(size.kit).not.toBe("");
            ctx.expect(size.height).toBe(size.kit);
            await page.editor.click("#run");
            await waitForOutput("starter.result");

            const app = await ctx.callText("fs.read", [`${root}/app.js`]);
            ctx.expect(app).toContain("// result = await persephone.executeNode(");
            await resetBoardFile(ctx, root, "app.js", app.replace("// result = await persephone.executeNode(", "result = await persephone.executeNode("));
            const manifest = JSON.parse(await ctx.callText("fs.read", [`${root}/board-manifest.json`]));
            manifest.permissions.execute = true;
            await resetBoardFile(ctx, root, "board-manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
            await ctx.call(`pages[${JSON.stringify(page.id)}].editor.reload`, [], { dialog: true });
            await waitForBoardDialog(ctx, "Board permissions changed");
            await ctx.call("dialogs[0].click", ["Accept"], { dialog: true });
            const reloaded = await page.editor.reload();
            ctx.expect(reloaded.frameReady).toBe(true);
            await waitForOutput("starter.output");
            await page.editor.click("#run");
            // The backend runs asynchronously; wait until the output holds the script's message.
            const shown = await ctx.waitFor(
                async () => (await output("starter.output"))?.shown ?? "",
                (value) => /ran on Node \d+\./.test(value),
                { timeout: 15000 },
            );
            ctx.expect(/ran on Node \d+\./.test(shown)).toBe(true);
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await removeWork(ctx, dir);
        }
    }),

    test("renameBoard moves the folder and keeps its open page attached", async (ctx) => {
        const dir = await prepareWork(ctx, "rename-board");
        let root;
        let page;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            page = await openBoardPage(ctx, root);
            const oldRoot = root;
            root = await ctx.app.boards.renameBoard(root, "Renamed");
            ctx.expect(await ctx.app.fs.exists(oldRoot)).toBe(false);
            ctx.expect(await ctx.app.fs.exists(root)).toBe(true);
            const listing = (await ctx.app.boards.list()).find((board) => sameRoot(board.root, root));
            ctx.expect(listing.trusted).toBe(true);
            ctx.expect(listing.openPageIds).toContain(page.id);
            ctx.expect(sameRoot(await ctx.app.pages[page.id].editor.boardRoot, root)).toBe(true);
            // A rename reloads the board frame; wait for the reloaded frame instead of reading it mid-reload.
            ctx.expect(await ctx.waitFor(`pages[${JSON.stringify(page.id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 })).toBe(true);
        } finally {
            await cleanupBoard(ctx, root, page?.id, dir);
        }
    }),

    test("unregisterBoard removes trust and its pin", async (ctx) => {
        const dir = await prepareWork(ctx, "unregister-board");
        let root;
        let page;
        let previousCategories;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            page = await openBoardPage(ctx, root);
            previousCategories = await ctx.app.settings.get("editor-categories");
            const categories = structuredClone(previousCategories);
            const top = categories.find((category) => category.name === "Top") ?? categories[0];
            top.items.push(`board:${root}`);
            await ctx.app.settings.set("editor-categories", categories);
            await ctx.app.boards.unregisterBoard(root);
            ctx.expect((await ctx.app.boards.list()).some((board) => sameRoot(board.root, root))).toBe(false);
            const updatedCategories = await ctx.app.settings.get("editor-categories");
            ctx.expect(updatedCategories.some((category) => category.items.includes(`board:${root}`))).toBe(false);
            const remainingPage = (await ctx.app.pages.all).find((candidate) => candidate.id === page.id);
            ctx.expect(Boolean(remainingPage?.editor === "board-view" || remainingPage?.editor?.startsWith("board-editor:"))).toBe(false);
        } finally {
            if (previousCategories !== undefined) {
                try { await ctx.app.settings.set("editor-categories", previousCategories); } catch { /* cleanup must not hide the test result */ }
            }
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await removeWork(ctx, dir);
        }
    }),

    test("registerBoard trusts the foreign work-copy fixture through Trust Board and then opens it", async (ctx) => {
        const root = fixtureBoard(ctx, FOREIGN_BOARD);
        let page;
        try {
            await resetBoardFile(ctx, root, "index.html", FIXTURE_INDEX);
            await ctx.call("boards.registerBoard", [root], { dialog: true });
            await waitForBoardDialog(ctx, "Trust this board?");
            ctx.expect(await ctx.call("dialogs[0].permissions", [], { dialog: true })).toEqual({
                kind: "flags",
                flags: {
                    execute: false, service: false, fileSystem: false, openExternal: false,
                    appScripting: false, network: false, clipboardRead: false, camera: false,
                    microphone: false, computerAudio: false, geolocation: false,
                    notifications: false, themes: false,
                },
            });
            ctx.expect(await ctx.call("dialogs[0].buttons", [], { dialog: true })).toEqual(["Trust Board", "Cancel"]);
            await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
            await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => boards.some((board) => sameRoot(board.root, root) && board.trusted),
                { timeout: 10000 },
            );
            page = await openBoardPage(ctx, root);
            ctx.expect(await page.editor.evaluate("() => document.querySelector('#fixture-ready')?.innerText")).toBe("US-2091 fixture marker");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),

    test("openBoardWindow opens and reuses a trusted board window", async (ctx) => {
        const dir = await prepareWork(ctx, "open-board-window");
        let root;
        let windowIndex;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const before = await openWindowIndexes(ctx);
            await ctx.app.boards.openBoardWindow(root);
            windowIndex = await newWindowIndex(ctx, before);
            const count = await ctx.call("windows.count");
            const pages = await ctx.call(`windows[${windowIndex}].pages.all`);
            const boardPage = pages.find((candidate) => candidate.editor === "board-view" || candidate.editor?.startsWith("board-editor:"));
            ctx.expect(boardPage !== undefined).toBe(true);
            ctx.expect(sameRoot(await ctx.call(`windows[${windowIndex}].pages[${JSON.stringify(boardPage.id)}].editor.boardRoot`), root)).toBe(true);
            await ctx.app.boards.openBoardWindow(root);
            ctx.expect(await ctx.call("windows.count")).toBe(count);
            const reusedPages = await ctx.call(`windows[${windowIndex}].pages.all`);
            ctx.expect(reusedPages.some((candidate) => candidate.id === boardPage.id)).toBe(true);
            ctx.expect(sameRoot(await ctx.call(`windows[${windowIndex}].pages[${JSON.stringify(boardPage.id)}].editor.boardRoot`), root)).toBe(true);
        } finally {
            if (windowIndex !== undefined) {
                try { await ctx.call(`windows[${windowIndex}].window.close`, []); } catch { /* window may already be closed */ }
            }
            await untrustBoard(ctx, root);
            await removeWork(ctx, dir);
        }
    }),

    test("openBoardWindow rejects an untrusted fixture without opening a dialog", async (ctx) => {
        const root = fixtureBoard(ctx, FOREIGN_BOARD);
        const beforeCount = await ctx.call("windows.count");
        try {
            await resetBoardFile(ctx, root, "index.html", FIXTURE_INDEX);
            await ctx.expect.rejects(() => ctx.app.boards.openBoardWindow(root), { message: "Board is not trusted" });
            ctx.expect(await ctx.call("windows.count")).toBe(beforeCount);
            let dialogTitle = null;
            try { dialogTitle = await ctx.callText("dialogs[0].title", [], { dialog: true }); } catch { /* no dialog exists */ }
            ctx.expect(dialogTitle).toBe(null);
            const listing = (await ctx.app.boards.list()).find((board) => sameRoot(board.root, root));
            ctx.expect(listing?.trusted ?? false).toBe(false);
        } finally {
            await untrustBoard(ctx, root);
        }
    }),

    test("createShortcut writes to the explicit fixture path and refuses overwrite by default", async (ctx) => {
        const dir = await prepareWork(ctx, "create-shortcut");
        let root;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const linkPath = path.join(dir, "test-shortcut.lnk");
            const created = await ctx.app.boards.createShortcut(root, { linkPath });
            ctx.expect(sameRoot(created?.linkPath, linkPath)).toBe(true);
            ctx.expect(await ctx.app.fs.exists(linkPath)).toBe(true);
            await ctx.expect.rejects(() => ctx.app.boards.createShortcut(root, { linkPath }), { message: /already exists|overwrite/i });
            ctx.expect(await ctx.app.fs.exists(linkPath)).toBe(true);
        } finally {
            await cleanupBoard(ctx, root, null, dir);
        }
    }, { requires: ["windows"] }),

    test("a board window with an overflowing tab strip shows both scroll buttons", async (ctx) => {
        const dir = await prepareWork(ctx, "board-window-scroll");
        let root;
        let windowIndex;
        try {
            root = await ctx.app.boards.createBoard("Blank", dir);
            const before = await openWindowIndexes(ctx);
            await ctx.app.boards.openBoardWindow(root);
            windowIndex = await newWindowIndex(ctx, before);
            const inWindow = (path, args = []) => ctx.call(`windows[${windowIndex}].${path}`, args);
            const overflows = () => inWindow("window.screen.evaluate", ["() => { const w = document.querySelector('[data-name=\"page-tabs-wrapper\"]'); return w.scrollWidth > w.clientWidth; }"]);
            for (let added = 0; added < 60 && !(await overflows()); added++) await inWindow("pages.addEmptyPage");
            ctx.expect(await overflows()).toBe(true);
            await ctx.waitFor(() => inWindow("window.screen.evaluate", [
                "() => document.querySelector('[data-name=\"page-tabs-scroll-right\"]')?.previousElementSibling?.getAttribute('data-name') ?? ''",
            ]), (name) => name === "page-tabs-wrapper");
        } finally {
            if (windowIndex !== undefined) {
                try { await ctx.call(`windows[${windowIndex}].window.close`, []); } catch { /* already closed */ }
            }
            await untrustBoard(ctx, root);
            await removeWork(ctx, dir);
        }
    }),
];
