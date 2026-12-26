// A board snapshot and the board's own frames (US-2661).
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "automation/input-board";

/** A frame of the board's own origin and a sandboxed one; the parent adds the handler (the CSP bars inline ones). */
const ADD_FRAMES = `() => {
    const inner = document.createElement("iframe");
    inner.title = "Inner";
    inner.onload = () => {
        const button = inner.contentDocument.querySelector("button");
        button?.addEventListener("click", () => { button.textContent = "inner clicked"; });
    };
    inner.srcdoc = '<button>Inner button</button>'
        + '<input type="password" aria-label="Inner password" value="pw-secret-board">'
        + '<input autocomplete="current-password" aria-label="Inner shown" value="shown-secret-board">';
    const boxed = document.createElement("iframe");
    boxed.title = "Boxed";
    boxed.sandbox = "allow-scripts";
    boxed.srcdoc = "<button>Sandbox button</button>";
    document.body.append(inner, boxed);
}`;

export default [
    test("a board snapshot reads its same-origin frame and names a sandboxed one", async (ctx) => {
        const root = fixtureBoard(ctx, BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.waitFor({ selector: "#save" });
            await page.editor.evaluate(ADD_FRAMES);
            // The sandboxed frame starts on an empty document of the board and then moves to its own process.
            const snapshot = await ctx.waitFor(
                (active) => active.app.pages[page.id].editor.snapshot(),
                (text) => /Iframe "Boxed".*cross-origin/.test(text) && text.includes("Inner button"),
                { timeout: 10000 },
            );
            const match = /^- Iframe "Inner" \[ref=e\d+\]\n {2}- button "Inner button" \[ref=(e\d+)\]/m.exec(snapshot);
            ctx.expect(match !== null).toBe(true);
            ctx.expect(snapshot).not.toContain("pw-secret-board");
            ctx.expect(snapshot).not.toContain("shown-secret-board");
            const boxed = snapshot.split("\n").find((line) => line.startsWith('- Iframe "Boxed"'));
            ctx.expect(boxed).toMatch(/^- Iframe "Boxed" \[ref=e\d+\] \[content not shown: cross-origin frame\]$/);
            ctx.expect(snapshot).not.toContain("Sandbox button");

            await page.editor.click({ ref: match[1] });
            const text = await page.editor.evaluate("() => document.querySelector('iframe').contentDocument.querySelector('button').textContent");
            ctx.expect(text).toBe("inner clicked");
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }),
];
