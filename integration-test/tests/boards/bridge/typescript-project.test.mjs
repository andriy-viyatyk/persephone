// A file over the per-file limit is skipped and named; the rest of a registered TypeScript project loads (US-2570).
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "bridge/bridge-board";
const TOAST = "TypeScript project IntelliSense";

export default [
    test("typescript project: a large JSON file is skipped and named, the rest loads", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const folder = path.join(root, "us2570", "large");
        await rm(folder, { recursive: true, force: true });
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, "tsconfig.json"), `{"compilerOptions":{"resolveJsonModule":true}}\n`);
        // Named to sort first: it is over the 512 KiB limit of a JSON file.
        await writeFile(path.join(folder, "a-big.json"), JSON.stringify({ text: "x".repeat(600 * 1024) }));
        await writeFile(path.join(folder, "main.ts"), `import { needed } from "./needed";\nexport const value = needed;\n`);
        await writeFile(path.join(folder, "needed.ts"), `export const needed = 1;\n`);
        let board;
        let file;
        try {
            await trustFixtureBoard(ctx, root);
            board = await openBoardPage(ctx, root);
            await board.editor.evaluate(`async () => await window.persephone.registerTypeScriptProject(${JSON.stringify(folder)})`);
            file = (await ctx.app.pages.openFile(path.join(folder, "main.ts"))).id;
            const message = await ctx.waitFor(
                async (active) => (await active.app.ui.alerts.list())
                    .map((alert) => alert.message).find((text) => text.startsWith(TOAST)) ?? null,
                (value) => value !== null,
                { timeout: 15000 },
            );
            ctx.expect(message).toContain("loaded 2 files");
            ctx.expect(message).toContain("a-big.json");
        } finally {
            await closeBoardPage(ctx, file);
            await closeBoardPage(ctx, board?.id);
            await untrustBoard(ctx, root);
            // The project watcher lets go of the folder a moment after the page closes.
            await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        }
    }),
];
