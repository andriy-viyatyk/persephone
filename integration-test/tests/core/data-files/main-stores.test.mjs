// Main-process data files (US-2465): damaged and locked files inside the isolated test profile only.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";

const BOARD = "bridge/bridge-board";
/** Cut-off JSON, as a killed in-place write leaves it. */
const CUT = '{"cut';
/** For calls that the unfixed trust service may never answer. */
const BOUNDED = { dialog: true, timeout: 15000 };

async function dataFolder(ctx) {
    return path.join((await ctx.app.main.runtime.paths).userData, "data");
}

/** Names of the kept copies of `fileName` in `folder`. */
function keptCopies(folder, fileName) {
    if (!fs.existsSync(folder)) return [];
    return fs.readdirSync(folder).filter((name) => name.startsWith(`${fileName}.`) && name.endsWith(".bad"));
}

function removeKeptCopies(folder, fileName) {
    for (const name of keptCopies(folder, fileName)) fs.rmSync(path.join(folder, name), { force: true });
}

/** `ctx.waitFor` that returns the last value instead of throwing, so one assertion can report every difference. */
async function settle(ctx, read, done, timeout = 8000) {
    let last;
    try {
        await ctx.waitFor(async (active) => { last = await read(active); return last; }, done, { timeout });
    } catch { /* The caller asserts on the last value. */ }
    return last;
}

const alertMessages = async (ctx) => (await ctx.app.ui.alerts.list()).map((alert) => alert.message);

const isTrusted = (boards, root) => boards.some((board) => samePath(board.root, root) && board.trusted);

/**
 * Open `file` with no sharing from another process, as a virus scanner or a backup tool can.
 * Resolves with the release function.
 */
async function lockFile(file) {
    const script = `$f=[IO.File]::Open('${file.replaceAll("'", "''")}','Open','Read','None'); 'locked'; [Console]::In.ReadLine(); $f.Close()`;
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    let output = "";
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk; });
    await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`The lock process exited with ${code}: ${errors}`)));
        child.stdout.on("data", (chunk) => {
            output += chunk;
            if (output.includes("locked")) resolve();
        });
    });
    return async () => {
        child.stdin.end();
        await exited;
    };
}

/** The `store.json` of the board at `root`, found through the `board.json` beside it. */
function boardStorePath(data, root) {
    const storage = path.join(data, "board-storage");
    const folder = fs.readdirSync(storage).find((name) => {
        try { return samePath(JSON.parse(fs.readFileSync(path.join(storage, name, "board.json"), "utf8")).boardRoot, root); }
        catch { return false; }
    });
    if (!folder) throw new Error("The board has no storage folder.");
    return path.join(storage, folder, "store.json");
}

const storageSet = (page, key, value) => page.editor.evaluate(
    `async () => { await window.persephone.storage.set(${JSON.stringify(key)}, ${JSON.stringify(value)}); return true; }`);

/** The stored value, `null` when absent, or the error text when the store refuses the call. */
const storageGet = (page, key) => page.editor.evaluate(
    `async () => { try { return (await window.persephone.storage.get(${JSON.stringify(key)})) ?? null; } catch (error) { return "error: " + error.message; } }`);

async function windowCount(ctx) {
    const snapshot = await ctx.app.main.runtime.processes;
    return snapshot.processes.flatMap((entry) => entry.owners ?? []).filter((owner) => owner.kind === "window").length;
}

export default [
    test("a damaged board store lets the board store again", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        let data;
        let store;
        try {
            data = await dataFolder(ctx);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await storageSet(page, "us2465", "before");
            await closeBoardPage(ctx, page.id);
            page = undefined;
            store = boardStorePath(data, root);

            await ctx.restartApp(() => fs.writeFileSync(store, CUT));
            await ctx.app.ui.alerts.closeAll();
            page = await openBoardPage(ctx, root);

            const read = await storageGet(page, "us2465");
            let written;
            try {
                await storageSet(page, "us2465", "after");
                written = await storageGet(page, "us2465");
            } catch (error) {
                written = `error: ${error.message}`;
            }
            const copies = keptCopies(path.dirname(store), "store.json");
            const messages = await settle(ctx, alertMessages, (list) => list.some((message) => message.includes("store.json.")));

            ctx.expect({
                read,
                written,
                copies: copies.map((name) => fs.readFileSync(path.join(path.dirname(store), name), "utf8")),
                alertsNamingTheCopy: (messages ?? []).filter((message) => copies.some((name) => message.includes(name))).length,
            }).toEqual({ read: null, written: "after", copies: [CUT], alertsNamingTheCopy: 1 });
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            if (store) {
                removeKeptCopies(path.dirname(store), "store.json");
                fs.rmSync(store, { force: true });
            }
            try { await ctx.app.ui.alerts.closeAll(); } catch { /* cleanup */ }
        }
    }, { requires: ["launch"] }),

    test("a board store write replaces the file and never edits it in place", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        let probe;
        try {
            const data = await dataFolder(ctx);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await storageSet(page, "us2465", "first");
            const store = boardStorePath(data, root);
            const first = fs.readFileSync(store, "utf8");
            probe = path.join(path.dirname(store), "probe.json");
            fs.rmSync(probe, { force: true });
            fs.linkSync(store, probe);

            await storageSet(page, "us2465", "second");

            ctx.expect(fs.readFileSync(probe, "utf8")).toBe(first);
            ctx.expect(JSON.parse(fs.readFileSync(store, "utf8")).us2465).toBe("second");
            ctx.expect(fs.readdirSync(path.dirname(store)).filter((name) => name.includes(".tmp"))).toEqual([]);
        } finally {
            if (probe) fs.rmSync(probe, { force: true });
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }, { requires: ["launch"] }),

    test("damaged data files are kept, reported once, and old trust stays removed", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const names = ["openWindows.json", "browser-permissions.json", "trustedBoards.json"];
        let data;
        try {
            data = await dataFolder(ctx);
            const oldList = path.join(data, "trustedBoards.txt");

            await ctx.restartApp(() => {
                for (const name of names) {
                    removeKeptCopies(data, name);
                    fs.writeFileSync(path.join(data, name), CUT);
                }
                fs.writeFileSync(oldList, `${root}\n`);
            });
            // Forces the trust list to be loaded.
            const trustedNow = async (active) => {
                try { return isTrusted(await active.app.boards.list(), root); }
                catch (error) { return `error: ${error.message}`; }
            };
            const trusted = await trustedNow(ctx);
            const messages = await settle(ctx, alertMessages,
                (list) => names.every((name) => list.some((message) => message.includes(`${name}.`))));
            const copies = Object.fromEntries(names.map((name) => [name,
                keptCopies(data, name).map((copy) => fs.readFileSync(path.join(data, copy), "utf8"))]));
            const reports = Object.fromEntries(names.map((name) => [name,
                (messages ?? []).filter((message) => message.includes(`${name}.`)).length]));

            ctx.expect({ copies, reports, trusted }).toEqual({
                copies: Object.fromEntries(names.map((name) => [name, [CUT]])),
                reports: Object.fromEntries(names.map((name) => [name, 1])),
                trusted: false,
            });

            const before = names.flatMap((name) => keptCopies(data, name)).sort();
            await ctx.restartApp();
            const trustedAgain = await trustedNow(ctx);
            const later = await alertMessages(ctx);
            ctx.expect({
                trusted: trustedAgain,
                copies: names.flatMap((name) => keptCopies(data, name)).sort(),
                reports: later.filter((message) => message.includes(".bad")),
            }).toEqual({ trusted: false, copies: before, reports: [] });
        } finally {
            if (data) {
                fs.rmSync(path.join(data, "trustedBoards.txt"), { force: true });
                for (const name of names) removeKeptCopies(data, name);
            }
            await untrustBoard(ctx, root);
            try { await ctx.app.ui.alerts.closeAll(); } catch { /* cleanup */ }
        }
    }, { requires: ["launch"] }),

    test("a locked trust list at start is not replaced", async (ctx) => {
        const boardA = ctx.fixture("us-2465/board-a");
        const boardB = ctx.fixture("us-2465/board-b");
        let release;
        let passed = false;
        try {
            const data = await dataFolder(ctx);
            const list = path.join(data, "trustedBoards.json");
            for (const root of [boardA, boardB]) fs.cpSync(fixtureBoard(ctx, BOARD), root, { recursive: true });
            await trustFixtureBoard(ctx, boardA);
            const copiesBefore = keptCopies(data, "trustedBoards.json");

            await ctx.restartApp(async () => { release = await lockFile(list); });
            // The list is loaded while it is locked (at start, and again by this read).
            try { await ctx.call("boards.list", [], BOUNDED); } catch { /* A locked list may reject the read. */ }
            await release();
            release = undefined;

            // Bounded: a trust service that cached the failed load can leave these calls unanswered.
            let trustFailure = null;
            try {
                await ctx.call("boards.registerBoard", [boardB], BOUNDED);
                await waitForBoardDialog(ctx, "Trust this board?");
                await ctx.call("dialogs[0].click", ["Trust Board"], BOUNDED);
            } catch (error) {
                trustFailure = error.message;
            }
            const boards = await settle(ctx,
                async (active) => {
                    try { return await active.call("boards.list", [], BOUNDED); }
                    catch (error) { return `error: ${error.message}`; }
                },
                (list) => Array.isArray(list) && isTrusted(list, boardA) && isTrusted(list, boardB));
            ctx.expect({
                trustFailure,
                trustedA: Array.isArray(boards) && isTrusted(boards, boardA),
                trustedB: Array.isArray(boards) && isTrusted(boards, boardB),
                newCopies: keptCopies(data, "trustedBoards.json").filter((name) => !copiesBefore.includes(name)),
            }).toEqual({ trustFailure: null, trustedA: true, trustedB: true, newCopies: [] });
            passed = true;
        } finally {
            await release?.();
            // A failed run can leave an unanswered call or a cached failed load behind.
            if (!passed) await ctx.restartApp();
            await untrustBoard(ctx, boardA);
            await untrustBoard(ctx, boardB);
        }
    }, { requires: ["launch", "windows"] }),

    test("a window closes although the window list cannot be saved", async (ctx) => {
        let release;
        let closed = false;
        let list;
        try {
            const data = await dataFolder(ctx);
            list = path.join(data, "openWindows.json");
            const before = await windowCount(ctx);
            const index = await ctx.app.window.openNew();
            await ctx.waitFor(windowCount, (count) => count === before + 1, { timeout: 15000 });
            // The new window answers, so its renderer can take the close request.
            await ctx.waitFor(`windows[${index}].pages.all`, (pages) => Array.isArray(pages), { timeout: 15000, retryErrors: true });

            release = await lockFile(list);
            try { await ctx.call(`windows[${index}].window.close`, []); } catch { /* The window can go before it answers. */ }
            const after = await settle(ctx, windowCount, (count) => count === before, 10000);
            closed = after === before;
            ctx.expect(after).toBe(before);
        } finally {
            await release?.();
            // The close could not save the list, so the file still names the second window. A later test starts
            // from this profile: a name change saves the list again. A window that stayed behind cannot be closed
            // any more, so then the app restarts with the list written back.
            if (closed) {
                await ctx.set("windows[0].name", "us2465-list");
                await ctx.set("windows[0].name", null);
            } else {
                await ctx.restartApp(() => fs.writeFileSync(list, JSON.stringify([{ index: 0 }])));
            }
        }
    }, { requires: ["launch", "windows"] }),
];
