// `frame=` on a board page: it enters the board's own frame and nothing that the board cannot read (US-2663).
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { errorOf, inApp } from "../../helpers/offstage.mjs";

const BOARD = "automation/frames-board";
const failure = async (run) => String((await errorOf(run))?.message ?? "resolved");

export default [
    test("frame: a board enters its own frame and refuses one it cannot read", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const short = { timeout: 5000 };
            await page.editor.click("frame=#own >> #btn", short);
            ctx.expect(await page.editor.innerText("frame=#own >> #state")).toBe("clicked");
            // The sandboxed frame starts on an empty document of the board and then moves to its own process.
            await ctx.waitFor(
                (active) => active.app.pages[page.id].editor.snapshot(),
                (text) => /Iframe "boxed frame".*cross-origin/.test(text),
                { timeout: 10000 },
            );
            const ref = /button "Board frame button" \[ref=(e\d+)\]/.exec(await page.editor.snapshot())?.[1];
            await page.editor.click({ ref }, short);
            ctx.expect(await page.editor.count(`ref=${ref} >> :scope:visible`)).toBe(1);
            for (const selector of ["frame=#boxed >> button", "frame=#own >> frame=#boxed >> button", "frame=#boxed >> #btn"]) {
                const message = await failure(() => page.editor.click(selector, { timeout: 500 }));
                ctx.expect(message).toContain(selector.startsWith("frame=#own") ? "No frame matches" : "cannot read");
            }
            ctx.expect(await failure(() => page.editor.count("frame=#boxed >> button"))).toContain("cannot read");
            // window.screen reads every frame session of the app window, also one that the board cannot read.
            const screenRead = await inApp(ctx, `const screen = app.window.screen;
                const frames = 'frame=iframe[src*="index.html"] >> frame=#own >> ';
                const text = await screen.innerText(frames + "#state");
                const boxed = await screen.count('frame=iframe[src*="index.html"] >> frame=#boxed >> button');
                JSON.stringify({ text, boxed });`);
            ctx.expect(screenRead.text).toBe("clicked");
            ctx.expect(screenRead.boxed).toBe(1);
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),
];
