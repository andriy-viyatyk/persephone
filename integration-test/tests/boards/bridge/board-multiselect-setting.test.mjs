// US-2622: the search box of a board's multiselect setting highlights a match. A list has one from 11 options on.
import { test } from "../../../lib/context.mjs";
import {
    closeSettingsIfNew, fixtureBoard, selectBoardSettings, settingsFilePath, trustFixtureBoard, untrustBoard,
    waitUntilActionable,
} from "../../helpers/boards.mjs";
import { FIELD_LIST } from "../../helpers/ui-parts.mjs";
import fs from "node:fs";

const BOARD = "toolbar-values/board";

export default [
    test("US-2622 Searching a multiselect setting highlights a match", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        const namespace = await ctx.app.boardVars.namespaceFor(root);
        const pagesBefore = await ctx.app.pages.all;
        const screen = ctx.app.window.screen;
        const search = `${FIELD_LIST} input[type="search"]`;
        try {
            await trustFixtureBoard(ctx, root);
            const section = await selectBoardSettings(ctx, namespace);
            const field = `${section} [data-name="board-setting-choices"]`;
            await waitUntilActionable(ctx, field);
            await screen.click(field);
            await waitUntilActionable(ctx, search);
            await screen.type(search, "mm");
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('${FIELD_LIST} [role="option"]'))
                    .filter((row) => row.checkVisibility({ checkVisibilityCSS: true })).map((row) => [row.textContent.trim(), row.hasAttribute("data-active")])`),
                (rows) => rows.length === 1 && rows[0][0] === "Gamma" && rows[0][1] === true,
                { timeout: 5000, message: "No row is highlighted" },
            );
            const file = await settingsFilePath(ctx);
            const stored = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8"))[namespace] : undefined;
            ctx.expect(stored?.choices || "").toBe("");
            // Enter in the search box chooses the highlighted row.
            await screen.pressKey("Enter");
            await ctx.waitFor(() => fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8"))[namespace]?.choices,
                (value) => value === "Gamma", { timeout: 5000, message: "Enter did not choose the row" });
            await screen.pressKey("Escape");
            await screen.click(`${section} button[data-type="button"]`);
        } finally {
            await untrustBoard(ctx, root);
            await closeSettingsIfNew(ctx, pagesBefore);
        }
    }),
];
