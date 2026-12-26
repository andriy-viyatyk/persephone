// What a permission change does to the files and folders a user remembered for a board (US-2505).
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { bestEffort, editRecord, editTrustFile, readFromBoard, seedRemembered, trustRecord } from "../helpers.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../helpers/boards.mjs";
import { startCall } from "../../helpers/pending-call.mjs";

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

async function setManifest(ctx, root, permissions) {
    await resetBoardFile(ctx, root, "board-manifest.json", manifest(permissions));
}

/** Trust the board with `permissions`; `remember` also seeds remembered paths. */
async function trustedBoard(ctx, permissions, remember = true) {
    const root = fixtureBoard(ctx, "permissions/widen-board");
    await setManifest(ctx, root, permissions);
    await trustFixtureBoard(ctx, root);
    return { root, seeded: remember ? await seedRemembered(ctx, root, "us2505-data") : undefined };
}

/** Open the board, change its manifest and reload it up to the change dialog. */
async function reloadWithChange(ctx, state, root, permissions) {
    state.page = await openBoardPage(ctx, root);
    await setManifest(ctx, root, permissions);
    state.reloaded = startCall(ctx, `pages["${state.page.id}"].editor.reload`);
    await waitForBoardDialog(ctx, CHANGE_TITLE);
}

async function accept(ctx, state) {
    await ctx.call("dialogs[0].click", ["Accept"], { dialog: true });
    ctx.expect(JSON.parse(await state.reloaded()).frameReady).toBe(true);
}

async function cleanup(ctx, root, state) {
    await bestEffort(() => ctx.call("dialogs[0].cancel", [], { dialog: true }));
    await bestEffort(() => state.reloaded?.());
    await bestEffort(() => state.reopen);
    await bestEffort(() => closeBoardPage(ctx, state.page?.id));
    await bestEffort(() => untrustBoard(ctx, root));
    await bestEffort(() => setManifest(ctx, root, ALL_FALSE));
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
            await bestEffort(() => state.reloaded());
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
            ctx.expect(record.permissions.flags.themes).toBe(false);
            await bestEffort(() => closeBoardPage(ctx, state.page?.id));
            state.page = undefined;
            state.reopen = ctx.call("boards.openBoard", [root], { dialog: true });
            state.reopen.catch(() => undefined);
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
            state.reopen = ctx.call("boards.openBoard", [root], { dialog: true });
            state.reopen.catch(() => undefined);
            await waitForBoardDialog(ctx, CHANGE_TITLE);
            const change = await ctx.call("dialogs[0].change", undefined, { dialog: true });
            ctx.expect(change.changes).toEqual([{ flag: "themes", kind: "added", from: false, to: true }]);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    test("permission change: an unreadable manifest ends the board's watch", async (ctx) => {
        const { root } = await trustedBoard(ctx, BOARD_FILES, false);
        const state = {};
        try {
            state.page = await openBoardPage(ctx, root);
            // The rebuild reloads the frame, so the frame keeps the end of the watch in its session storage.
            await state.page.editor.evaluate(`async () => {
                sessionStorage.removeItem("us2608-ended");
                await window.persephone.watch(".", (batch) => {
                    if (batch.ended) sessionStorage.setItem("us2608-ended", batch.ended);
                });
            }`);
            ctx.expect((await ctx.call("main.watchers.subscriptions")).some(({ owner }) => owner.kind === "board")).toBe(true);
            await resetBoardFile(ctx, root, "board-manifest.json", "{ broken");
            // Running a program rechecks the board, which rebuilds the trust snapshot. The program itself is denied.
            await state.page.editor.evaluate(`async () => {
                try { await window.persephone.execute('node -v').getText(); } catch { /* denied */ }
            }`);
            // No watch of the board may be left. A frame that reloaded first is no longer there to be told.
            const ownWatches = async () => (await ctx.call("main.watchers.subscriptions"))
                .filter(({ owner }) => owner.kind === "board" && path.relative(owner.boardRoot, root) === "");
            await ctx.waitFor(ownWatches, (watches) => watches.length === 0,
                { timeout: 10000, message: "the watch of the board did not end" });
            const ended = await state.page.editor.evaluate("() => sessionStorage.getItem('us2608-ended')");
            ctx.expect([null, "revoked"]).toContain(ended);
        } finally {
            await bestEffort(() => setManifest(ctx, root, BOARD_FILES));
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),

    // The app's own watches wait for a lost folder; a board's watch ends, as its contract says (US-2605).
    test("permission change: a board's watch ends when its folder is deleted", async (ctx) => {
        const { root } = await trustedBoard(ctx, BOARD_FILES, false);
        const state = {};
        const watched = path.join(root, "us2605-watched");
        try {
            await ctx.app.fs.mkdir(watched);
            state.page = await openBoardPage(ctx, root);
            await state.page.editor.evaluate(`async () => {
                window.ended = [];
                await window.persephone.watch("us2605-watched", (batch) => { if (batch.ended) window.ended.push(batch.ended); });
            }`);
            await ctx.app.fs.removeDir(watched, true);
            const ended = await ctx.waitFor(
                () => state.page.editor.evaluate("() => window.ended"),
                (value) => value.length > 0,
                { timeout: 10000 },
            );
            ctx.expect(ended).toEqual(["removed"]);
        } finally {
            await cleanup(ctx, root, state);
        }
    }, LAUNCH),
];
