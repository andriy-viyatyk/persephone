// US-2597: a link or capability request goes to a tab that shows the board now.
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { bestEffort, cleanupBoards, isBoardPage, receivedBy, waitForBoardPage } from "../helpers.mjs";

const handlerBoard = (ctx) => fixtureBoard(ctx, "link-handler");
const holdBoard = (ctx) => fixtureBoard(ctx, "link-handler-hold");

const tryOpenUrl = (ctx, url) => ctx.script(
    `try { await app.pages.openUrl(${JSON.stringify(url)}); return "ok"; } catch (e) { return "error: " + e.message; }`,
);

/** Start a request of the hold board. Not awaited by the caller: it resolves with "ok" or the error code. */
function invoke(ctx, url) {
    const outcome = ctx.script(
        `try { await app.capabilities.invoke("test.linkhold.open", { url: ${JSON.stringify(url)} }, { version: 1, deadlineMs: 15000 }); `
        + `return "ok"; } catch (e) { return String(e.code ?? e.message); }`,
    );
    outcome.catch(() => { /* Awaited later; a failed step before that must not leave it unhandled. */ });
    return outcome;
}

/** Ids of every open board page of `root`. */
async function boardPageIds(ctx, root) {
    const ids = [];
    for (const page of await ctx.app.pages.all) {
        if (isBoardPage(page) && samePath(await ctx.app.pages[page.id].editor.boardRoot, root)) ids.push(page.id);
    }
    return ids;
}

const waitForReceived = (ctx, pageId, expected) => ctx.waitFor(
    () => receivedBy(ctx, pageId),
    (items) => JSON.stringify(items) === JSON.stringify(expected),
    { timeout: 20000 },
);

const waitForContent = (ctx, pageId, content) => ctx.waitFor(
    () => ctx.app.pages[pageId].content,
    (value) => value === content,
    { retryErrors: true },
);

const urlsOf = async (ctx, pageId) => (await receivedBy(ctx, pageId)).map((item) => item.url);

/** The same wait for the link-handler board, which records `{ url, source }`. */
const waitForReceivedUrls = (ctx, pageId, expected) => ctx.waitFor(
    () => urlsOf(ctx, pageId),
    (urls) => JSON.stringify(urls) === JSON.stringify(expected),
    { timeout: 20000 },
);

const waitForBoardList = (ctx, pageId, count) =>
    ctx.waitFor(() => receivedBy(ctx, pageId), (items) => items.length === count, { timeout: 20000 });

async function textFile(ctx, name) {
    const file = ctx.fixture(`boards/link-handler-pages/${name}`);
    await ctx.call("fs.write", [file, "not a board"]);
    return file;
}

/** Close the tabs a test left without its board, then the board pages and the trust. */
async function cleanup(ctx, roots, pageIds = []) {
    for (const id of pageIds) if (id) await bestEffort(() => closeBoardPage(ctx, id));
    await cleanupBoards(ctx, roots);
}

export default [
    test("a link after the board's tab shows another file opens the board again", async (ctx) => {
        const root = handlerBoard(ctx);
        let oldPage;
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://one")).toBe("ok");
            oldPage = await waitForBoardPage(ctx, root);
            await waitForBoardList(ctx, oldPage, 1);
            const file = await textFile(ctx, "moved-on.txt");
            ctx.expect(await ctx.app.pages.navigatePageTo(oldPage, file)).toBe(true);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://two")).toBe("ok");
            const newPage = await waitForBoardPage(ctx, root);
            ctx.expect(newPage === oldPage).toBe(false);
            await waitForReceivedUrls(ctx, newPage, ["lhdb://two"]);
            await waitForContent(ctx, oldPage, "not a board");
        } finally {
            await cleanup(ctx, [root], [oldPage]);
        }
    }),

    test("a tab that shows another board never gets the link", async (ctx) => {
        const root = handlerBoard(ctx);
        const other = fixtureBoard(ctx, "extensions/ext-board");
        let oldPage;
        try {
            await trustFixtureBoard(ctx, root);
            await trustFixtureBoard(ctx, other);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://one")).toBe("ok");
            oldPage = await waitForBoardPage(ctx, root);
            await waitForBoardList(ctx, oldPage, 1);
            const file = ctx.fixture("boards/link-handler-pages/other-board.us2094");
            await ctx.call("fs.write", [file, "other board"]);
            ctx.expect(await ctx.app.pages.navigatePageTo(oldPage, file)).toBe(true);
            await ctx.waitFor(async () => samePath(await ctx.app.pages[oldPage].editor.boardRoot, other), (same) => same,
                { retryErrors: true });
            await ctx.waitFor(`pages[${JSON.stringify(oldPage)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
            const otherEditor = ctx.handle(ctx.app.pages[oldPage].editor);
            await otherEditor.waitFor({ selector: "[data-testid='file-content']" });
            const opened = await tryOpenUrl(ctx, "lhdb://two");
            const leaked = await otherEditor.evaluate("() => window.persephone.intent.get()?.payload?.url ?? null");
            ctx.expect(leaked).toBe(null);
            ctx.expect(opened).toBe("ok");
            const newPage = await waitForBoardPage(ctx, root);
            await waitForReceivedUrls(ctx, newPage, ["lhdb://two"]);
        } finally {
            await cleanup(ctx, [root, other], [oldPage]);
        }
    }),

    test("a link after the tab was left empty opens the board again", async (ctx) => {
        const root = handlerBoard(ctx);
        let oldPage;
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://one")).toBe("ok");
            oldPage = await waitForBoardPage(ctx, root);
            await waitForBoardList(ctx, oldPage, 1);
            await ctx.app.boards.unregisterBoard(root);
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === oldPage)).toBe(true);
            await trustFixtureBoard(ctx, root);
            ctx.expect(await tryOpenUrl(ctx, "lhdb://two")).toBe("ok");
            const newPage = await waitForBoardPage(ctx, root);
            await waitForReceivedUrls(ctx, newPage, ["lhdb://two"]);
        } finally {
            await cleanup(ctx, [root], [oldPage]);
        }
    }),

    test("a waiting request follows the board and the running one ends", async (ctx) => {
        const root = holdBoard(ctx);
        let oldPage;
        try {
            await trustFixtureBoard(ctx, root);
            ({ id: oldPage } = await openBoardPage(ctx, root));
            const running = invoke(ctx, "lhhold://wait.a");
            await waitForReceived(ctx, oldPage, ["lhhold://wait.a"]);
            const waiting = invoke(ctx, "lhhold://b");
            const file = await textFile(ctx, "waiting.txt");
            ctx.expect(await ctx.app.pages.navigatePageTo(oldPage, file)).toBe(true);
            ctx.expect(await running).toBe("handler-closed");
            ctx.expect(await waiting).toBe("ok");
            const newPage = await waitForBoardPage(ctx, root);
            await waitForReceived(ctx, newPage, ["lhhold://b"]);
        } finally {
            await cleanup(ctx, [root], [oldPage]);
        }
    }),

    test("discardPage keeps a page that another request waits for", async (ctx) => {
        const root = holdBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            const first = invoke(ctx, "lhhold://wait.a");
            const pageId = await waitForBoardPage(ctx, root);
            await waitForReceived(ctx, pageId, ["lhhold://wait.a"]);
            const second = invoke(ctx, "lhhold://wait.b");
            ctx.expect(await boardPageIds(ctx, root)).toEqual([pageId]);
            ctx.expect(await ctx.app.pages[pageId].editor.app.release("lhhold://wait.a", true)).toBe(true);
            ctx.expect(await first).toBe("ok");
            ctx.expect(await boardPageIds(ctx, root)).toEqual([pageId]);
            await waitForReceived(ctx, pageId, ["lhhold://wait.a", "lhhold://wait.b"]);
            ctx.expect(await ctx.app.pages[pageId].editor.app.release("lhhold://wait.b", false)).toBe(true);
            ctx.expect(await second).toBe("ok");
            ctx.expect(await boardPageIds(ctx, root)).toEqual([pageId]);
        } finally {
            await cleanup(ctx, [root]);
        }
    }),

    // Guard: passes with and without US-2597.
    test("a board reload ends the running request and keeps the waiting one", async (ctx) => {
        const root = holdBoard(ctx);
        try {
            await trustFixtureBoard(ctx, root);
            const { id: pageId } = await openBoardPage(ctx, root);
            const running = invoke(ctx, "lhhold://wait.a");
            await waitForReceived(ctx, pageId, ["lhhold://wait.a"]);
            const waiting = invoke(ctx, "lhhold://b");
            ctx.expect((await ctx.app.pages[pageId].editor.reload()).frameReady).toBe(true);
            ctx.expect(await running).toBe("handler-closed");
            ctx.expect(await waiting).toBe("ok");
            await waitForReceived(ctx, pageId, ["lhhold://b"]);
            ctx.expect(await boardPageIds(ctx, root)).toEqual([pageId]);
        } finally {
            await cleanup(ctx, [root]);
        }
    }),
];
