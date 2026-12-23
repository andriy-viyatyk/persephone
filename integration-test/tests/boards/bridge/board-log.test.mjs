import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "bridge/bridge-board";
const LOG_LIMIT = 256 * 1024;

export default [
    test("logging continues after ui.log is deleted near its limit", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const logPath = path.join(root, "ui.log");
        const logged = (marker) => ctx.waitFor(
            async () => (await readFile(logPath, "utf8").catch(() => "")).includes(marker),
            (found) => found === true,
            { timeout: 5000 },
        );
        let page;
        try {
            await writeFile(logPath, `${"x".repeat(LOG_LIMIT - 201)}\n`);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate("() => console.error('us2504-first')");
            await logged("us2504-first");
            await rm(logPath);
            await page.editor.evaluate("() => console.error('us2504-second ' + 'y'.repeat(500))");
            await page.editor.evaluate("() => console.error('us2504-marker ' + 'z'.repeat(500))");
            await logged("us2504-marker");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            await rm(logPath, { force: true });
        }
    }, { requires: ["launch"] }),
];
