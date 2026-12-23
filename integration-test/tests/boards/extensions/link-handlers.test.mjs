import { test } from "../../../lib/context.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const HANDLER = "link-handler";
const SOURCE = "link-handler-source";
const handlerBoard = (ctx) => fixtureBoard(ctx, HANDLER);
const sourceBoard = (ctx) => fixtureBoard(ctx, SOURCE);

async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

function isBoardPage(page) {
    return page.editor === "board-view" || page.editor?.startsWith("board-editor:");
}

/** Find the open page of a board by root without opening it: a link handler opens its own page. */
async function waitForBoardPage(ctx, root) {
    return ctx.waitFor(
        async (active) => {
            for (const page of await active.app.pages.all) {
                if (!isBoardPage(page)) continue;
                const boardRoot = await active.app.pages[page.id].editor.boardRoot;
                if (samePath(boardRoot, root)) return page.id;
            }
            return null;
        },
        (id) => id !== null,
        { timeout: 20000 },
    );
}

async function closeBoardPages(ctx, root) {
    for (const page of await ctx.app.pages.all) {
        if (!isBoardPage(page)) continue;
        try {
            if (samePath(await ctx.app.pages[page.id].editor.boardRoot, root)) await closeBoardPage(ctx, page.id);
        } catch { /* The page may already be closed. */ }
    }
}

async function cleanup(ctx, roots) {
    for (const root of roots) {
        await bestEffort(() => closeBoardPages(ctx, root));
        await bestEffort(() => untrustBoard(ctx, root));
    }
}

/**
 * A board exposes `app` from its own script after its page opens, so a read right after a link
 * opens the page can fail with "app" is not a member. Treat that as nothing recorded yet; any
 * other error still fails the test.
 */
async function boardList(read) {
    try { return await read(); }
    catch (error) {
        if (String(error?.message).includes('"app" is not a member')) return [];
        throw error;
    }
}

const receivedBy = (ctx, pageId) => boardList(() => ctx.app.pages[pageId].editor.app.received());

/** `ctx.script` result of an `app.pages.openUrl` attempt: "ok" or "error: <message>". */
const tryOpenUrl = (ctx, url) => ctx.script(
    `try { await app.pages.openUrl(${JSON.stringify(url)}); return "ok"; } catch (e) { return "error: " + e.message; }`,
);

const callerWindowTests = [
    test("a claimed link cold-starts the board and delivers the full URL", async (ctx) => {
        const root = handlerBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://catalog.schema.table")).toBe("ok");
            const pageId = await waitForBoardPage(ctx, root);
            const received = await ctx.waitFor(() => receivedBy(ctx, pageId), (items) => items.length === 1);
            ctx.expect(received[0].url).toBe("lhdb://catalog.schema.table");
            ctx.expect(typeof received[0].source).toBe("string");
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    test("scheme case is ignored, the opaque form works and concurrent links arrive", async (ctx) => {
        const root = handlerBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            await Promise.all([
                ctx.script(`await app.openRawLink("LHDB:first_table"); return "ok"`),
                ctx.script(`await app.openRawLink("lhdb://second.table#frag"); return "ok"`),
            ]);
            const pageId = await waitForBoardPage(ctx, root);
            const received = await ctx.waitFor(() => receivedBy(ctx, pageId), (items) => items.length === 2);
            const urls = received.map((item) => item.url).sort();
            ctx.expect(urls).toEqual(["lhdb://second.table#frag", "lhdb:first_table"]);
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    test("the board validates untrusted URLs and refuses bad ones", async (ctx) => {
        const root = handlerBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            await tryOpenUrl(ctx, "lhdb://good.table");
            const pageId = await waitForBoardPage(ctx, root);
            await ctx.waitFor(() => receivedBy(ctx, pageId), (items) => items.length === 1);
            const outcome = await ctx.script(
                `try { await app.openRawLink("lhdb://bad%20table;drop"); return "ok"; } catch (e) { return "error: " + e.message; }`,
            );
            ctx.expect(typeof outcome).toBe("string");
            const rejected = await ctx.waitFor(() => boardList(() => ctx.app.pages[pageId].editor.app.rejected()), (items) => items.length === 1);
            ctx.expect(rejected[0]).toBe("lhdb://bad%20table;drop");
            ctx.expect((await receivedBy(ctx, pageId)).length).toBe(1);
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    test("pages.openUrl rejects empty, spaced and unclaimed inputs", async (ctx) => {
        const root = handlerBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb:")).toContain("error:");
            ctx.expect(await tryOpenUrl(ctx, "lhdb://")).toContain("error:");
            ctx.expect(await tryOpenUrl(ctx, "lhdb: spaced")).toContain("error:");
            ctx.expect(await tryOpenUrl(ctx, "lhunclaimed://x")).toContain("error:");
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    test("another board's link reaches the claimant through openRawLink", async (ctx) => {
        const handler = handlerBoard(ctx);
        const source = sourceBoard(ctx);
        try {
            await trustFixtureBoard(ctx, handler);
            await trustFixtureBoard(ctx, source);
            const sourcePage = await openBoardPage(ctx, source);
            ctx.expect(await sourcePage.editor.app.openLink("lhdb://from.board")).toBe("ok");
            const handlerPageId = await waitForBoardPage(ctx, handler);
            const received = await ctx.waitFor(() => receivedBy(ctx, handlerPageId), (items) => items.length === 1);
            ctx.expect(received[0].url).toBe("lhdb://from.board");
            ctx.expect(received[0].source).toBe("board");
        } finally {
            await cleanup(ctx, [source, handler]);
        }
    }),

    test("a real iframe anchor reaches the claimant", async (ctx) => {
        const handler = handlerBoard(ctx);
        const source = sourceBoard(ctx);
        try {
            await trustFixtureBoard(ctx, handler);
            await trustFixtureBoard(ctx, source);
            const sourcePage = await openBoardPage(ctx, source);
            await sourcePage.editor.waitFor({ selector: "#handler-link" });
            await sourcePage.editor.click("#handler-link");
            const handlerPageId = await waitForBoardPage(ctx, handler);
            const received = await ctx.waitFor(() => receivedBy(ctx, handlerPageId), (items) => items.length === 1);
            ctx.expect(received[0].url).toBe("lhdb://from.anchor");
        } finally {
            await cleanup(ctx, [source, handler]);
        }
    }),

    test("the claiming board is pinned even when another board has higher capability priority", async (ctx) => {
        const handler = handlerBoard(ctx);
        const source = sourceBoard(ctx);
        try {
            await trustFixtureBoard(ctx, handler);
            await trustFixtureBoard(ctx, source);
            const sourcePage = await openBoardPage(ctx, source);
            // Both boards declare test.linkhandler.open; the source at priority 90, the handler at 50.
            ctx.expect(await sourcePage.editor.app.openLink("lhdb://pinned.table")).toBe("ok");
            const handlerPageId = await waitForBoardPage(ctx, handler);
            await ctx.waitFor(() => receivedBy(ctx, handlerPageId), (items) => items.length === 1);
            ctx.expect(await sourcePage.editor.app.received()).toEqual([]);
            // The second claimant still owns its own, unconflicted scheme.
            ctx.expect(await sourcePage.editor.app.openLink("lhsrc://own.scheme")).toBe("ok");
            const own = await ctx.waitFor(() => sourcePage.editor.app.received(), (items) => items.length === 1);
            ctx.expect(own[0].url).toBe("lhsrc://own.scheme");
            ctx.expect((await receivedBy(ctx, handlerPageId)).length).toBe(1);
        } finally {
            await cleanup(ctx, [source, handler]);
        }
    }),

    test("an untrusted claimant no longer routes its scheme", async (ctx) => {
        const root = handlerBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://before.removal")).toBe("ok");
            await waitForBoardPage(ctx, root);
            await closeBoardPages(ctx, root);
            await untrustBoard(ctx, root);
            const outcome = await ctx.waitFor(() => tryOpenUrl(ctx, "lhdb://after.removal"), (value) => value.startsWith("error:"));
            ctx.expect(outcome).toContain("lhdb");
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    test("a board cannot reach another board's content-provider scheme", async (ctx) => {
        const ext = fixtureBoard(ctx, "extensions/ext-board");
        const source = sourceBoard(ctx);
        try {
            await trustFixtureBoard(ctx, ext);
            await trustFixtureBoard(ctx, source);
            const sourcePage = await openBoardPage(ctx, source);
            const outcome = await sourcePage.editor.app.openLink("us2094://fixture/item.us2094");
            ctx.expect(outcome).toContain("error:");
            ctx.expect(outcome).toContain("does not own this link scheme");
        } finally {
            await cleanup(ctx, [source, ext]);
        }
    }),
];

// ── US-2279: link handlers across windows ──────────────────────────────────────────────────────
const wcall = (ctx, index, path, args = []) => ctx.call(`windows[${index}].${path}`, args);
const wscript = async (ctx, index, code) => (await wcall(ctx, index, "script.execute", [code])).text;
const openUrlScript = (url) => `try { await app.pages.openUrl(${JSON.stringify(url)}); return "ok"; } catch (e) { return "error: " + e.message; }`;

/** Ids of the board pages of `root` held by one window. */
async function boardPagesIn(ctx, index, root) {
    const ids = [];
    for (const page of await wcall(ctx, index, "pages.all")) {
        if (!isBoardPage(page)) continue;
        try {
            if (samePath(await wcall(ctx, index, `pages[${JSON.stringify(page.id)}].editor.boardRoot`), root)) ids.push(page.id);
        } catch { /* The page may be closing. */ }
    }
    return ids;
}

/** Window indexes are not reused after a window closes, so look for the window that holds the board. */
async function findBoardWindow(ctx, root) {
    for (let index = 1; index < 24; index++) {
        try {
            if ((await boardPagesIn(ctx, index, root)).length) return index;
        } catch { /* No window with this index. */ }
    }
    return null;
}

const receivedIn = (ctx, index, pageId) =>
    boardList(() => wcall(ctx, index, `pages[${JSON.stringify(pageId)}].editor.app.received`));

async function closeWindowBoards(ctx, index, root) {
    for (const id of await boardPagesIn(ctx, index, root)) {
        await bestEffort(() => wcall(ctx, index, "pages.closePage", [id]));
    }
}

const createWindow = (ctx) => ctx.call("windows.createTestWindow", []);

async function disposeWindow(ctx, created) {
    if (created) await bestEffort(() => ctx.call("windows.disposeTestWindow", [created.index, created.windowId]));
}

const waitForReceived = (ctx, index, pageId, count) =>
    ctx.waitFor(() => receivedIn(ctx, index, pageId), (items) => items.length === count, { timeout: 20000 });

const crossWindowTests = [
    test("a link focuses the board page that is open in another window", async (ctx) => {
        const root = handlerBoard(ctx);
        let second;
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://first.window")).toBe("ok");
            const pageId = await waitForBoardPage(ctx, root);
            await waitForReceived(ctx, 0, pageId, 1);
            second = await createWindow(ctx);
            ctx.expect(await wscript(ctx, second.index, openUrlScript("lhdb://from.second"))).toBe("ok");
            const received = await waitForReceived(ctx, 0, pageId, 2);
            ctx.expect(received.map((item) => item.url)).toEqual(["lhdb://first.window", "lhdb://from.second"]);
            ctx.expect((await boardPagesIn(ctx, second.index, root)).length).toBe(0);
            ctx.expect((await boardPagesIn(ctx, 0, root)).length).toBe(1);
        } finally {
            await closeWindowBoards(ctx, 0, root);
            await disposeWindow(ctx, second);
            await cleanup(ctx, [root]);
        }
    }, { requires: ["windows"] }),

    test("the caller window wins when it already shows the board", async (ctx) => {
        const root = handlerBoard(ctx);
        let second;
        try {
            await trustFixtureBoard(ctx, root);
            await tryOpenUrl(ctx, "lhdb://seed");
            const firstPage = await waitForBoardPage(ctx, root);
            await waitForReceived(ctx, 0, firstPage, 1);
            second = await createWindow(ctx);
            await wcall(ctx, second.index, "boards.openBoard", [root]);
            const secondPage = await ctx.waitFor(
                () => boardPagesIn(ctx, second.index, root),
                (ids) => ids.length === 1,
                { timeout: 20000 },
            );
            ctx.expect(await wscript(ctx, second.index, openUrlScript("lhdb://local.second"))).toBe("ok");
            const secondReceived = await waitForReceived(ctx, second.index, secondPage[0], 1);
            ctx.expect(secondReceived[0].url).toBe("lhdb://local.second");
            ctx.expect((await receivedIn(ctx, 0, firstPage)).length).toBe(1);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://local.first")).toBe("ok");
            await waitForReceived(ctx, 0, firstPage, 2);
            ctx.expect((await receivedIn(ctx, second.index, secondPage[0])).length).toBe(1);
        } finally {
            await closeWindowBoards(ctx, 0, root);
            if (second) await closeWindowBoards(ctx, second.index, root);
            await disposeWindow(ctx, second);
            await cleanup(ctx, [root]);
        }
    }, { requires: ["windows"] }),

    test("simultaneous cold clicks from two windows open one board page", async (ctx) => {
        const root = handlerBoard(ctx);
        let second;
        try {
            await trustFixtureBoard(ctx, root);
            second = await createWindow(ctx);
            const outcomes = await Promise.all([
                wscript(ctx, 0, openUrlScript("lhdb://cold.zero")),
                wscript(ctx, second.index, openUrlScript("lhdb://cold.one")),
            ]);
            ctx.expect(outcomes).toEqual(["ok", "ok"]);
            const holder = await ctx.waitFor(
                async () => {
                    const zero = await boardPagesIn(ctx, 0, root);
                    const one = await boardPagesIn(ctx, second.index, root);
                    return zero.length + one.length === 1 ? { index: zero.length ? 0 : second.index, id: zero[0] ?? one[0] } : null;
                },
                (value) => value !== null,
                { timeout: 20000 },
            );
            const received = await waitForReceived(ctx, holder.index, holder.id, 2);
            ctx.expect(received.map((item) => item.url).sort()).toEqual(["lhdb://cold.one", "lhdb://cold.zero"]);
        } finally {
            await closeWindowBoards(ctx, 0, root);
            if (second) await closeWindowBoards(ctx, second.index, root);
            await disposeWindow(ctx, second);
            await cleanup(ctx, [root]);
        }
    }, { requires: ["windows"] }),

    test("a link reaches the board page in a board-mode window", async (ctx) => {
        const root = handlerBoard(ctx);
        let boardWindowIndex;
        try {
            await trustFixtureBoard(ctx, root);
            const before = await ctx.call("windows.count");
            await ctx.app.boards.openBoardWindow(root);
            await ctx.waitFor("windows.count", (value) => value > before, { timeout: 15000 });
            boardWindowIndex = await ctx.waitFor(() => findBoardWindow(ctx, root), (index) => index !== null, { timeout: 20000 });
            const pageIds = await ctx.waitFor(() => boardPagesIn(ctx, boardWindowIndex, root), (ids) => ids.length === 1, { timeout: 20000 });
            await ctx.waitFor(`windows[${boardWindowIndex}].pages[${JSON.stringify(pageIds[0])}].editor.frameReady`, (value) => value === true, { timeout: 20000 });
            ctx.expect(await tryOpenUrl(ctx, "lhdb://board.mode")).toBe("ok");
            const received = await waitForReceived(ctx, boardWindowIndex, pageIds[0], 1);
            ctx.expect(received[0].url).toBe("lhdb://board.mode");
            ctx.expect((await boardPagesIn(ctx, 0, root)).length).toBe(0);
        } finally {
            if (boardWindowIndex !== undefined) await bestEffort(() => ctx.call(`windows[${boardWindowIndex}].window.close`, []));
            await cleanup(ctx, [root]);
        }
    }, { requires: ["windows"] }),

    test("a minimized window holding the board is restored by a link", async (ctx) => {
        const root = handlerBoard(ctx);
        let second;
        try {
            await trustFixtureBoard(ctx, root);
            second = await createWindow(ctx);
            ctx.expect(await wscript(ctx, second.index, openUrlScript("lhdb://in.second"))).toBe("ok");
            const pageIds = await ctx.waitFor(() => boardPagesIn(ctx, second.index, root), (ids) => ids.length === 1, { timeout: 20000 });
            await waitForReceived(ctx, second.index, pageIds[0], 1);
            await wcall(ctx, second.index, "window.minimize");
            await ctx.waitFor(`windows[${second.index}].desktopVisible`, (visible) => visible === false, { timeout: 10000 });
            ctx.expect(await tryOpenUrl(ctx, "lhdb://wake.up")).toBe("ok");
            await waitForReceived(ctx, second.index, pageIds[0], 2);
            await ctx.waitFor(`windows[${second.index}].desktopVisible`, (visible) => visible === true, { timeout: 10000 });
            ctx.expect((await boardPagesIn(ctx, 0, root)).length).toBe(0);
        } finally {
            if (second) await closeWindowBoards(ctx, second.index, root);
            await disposeWindow(ctx, second);
            await cleanup(ctx, [root]);
        }
    }, { requires: ["desktop", "windows"] }),

    test("an ordinary capability call still opens in its caller window", async (ctx) => {
        const root = handlerBoard(ctx);
        let second;
        try {
            await trustFixtureBoard(ctx, root);
            await tryOpenUrl(ctx, "lhdb://anchor");
            const firstPage = await waitForBoardPage(ctx, root);
            await waitForReceived(ctx, 0, firstPage, 1);
            second = await createWindow(ctx);
            const outcome = await wscript(
                ctx,
                second.index,
                `try { await app.capabilities.invoke("test.linkhandler.open", { url: "lhdb://direct.call", source: "test" }, { version: 1 }); return "ok"; } catch (e) { return "error: " + e.message; }`,
            );
            ctx.expect(outcome).toBe("ok");
            const secondPages = await ctx.waitFor(() => boardPagesIn(ctx, second.index, root), (ids) => ids.length === 1, { timeout: 20000 });
            const received = await waitForReceived(ctx, second.index, secondPages[0], 1);
            ctx.expect(received[0].url).toBe("lhdb://direct.call");
            ctx.expect((await receivedIn(ctx, 0, firstPage)).length).toBe(1);
        } finally {
            await closeWindowBoards(ctx, 0, root);
            if (second) await closeWindowBoards(ctx, second.index, root);
            await disposeWindow(ctx, second);
            await cleanup(ctx, [root]);
        }
    }, { requires: ["windows"] }),
];

export default [...callerWindowTests, ...crossWindowTests];
