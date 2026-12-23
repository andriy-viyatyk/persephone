// What a permission change does to the files and folders a user remembered for a board (US-2505).
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../helpers/boards.mjs";

const NAME = "US-2505 Widen Board";
const CHANGE_TITLE = "Board permissions changed";
const LINE = '[data-name="board-permission-change-remembered"]';
const KEPT_TEXT = "Accepting keeps the 2 files and folders you remembered for this board.";

const ALL_FALSE = {
    execute: false,
    service: false,
    fileSystem: false,
    openExternal: false,
    appScripting: false,
    network: false,
    clipboardRead: false,
    camera: false,
    microphone: false,
    computerAudio: false,
    geolocation: false,
    notifications: false,
    themes: false,
};

const BOARD_FILES = { ...ALL_FALSE, fileSystem: "board" };

function manifest(permissions = ALL_FALSE, name = NAME) {
    return `${JSON.stringify({
        schemaVersion: 1,
        name,
        author: "Fixture Author",
        minBridgeVersion: "1.30.0",
        permissions,
    }, null, 2)}\n`;
}

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

async function userData(ctx) {
    return (await ctx.app.main.runtime.paths).userData;
}

function trustFile(data) {
    return path.join(data, "data", "trustedBoards.json");
}

function readTrust(data) {
    return JSON.parse(fs.readFileSync(trustFile(data), "utf8"));
}

function trustRecord(data, root) {
    return readTrust(data).boards.find((board) => samePath(board.root, root));
}

/** Edit the trust file while the app is stopped. */
async function editTrustFile(ctx, change) {
    const data = await userData(ctx);
    await ctx.restartApp(() => {
        const file = trustFile(data);
        const content = fs.existsSync(file) ? readTrust(data) : { version: 1, boards: [] };
        change(content.boards);
        fs.writeFileSync(file, JSON.stringify(content, null, 2));
    });
    return data;
}

function editRecord(ctx, root, change) {
    return editTrustFile(ctx, (boards) => change(boards.find((board) => samePath(board.root, root))));
}

/** A folder and a file outside the board, stored on the record as if the user had allowed them. */
async function seedRemembered(ctx, root) {
    const base = ctx.fixture("us2505-data");
    fs.mkdirSync(path.join(base, "folder"), { recursive: true });
    fs.writeFileSync(path.join(base, "folder", "a.txt"), "made-up folder content\n");
    fs.writeFileSync(path.join(base, "file.txt"), "made-up file content\n");
    const folder = fs.realpathSync.native(path.join(base, "folder"));
    const file = fs.realpathSync.native(path.join(base, "file.txt"));
    const data = await editRecord(ctx, root, (record) => {
        record.folderGrants = [folder];
        record.fileGrants = [file];
    });
    return { data, folder, file };
}

async function setManifest(ctx, root, permissions) {
    await resetBoardFile(ctx, root, "board-manifest.json", manifest(permissions));
}

/** Trust the board with `permissions`; `remember` also seeds remembered paths. */
async function trustedBoard(ctx, permissions, remember = true) {
    const root = fixtureBoard(ctx, "permissions/widen-board");
    await setManifest(ctx, root, permissions);
    await trustFixtureBoard(ctx, root);
    return { root, seeded: remember ? await seedRemembered(ctx, root) : undefined };
}

/** Open the board, change its manifest and reload it up to the change dialog. */
async function reloadWithChange(ctx, state, root, permissions) {
    state.page = await openBoardPage(ctx, root);
    await setManifest(ctx, root, permissions);
    state.reload = ctx.call(`pages["${state.page.id}"].editor.reload`, [], { dialog: true });
    state.reload.catch(() => undefined);
    await waitForBoardDialog(ctx, CHANGE_TITLE);
}

async function accept(ctx, state) {
    await ctx.call("dialogs[0].click", ["Accept"], { dialog: true });
    await state.reload;
    await ctx.waitFor(`pages[${JSON.stringify(state.page.id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
}

async function cleanup(ctx, root, state) {
    await bestEffort(() => ctx.call("dialogs[0].cancel", [], { dialog: true }));
    await bestEffort(() => state.reload);
    await bestEffort(() => closeBoardPage(ctx, state.page?.id));
    await bestEffort(() => untrustBoard(ctx, root));
    await bestEffort(() => setManifest(ctx, root, ALL_FALSE));
}

function readFromBoard(page, file) {
    return page.editor.evaluate(
        "(file) => (async () => { try { return await window.persephone.readFile(file); } catch (error) { return String(error); } })()",
        { args: [file] },
    );
}

const LAUNCH = { requires: ["launch"] };

export default [
    test("permission change: an accepted permission change keeps the remembered folder and file", async (ctx) => {
        const { root, seeded } = await trustedBoard(ctx, BOARD_FILES);
        const { data, folder, file } = seeded;
        const state = {};
        try {
            await reloadWithChange(ctx, state, root, { ...BOARD_FILES, themes: true });
            const change = await ctx.call("dialogs[0].change", undefined, { dialog: true });
            ctx.expect(change.remembered).toEqual({ folderGrants: [folder], fileGrants: [file] });
            ctx.expect(await ctx.call("dialogs[0].rememberedNote", undefined, { dialog: true })).toBe(`${KEPT_TEXT}\n${folder}\n${file}`);
            ctx.expect(await ctx.call("window.screen.evaluate", [
                `() => { const line = document.querySelector('${LINE}'); return line ? { text: line.textContent, title: line.title } : null; }`,
            ], { dialog: true })).toEqual({ text: KEPT_TEXT, title: `${folder}\n${file}` });
            await accept(ctx, state);
            ctx.expect(await readFromBoard(state.page, file)).toBe("made-up file content\n");
            const listing = await state.page.editor.evaluate(
                "(folder) => (async () => JSON.stringify(await window.persephone.listFolder(folder)))()",
                { args: [folder] },
            );
            ctx.expect(listing).toContain("a.txt");
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    test("permission change: a refused permission change keeps the remembered paths and grants nothing", async (ctx) => {
        const { root, seeded } = await trustedBoard(ctx, BOARD_FILES);
        const { data, folder, file } = seeded;
        const state = {};
        try {
            await reloadWithChange(ctx, state, root, { ...BOARD_FILES, themes: true });
            await ctx.call("dialogs[0].cancel", [], { dialog: true });
            await bestEffort(() => state.reload);
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
            ctx.expect(record.permissions.flags.themes).toBe(false);
            await bestEffort(() => closeBoardPage(ctx, state.page?.id));
            state.page = undefined;
            state.reload = ctx.call("boards.openBoard", [root], { dialog: true });
            state.reload.catch(() => undefined);
            await waitForBoardDialog(ctx, CHANGE_TITLE);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    test("permission change: kept paths grant nothing once file access is removed", async (ctx) => {
        const { root, seeded } = await trustedBoard(ctx, BOARD_FILES);
        const { data, folder, file } = seeded;
        const state = {};
        try {
            await reloadWithChange(ctx, state, root, { ...ALL_FALSE, themes: true });
            await accept(ctx, state);
            ctx.expect(await readFromBoard(state.page, file)).toContain("permission-denied");
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    test("permission change: unregistering then trusting again starts with no remembered paths", async (ctx) => {
        const { root, seeded } = await trustedBoard(ctx, BOARD_FILES);
        try {
            await ctx.app.boards.unregisterBoard(root);
            await trustFixtureBoard(ctx, root);
            const record = trustRecord(seeded.data, root);
            ctx.expect(record.folderGrants ?? []).toEqual([]);
            ctx.expect(record.fileGrants ?? []).toEqual([]);
        } finally {
            await cleanup(ctx, root, {});
        }
    }, LAUNCH),

    test("permission change: creating a board over a stale trust record starts with no remembered paths", async (ctx) => {
        const dir = ctx.fixture("us2505-create");
        const root = path.join(dir, "Stale");
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        try {
            const data = await editTrustFile(ctx, (boards) => boards.push({
                root,
                permissions: { kind: "flags", flags: BOARD_FILES },
                folderGrants: [dir],
                fileGrants: [path.join(dir, "file.txt")],
                uses: [],
            }));
            ctx.expect(samePath(await ctx.app.boards.createBoard("Stale", dir), root)).toBe(true);
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants ?? []).toEqual([]);
            ctx.expect(record.fileGrants ?? []).toEqual([]);
        } finally {
            await bestEffort(() => untrustBoard(ctx, root));
            await bestEffort(() => fs.rmSync(dir, { recursive: true, force: true }));
        }
    }, LAUNCH),

    test("permission change: a stored grant with flags in the old order shows no pending change", async (ctx) => {
        const { root } = await trustedBoard(ctx, ALL_FALSE, false);
        const state = {};
        try {
            await editRecord(ctx, root, (record) => {
                delete record.permissions.flags.themes;
                delete record.permissions.flags.computerAudio;
            });
            state.page = await openBoardPage(ctx, root);
            await ctx.app.pages.showPage(state.page.id);
            await ctx.app.window.screen.click('[data-name="board-toolbar-more"]');
            await ctx.app.window.screen.click('text="Board properties"');
            await ctx.waitFor(
                (active) => active.app.pages[state.page.id].editor.id,
                (editorId) => editorId === "board-info",
            );
            const properties = await ctx.app.pages[state.page.id].editor.properties;
            ctx.expect(properties.permissionChangePending).toBe(false);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    test("permission change: a real change on an old-order record still asks", async (ctx) => {
        const { root } = await trustedBoard(ctx, ALL_FALSE, false);
        const state = {};
        try {
            await editRecord(ctx, root, (record) => {
                delete record.permissions.flags.themes;
                delete record.permissions.flags.computerAudio;
            });
            await setManifest(ctx, root, { ...ALL_FALSE, themes: true });
            state.reload = ctx.call("boards.openBoard", [root], { dialog: true });
            state.reload.catch(() => undefined);
            await waitForBoardDialog(ctx, CHANGE_TITLE);
            const change = await ctx.call("dialogs[0].change", undefined, { dialog: true });
            ctx.expect(change.changes).toEqual([{ flag: "themes", kind: "added", from: false, to: true }]);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),
];
