// Shared steps of the board tree tests.

export async function treePageIds(ctx, type = "test/tree") {
    const result = [];
    for (const page of await ctx.app.pages.all) {
        try { if (await ctx.app.pages[page.id].panels.explorer.providerType === type) result.push(page.id); }
        catch { /* A page without a mounted Explorer is not a tree page. */ }
    }
    return result;
}

export async function openTreePage(ctx, board, options = {}) {
    const descriptor = { type: "test/tree", config: { conn: "a" }, rootPath: "/", ...options };
    const previous = new Set(await treePageIds(ctx));
    await board.editor.evaluate(`async () => await window.persephone.openTree(${JSON.stringify(descriptor)})`);
    return await ctx.waitFor(async (active) => {
        const current = await treePageIds(active);
        const added = current.find((id) => !previous.has(id));
        if (added) return added;
        const activeId = await active.app.pages.activePage.id;
        return current.includes(activeId) ? activeId : null;
    }, Boolean);
}

// Board-tree paths resolve only after their parent is listed, so wait for the root listing.
export async function openTree(ctx, ...args) {
    const id = await openTreePage(ctx, ...args);
    await ctx.waitFor(async (active) => (await active.app.pages[id].panels.explorer.listItems()).length, (count) => count > 0);
    return id;
}
