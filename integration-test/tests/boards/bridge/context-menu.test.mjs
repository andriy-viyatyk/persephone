import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";

const BOARD = "startup/startup-board";

async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    let page;
    try {
        await trustFixtureBoard(ctx, root);
        page = await openBoardPage(ctx, root);
        await run(page.editor);
    } finally {
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
    }
}

/** Right-click in the frame and read the items of the built-in menu. No item is ever activated. */
const menuItems = (editor, selector) => editor.evaluate(`() => {
    document.querySelector(${JSON.stringify(selector)}).dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    return [...document.querySelectorAll("[data-persephone-menu]")]
        .filter((menu) => menu.style.display !== "none")
        .flatMap((menu) => [...menu.querySelectorAll("[data-persephone-menu-item-id]")])
        .map((item) => item.dataset.persephoneMenuItemId);
}`);

export default [
    test("menu: it opens again after the body was redrawn", (ctx) => withBoard(ctx, async (editor) => {
        ctx.expect(await menuItems(editor, "#link")).toEqual(["openLink", "copyLink"]);
        await editor.evaluate(`() => { document.body.innerHTML = '<a id="again" href="https://example.invalid/">again</a>'; }`);
        ctx.expect(await menuItems(editor, "#again")).toEqual(["openLink", "copyLink"]);
    })),

    test("menu: a password field offers no Cut or Copy", (ctx) => withBoard(ctx, async (editor) => {
        await editor.evaluate("() => { const field = document.querySelector('#secret'); field.focus(); field.select(); }");
        ctx.expect(await menuItems(editor, "#secret")).toEqual(["paste"]);
    })),
];
