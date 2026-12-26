import { createServer } from "node:http";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "startup/startup-board";
const GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
const svgUrl = (inner = "") => `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/>${inner}</svg>`).toString("base64")}`;

async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    const before = new Set((await ctx.app.pages.all).map((page) => page.id));
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await run(page);
    } finally {
        for (const opened of await ctx.app.pages.all) {
            if (!before.has(opened.id) && opened.id !== page?.id) await closeBoardPage(ctx, opened.id);
        }
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

const openInViewer = (editor, url, extra = {}) => editor.evaluate(
    `() => window.persephone.openRawLink(${JSON.stringify(url)}, ${JSON.stringify({ editor: "image-view", ...extra })})
        .then(() => "ok", (error) => String(error?.message ?? error))`);

const jpegUrl = (editor) => editor.evaluate(`() => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    canvas.getContext("2d").fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/jpeg");
}`);

const waitForImage = (ctx) => ctx.waitFor(
    () => ctx.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-type="image-view"] img')]
        .some((image) => image.getClientRects().length > 0 && image.naturalWidth > 0)`),
    Boolean, { timeout: 10000 });

async function expectImagePage(ctx, board, url) {
    await ctx.app.pages.showPage(board.id);
    const before = (await ctx.app.pages.all).length;
    ctx.expect(await openInViewer(board.editor, url)).toBe("ok");
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.length === before + 1, { timeout: 10000 });
    ctx.expect((await ctx.app.pages.all).at(-1).editor).toBe("image-view");
    await waitForImage(ctx);
}

export default [
    test("data image: JPEG, GIF and SVG open in the Image Viewer", (ctx) => withBoard(ctx, async (board) => {
        const jpeg = await jpegUrl(board.editor);
        await expectImagePage(ctx, board, jpeg);
        await expectImagePage(ctx, board, GIF);
        await expectImagePage(ctx, board, svgUrl());
    })),

    test("data image: an SVG loads nothing from elsewhere", (ctx) => withBoard(ctx, async (board) => {
        let requests = 0;
        const server = createServer((request, response) => { requests++; response.end(); });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            const address = `http://127.0.0.1:${server.address().port}/probe`;
            await expectImagePage(ctx, board, svgUrl(
                `<script>fetch("${address}")</script><image href="${address}" width="4" height="4"/>`));
            ctx.expect(requests).toBe(0);
        } finally {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
    })),

    test("data image: an SVG opens in place", (ctx) => withBoard(ctx, async (board) => {
        let outcome = "disposed";
        try {
            outcome = await board.editor.evaluate(`() => Promise.race([
                window.persephone.openRawLink(${JSON.stringify(svgUrl())}, { editor: "image-view", inPlace: true })
                    .then(() => "ok", (error) => String(error?.message ?? error)),
                new Promise((resolve) => setTimeout(() => resolve("pending"), 3000)),
            ])`);
        } catch { /* The navigation removed the frame before it answered. */ }
        // The navigation can also reach the shim first: it then fails the call with its "page closed" error. A refusal still fails here.
        ctx.expect(["ok", "pending", "disposed", "The board page closed or navigated away."]).toContain(outcome);
        await ctx.waitFor((active) => active.app.pages.all,
            (pages) => pages.some((page) => page.id === board.id && page.editor === "image-view"), { timeout: 10000 });
        await waitForImage(ctx);
    })),

    test("data image: without the Image Viewer only PNG", (ctx) => withBoard(ctx, async (board) => {
        const jpeg = await jpegUrl(board.editor);
        const before = (await ctx.app.pages.all).length;
        const outcome = await board.editor.evaluate(`() => window.persephone.openRawLink(${JSON.stringify(jpeg)})
            .then(() => "ok", (error) => String(error?.message ?? error))`);
        ctx.expect(outcome).toMatch(/does not own/);
        ctx.expect((await ctx.app.pages.all).length).toBe(before);
    })),
];
