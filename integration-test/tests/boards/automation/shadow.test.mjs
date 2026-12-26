// Selectors reach a board page's shadow root (US-2662).
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "automation/shadow-board";

export default [
    test("shadow: a board page's shadow root is reached", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const short = { timeout: 3000 };
            await page.editor.waitFor({ text: "Panel title", ...short });
            await page.editor.click("role=button[name=\"Panel button\"]", short);
            await page.editor.click("css=x-panel button", short);
            ctx.expect(await page.editor.evaluate("() => window.log")).toEqual(["panel", "panel"]);
            await page.editor.type("label=Panel name", "typed", short);
            ctx.expect(await page.editor.evaluate("() => document.querySelector('x-panel').shadowRoot.querySelector('input').value")).toBe("typed");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),
];
