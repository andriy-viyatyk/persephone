import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { answerInputDialog, dismissAlerts } from "../../helpers/sidebar-helpers.mjs";

const BOARD = "trees/tree-board";
const VIEW = '[data-type="category-view"]';

function rowLine(snapshot, name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const pattern = new RegExp(`(?:treeitem "${escaped}"|generic "(?:[^"\\s]+ )?${escaped}"|"[^"]*[\\\\/]${escaped}")`, "u");
    return snapshot.split("\n").find((entry) => pattern.test(entry) && /\bref=e\d+\b/u.test(entry));
}

const viewSnapshot = (ctx) => ctx.callText("window.screen.snapshot", [{ interactive: true, root: VIEW }], { dialog: true });

async function waitForRows(ctx, names, options) {
    return ctx.waitFor(viewSnapshot, (snapshot) => names.every((name) => rowLine(snapshot, name)), options);
}

async function rowRef(ctx, name) {
    const snapshot = await waitForRows(ctx, [name]);
    return rowLine(snapshot, name).match(/\bref=(e\d+)\b/u)[1];
}

async function openRowMenu(ctx, name) {
    await ctx.call("window.screen.click", [{ ref: await rowRef(ctx, name) }, { button: "right" }], { dialog: true });
    await ctx.waitFor((active) => active.call("menus[0].items", undefined, { dialog: true }), Array.isArray);
}

async function newFolder(ctx, rowName, folderName) {
    await openRowMenu(ctx, rowName);
    await ctx.call("menus[0].click", ["new-folder"], { dialog: true });
    await answerInputDialog(ctx, folderName, "Create");
}

async function treePageId(ctx) {
    for (const page of await ctx.app.pages.all) {
        try { if (await ctx.app.pages[page.id].panels.explorer.providerType === "test/tree") return page.id; }
        catch { /* A page without an Explorer. */ }
    }
    return null;
}

/** Open the fixture tree on the folder page of /docs/nested, then clean up. */
async function withNestedFolderPage(ctx, body) {
    const root = fixtureBoard(ctx, BOARD);
    let board;
    let id;
    try {
        // Error messages of earlier tests cover the first rows.
        await dismissAlerts(ctx);
        await trustFixtureBoard(ctx, root);
        board = await openBoardPage(ctx, root);
        await board.editor.evaluate('async () => await window.persephone.openTree({ type: "test/tree", config: { conn: "a" }, rootPath: "/" })');
        id = await ctx.waitFor(treePageId, Boolean);
        const explorer = ctx.app.pages[id].panels.explorer;
        await ctx.waitFor(async () => (await explorer.listItems()).length, (count) => count > 0);
        await explorer.openItem({ title: "docs", href: "testtree://a/docs", category: "/", isDirectory: true, tags: [] });
        await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "category-view");
        await ctx.app.window.screen.click({ ref: await rowRef(ctx, "nested") }, { clickCount: 2 });
        await ctx.waitFor((active) => active.app.pages[id].editor.categoryPath, (current) => current === "/docs/nested");
        await waitForRows(ctx, ["guide.txt"]);
        const service = (request) => board.editor.evaluate(
            `async () => await window.persephone.service.request(${JSON.stringify(request)})`,
        );
        await body({ id, board, service, editor: ctx.app.pages[id].editor });
    } finally {
        await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        await ctx.call("menus[0].close", [], { dialog: true }).catch(() => {});
        if (id) await ctx.app.pages.closePage(id).catch(() => undefined);
        await closeBoardPage(ctx, board?.id);
        await untrustBoard(ctx, root);
    }
}

export default [
    test("a board folder page has a parent row that opens and takes drops", async (ctx) => {
        await withNestedFolderPage(ctx, async ({ id, editor }) => {
            const items = await editor.items;
            ctx.expect(items[0].title).toBe("..");
            ctx.expect(items[0].href).toBe("/docs");
            ctx.expect(await ctx.app.window.screen.evaluate(
                `() => document.querySelectorAll('${VIEW} [data-name=link-row-delete]').length`,
            )).toBe(1);

            await openRowMenu(ctx, "..");
            const menuIds = (await ctx.call("menus[0].items", undefined, { dialog: true })).map((item) => item.id);
            ctx.expect(menuIds.filter((menuId) => menuId === "rename" || menuId === "delete")).toEqual([]);
            await ctx.call("menus[0].close", [], { dialog: true });

            // A board tree row: an in-window drag, so the events can be sent directly.
            await ctx.call("window.screen.evaluate", [`() => {
                const leaf = (scope, text) => [...document.querySelectorAll(scope + " *")]
                    .find((element) => element.childElementCount === 0 && element.textContent.trim() === text);
                const source = leaf('[data-type="tree-provider-view"]', "Readme.md");
                const target = leaf('${VIEW}', "..");
                const data = new DataTransfer();
                const fire = (element, type) => element.dispatchEvent(
                    new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
                fire(source, "dragstart");
                fire(target, "dragenter");
                fire(target, "dragover");
                fire(target, "drop");
                fire(source, "dragend");
            }`], { dialog: true });
            // The move ends with the "Transfer results" summary; a question may precede it.
            for (let step = 0; step < 2; step++) {
                await ctx.waitFor((active) => active.call("dialogs.count", undefined, { dialog: true }), Boolean,
                    { timeout: 10000, message: "the drop on the parent row moves the file" });
                const title = await ctx.callText("dialogs[0].title", undefined, { dialog: true });
                const buttons = await ctx.call("dialogs[0].buttons", undefined, { dialog: true });
                await ctx.call("dialogs[0].click", [buttons.find((label) => label !== "Cancel")], { dialog: true });
                if (title === "Transfer results") break;
            }
            await editor.openItem(items[0]);
            await ctx.waitFor((active) => active.app.pages[id].editor.categoryPath, (current) => current === "/docs");
            const parentItems = await ctx.waitFor(
                (active) => active.app.pages[id].editor.items,
                (current) => current.some((item) => item.title === "Readme.md"),
                { message: "/docs lists the moved file" },
            );
            ctx.expect(parentItems[0].title).toBe("..");
            ctx.expect(parentItems[0].href).toBe("/");
        });
    }, { requires: ["launch"] }),

    test("refresh() reloads the visible board folder page", async (ctx) => {
        await withNestedFolderPage(ctx, async ({ service, editor }) => {
            await service({ op: "add-file", path: "/docs/nested/added.txt" });
            await editor.refresh();
            await waitForRows(ctx, ["added.txt"], { timeout: 10000, message: "the page shows added.txt" });
        });
    }, { requires: ["launch"] }),

    test("a slow earlier listing does not replace a later one", async (ctx) => {
        await withNestedFolderPage(ctx, async ({ service }) => {
            try {
                await service({ op: "hold-next-list", path: "/docs/nested" });
                await newFolder(ctx, "guide.txt", "one");
                await ctx.waitFor(() => service({ op: "held-lists" }), (held) => held.count === 1,
                    { message: "the reload after the first New Folder is held" });
                await newFolder(ctx, "guide.txt", "two");
                await waitForRows(ctx, ["one", "two"], { message: "the second reload shows both folders" });
                await service({ op: "release-lists" });
                // Nothing may change after the late answer: read for a short while.
                const until = Date.now() + 500;
                do {
                    const snapshot = await viewSnapshot(ctx);
                    ctx.expect(["one", "two"].filter((name) => rowLine(snapshot, name))).toEqual(["one", "two"]);
                } while (Date.now() < until);
            } finally {
                await service({ op: "release-lists" });
            }
        });
    }, { requires: ["launch"] }),
];
