// Which board a trust record belongs to: rename keeps the record, another board at the path is asked about.
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { samePath } from "../../../helpers/path-comparison.mjs";
import { closeBoardPage, openBoardPage, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../../helpers/boards.mjs";
import { bestEffort, editRecord, editTrustFile, readFromBoard, seedRemembered, trustRecord, userData } from "../../helpers.mjs";

const TRUST_TITLE = "Trust this board?";
const CHANGE_TITLE = "Board permissions changed";
const AUTHOR = "Fixture Author";
const BOARD_FILES = {
    execute: false, service: false, fileSystem: "board", openExternal: false, appScripting: false, network: false,
    clipboardRead: false, camera: false, microphone: false, computerAudio: false, geolocation: false,
    notifications: false, themes: false,
};
const LAUNCH = { requires: ["launch"] };

function manifest(name, permissions = BOARD_FILES, extra = {}) {
    return `${JSON.stringify({ schemaVersion: 1, name, author: AUTHOR, minBridgeVersion: "1.30.0", permissions, ...extra }, null, 2)}\n`;
}

/** Write a board folder. `script` is the whole app.js of the board. */
function writeBoard(root, name, { permissions, extra, script = "" } = {}) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "board-manifest.json"), manifest(name, permissions, extra));
    fs.writeFileSync(path.join(root, "index.html"),
        '<!doctype html><meta charset="utf-8"><title>Identity fixture</title><main>Identity fixture</main><script src="app.js"></script>\n');
    fs.writeFileSync(path.join(root, "app.js"), `${script}\n`);
}

/** A board that leaves ran.txt in its folder as soon as its page runs. */
function writeMarkingBoard(root, name) {
    writeBoard(root, name, { script: 'window.persephone.writeFile("ran.txt", "ran\\n");' });
}

function freshRoot(ctx, id) {
    const dir = ctx.fixture(`us2509/${id}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, "board");
}

async function trustedBoard(ctx, id, name, options) {
    const root = freshRoot(ctx, id);
    writeBoard(root, name, options);
    await trustFixtureBoard(ctx, root);
    return root;
}

/** The title of the open dialog, or null when there is none. */
function dialogTitle(active) {
    return active.call("dialogs[0].title", undefined, { dialog: true }).catch(() => null);
}

/**
 * Open the board and report what happens first: `ran` when its page runs without a question, else the dialog
 * title or "untrusted" for the page with the Trust button.
 */
// An untrusted board's facade refuses to be read at all, which is itself the answer.
async function isUntrusted(ctx, pageId) {
    try {
        return await ctx.app.pages[pageId].editor.renderState === "untrusted";
    } catch (error) {
        if (String(error?.message ?? error).includes("Board content is restricted")) return true;
        throw error;
    }
}

async function openAndWatch(ctx, state, root, ran) {
    state.open = ctx.call("boards.openBoard", [root], { dialog: true });
    state.open.catch(() => undefined);
    return ctx.waitFor(
        async (active) => {
            if (fs.existsSync(ran)) return "the board ran without a question";
            const title = await dialogTitle(active);
            if (title) return title;
            for (const page of await active.app.pages.all) {
                if (page.editor === "board-view" && await isUntrusted(active, page.id)) return "untrusted";
            }
            return null;
        },
        (value) => typeof value === "string",
        { timeout: 20000, dialog: true },
    );
}

/** The replaced board is asked about like a new one, and none of its code ran. */
async function expectAskedAsNew(ctx, state, root, ran) {
    const outcome = await openAndWatch(ctx, state, root, ran);
    ctx.expect(["untrusted", TRUST_TITLE].includes(outcome) ? "asked" : outcome).toBe("asked");
    state.register = ctx.call("boards.registerBoard", [root], { dialog: true });
    state.register.catch(() => undefined);
    await waitForBoardDialog(ctx, TRUST_TITLE);
    ctx.expect(fs.existsSync(ran)).toBe(false);
}

/** "opened" once a board page runs, or the title of the dialog that stopped it. */
async function openOrAsk(ctx, state, root) {
    state.open = ctx.call("boards.openBoard", [root], { dialog: true });
    state.open.catch(() => undefined);
    return ctx.waitFor(
        async (active) => {
            const title = await dialogTitle(active);
            if (title) return title;
            for (const page of await active.app.pages.all) {
                if (page.editor !== "board-view") continue;
                // Fails while a dialog is opening; the next round reads its title.
                try {
                    if (await active.app.pages[page.id].editor.frameReady === true) return "opened";
                } catch { return null; }
            }
            return null;
        },
        (value) => value !== null,
        { timeout: 20000, dialog: true },
    );
}

async function cleanup(ctx, roots, state) {
    await bestEffort(() => ctx.call("dialogs[0].cancel", [], { dialog: true }));
    await bestEffort(() => state.open);
    await bestEffort(() => state.register);
    await bestEffort(() => closeBoardPage(ctx, state.page?.id));
    for (const root of roots) await bestEffort(() => untrustBoard(ctx, root));
}

export default [
    test("board identity: a rename grants nothing new and keeps the remembered paths", async (ctx) => {
        const root = await trustedBoard(ctx, "rename", "US-2509 Rename Board");
        const newRoot = path.join(path.dirname(root), "renamed");
        const state = {};
        try {
            const { data, folder, file } = await seedRemembered(ctx, root, "us2509/rename-data");
            writeBoard(root, "US-2509 Rename Board", { permissions: { ...BOARD_FILES, themes: true } });
            ctx.expect(samePath(await ctx.app.boards.renameBoard(root, "renamed"), newRoot)).toBe(true);
            ctx.expect(trustRecord(data, root)).toBe(undefined);
            const record = trustRecord(data, newRoot);
            ctx.expect(record.permissions.flags.themes).toBe(false);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
            state.open = ctx.call("boards.openBoard", [newRoot], { dialog: true });
            state.open.catch(() => undefined);
            await waitForBoardDialog(ctx, CHANGE_TITLE);
            const change = await ctx.call("dialogs[0].change", undefined, { dialog: true });
            ctx.expect(change.changes).toEqual([{ flag: "themes", kind: "added", from: false, to: true }]);
        } finally {
            await cleanup(ctx, [root, newRoot], state);
        }
    }, LAUNCH),

    test("board identity: another board put at a trusted path while the app was closed is asked about", async (ctx) => {
        const root = await trustedBoard(ctx, "swap-closed", "US-2509 First Board");
        const ran = path.join(root, "ran.txt");
        const state = {};
        try {
            const { data } = await seedRemembered(ctx, root, "us2509/swap-closed-data");
            await ctx.restartApp(() => {
                fs.rmSync(root, { recursive: true, force: true });
                writeMarkingBoard(root, "US-2509 Second Board");
            });
            await expectAskedAsNew(ctx, state, root, ran);
            ctx.expect(trustRecord(data, root)).toBe(undefined);
            await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
            await state.register;
            await ctx.waitFor(() => fs.existsSync(ran), (value) => value === true, { timeout: 15000 });
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants ?? []).toEqual([]);
            ctx.expect(record.fileGrants ?? []).toEqual([]);
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: another board put at a trusted path while the app runs is asked about", async (ctx) => {
        const root = await trustedBoard(ctx, "swap-running", "US-2509 Running First Board");
        const ran = path.join(root, "ran.txt");
        const state = {};
        try {
            writeMarkingBoard(root, "US-2509 Running Second Board");
            await expectAskedAsNew(ctx, state, root, ran);
            ctx.expect(trustRecord(await userData(ctx), root)).toBe(undefined);
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: a record without an identity takes the board that is there, without a question", async (ctx) => {
        const root = await trustedBoard(ctx, "upgrade", "US-2509 Upgrade Board");
        const state = {};
        try {
            const data = await editRecord(ctx, root, (record) => { delete record.identity; });
            state.page = await openBoardPage(ctx, root);
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            ctx.expect(trustRecord(data, root).identity).toEqual({ author: AUTHOR, name: "US-2509 Upgrade Board" });
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: an old record whose folder was gone is asked about", async (ctx) => {
        const root = freshRoot(ctx, "upgrade-gone");
        const ran = path.join(root, "ran.txt");
        const state = {};
        try {
            const data = await editTrustFile(ctx, (boards) => boards.push({
                root, permissions: { kind: "flags", flags: BOARD_FILES }, folderGrants: [], fileGrants: [], uses: [],
            }));
            ctx.expect(await ctx.app.boards.list()).toBeTruthy();
            writeMarkingBoard(root, "US-2509 Late Board");
            await expectAskedAsNew(ctx, state, root, ran);
            ctx.expect(trustRecord(data, root)).toBe(undefined);
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: an unchanged board, also one whose folder was away, is not asked about", async (ctx) => {
        const uses = { uses: [{ id: "terminal", version: 1 }] };
        const root = await trustedBoard(ctx, "away", "US-2509 Away Board", { extra: uses });
        const away = `${root}-away`;
        const state = {};
        try {
            const { data, folder, file } = await seedRemembered(ctx, root, "us2509/away-data");
            state.page = await openBoardPage(ctx, root);
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            await closeBoardPage(ctx, state.page.id);
            state.page = undefined;
            await ctx.restartApp(() => fs.renameSync(root, away));
            await ctx.app.boards.list();
            ctx.expect(trustRecord(data, root).uses).toEqual(uses.uses);
            await ctx.restartApp(() => fs.renameSync(away, root));
            ctx.expect(await openOrAsk(ctx, state, root)).toBe("opened");
            state.page = await openBoardPage(ctx, root);
            const record = trustRecord(data, root);
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);
        } finally {
            if (fs.existsSync(away) && !fs.existsSync(root)) fs.renameSync(away, root);
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: a board whose manifest cannot be read runs without the stored permissions", async (ctx) => {
        const name = "US-2509 Broken Manifest Board";
        const root = await trustedBoard(ctx, "broken", name);
        const state = {};
        try {
            const { data, folder, file } = await seedRemembered(ctx, root, "us2509/broken-data");
            await ctx.restartApp(() => fs.writeFileSync(path.join(root, "board-manifest.json"), "{ not json\n"));
            ctx.expect(await openOrAsk(ctx, state, root)).toBe("opened");
            state.page = await openBoardPage(ctx, root);
            ctx.expect(await readFromBoard(state.page, file)).toContain("permission-denied");
            const record = trustRecord(data, root);
            ctx.expect(record.permissions.flags.fileSystem).toBe("board");
            ctx.expect(record.folderGrants).toEqual([folder]);
            ctx.expect(record.fileGrants).toEqual([file]);

            // The manifest is fine again. A file request of the open page, not a new mount, must notice it.
            fs.writeFileSync(path.join(root, "board-manifest.json"), manifest(name));
            await state.page.editor.evaluate("() => { setTimeout(() => fetch('app.js'), 0); return true; }");
            await ctx.waitFor(
                async () => {
                    try { return await readFromBoard(state.page, file); } catch { return null; } // the frame is being replaced
                },
                (value) => value === "made-up file content\n",
                { timeout: 20000 },
            );
            ctx.expect(await dialogTitle(ctx)).toBe(null);
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),

    test("board identity: a page that reloads inside a replaced folder does not run the new code", async (ctx) => {
        const root = await trustedBoard(ctx, "reload", "US-2509 Reload First Board");
        const ran = path.join(root, "ran.txt");
        const state = {};
        try {
            state.page = await openBoardPage(ctx, root);
            writeMarkingBoard(root, "US-2509 Reload Second Board");
            await state.page.editor.evaluate("() => { setTimeout(() => location.reload(), 0); return true; }");
            const outcome = await ctx.waitFor(
                async (active) => {
                    if (fs.existsSync(ran)) return "the new code ran";
                    return await isUntrusted(active, state.page.id) ? "untrusted" : null;
                },
                (value) => value !== null,
                { timeout: 20000 },
            );
            ctx.expect(outcome).toBe("untrusted");
            ctx.expect(fs.existsSync(ran)).toBe(false);
            ctx.expect(trustRecord(await userData(ctx), root)).toBe(undefined);
        } finally {
            await cleanup(ctx, [root], state);
        }
    }, LAUNCH),
];
