import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "./boards.mjs";

const BOARD = "capabilities-terminal/drain-board";

/**
 * Opens a terminal from a fixture board, runs the test and closes it. The frame keeps `window.terminal` (the
 * capability), `window.channel` (the open session) and `window.messages` (filled by `subscribe`).
 */
export async function withTerminal(ctx, options, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await page.editor.evaluate(`async () => {
            window.terminal = await window.persephone.getCapability("terminal", { version: 1 });
            window.channel = await window.terminal.open(${JSON.stringify(options)});
            window.messages = [];
        }`);
        await run(page);
    } finally {
        if (page?.editor) {
            try { await page.editor.evaluate("() => window.channel?.close()"); } catch { /* Already closed. */ }
        }
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

export const subscribe = (page) => page.editor.evaluate("() => { window.channel.onMessage((message) => window.messages.push(message)); }");
