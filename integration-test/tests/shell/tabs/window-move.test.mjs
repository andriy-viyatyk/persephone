import { test } from "../../../lib/context.mjs";
import { closeOwnedPages, openTextPage } from "../../helpers/shell-helpers.mjs";
import { dragData, dropOnTab, endDragOverSource, startDrag } from "../../helpers/tab-drag.mjs";

const folder = "us-2492-window-move";
export default test("a tab dropped on a window that overlaps its own moves once; forged drag data moves nothing", async (ctx) => {
    const owned = new Set();
    let second;
    const inSecond = (path, args = []) => ctx.call(`windows[${second.index}].${path}`, args);
    try {
        const keeper = await openTextPage(ctx, folder, "keeper.txt", "stays\n");
        owned.add(keeper.id);
        const moved = await openTextPage(ctx, folder, "moved.txt", "moves\n");
        owned.add(moved.id);
        second = await ctx.call("windows.createTestWindow", []);
        const target = (await inSecond("pages.all"))[0].id;
        const sourceIndex = await ctx.app.window.windowIndex;

        const forged = JSON.stringify({ sourceWindowIndex: sourceIndex, dragId: "forged" });
        await inSecond("script.execute", [dropOnTab(target, forged)]);
        const until = Date.now() + 500;
        do {
            ctx.expect((await inSecond("pages.all")).some((page) => page.id === moved.id)).toBe(false);
        } while (Date.now() < until);

        const data = await ctx.script(startDrag(moved.id));
        await inSecond("script.execute", [dropOnTab(target, dragData(data))]);
        await ctx.script(endDragOverSource);

        const arrived = await ctx.waitFor(() => inSecond("pages.all"), (pages) => pages.some((page) => page.id === moved.id));
        ctx.expect(arrived.map((page) => page.id)).toEqual([moved.id, target]);
        ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved.id)).toBe(false);
        owned.delete(moved.id);
    } finally {
        if (second) await ctx.call("windows.disposeTestWindow", [second.index, second.windowId]).catch(() => {});
        await closeOwnedPages(ctx, owned);
    }
}, { requires: ["windows"] });
