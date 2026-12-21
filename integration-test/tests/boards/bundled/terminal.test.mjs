import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, waitForBoardDialog } from "../../helpers/boards.mjs";

const fixtureRoot = "boards/bundled/us2432-terminal-copy";

async function openFolderMenu(ctx, folderId, label) {
    await ctx.app.window.menuBar.open(folderId);
    const rowId = await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
        const rows = Array.from(document.querySelector('[data-name="menubar-folders"]')?.querySelectorAll('[data-type="list-item"]') ?? []);
        return rows.find((item) => item.textContent.trim().endsWith(${JSON.stringify(label)}))?.id ?? null;
    }`), (value) => typeof value === "string" && value.length > 0);
    const selector = `[data-name="menubar-folders"] [id=${JSON.stringify(rowId)}]`;
    await ctx.app.window.screen.click(selector);
    await ctx.waitFor((active) => active.app.window.menuBar.selected.id, (id) => id === folderId);
    await ctx.call("window.screen.click", [selector, { button: "right" }], { dialog: true });
}

async function closePage(ctx, pageId) {
    if (!pageId) return;
    await closeBoardPage(ctx, pageId);
}

export default [
    test("hides a retired catalog offer at its configured app version", async (ctx) => {
        await ctx.app.boards.checkPublishedUpdates(true);
        const entries = await ctx.app.boards.searchPublished();
        ctx.expect(entries.some((entry) => entry.id === "us2432-retired")).toBe(false);
    }, { requires: ["launch"] }),

    test("Open Terminal here uses bundled mode without external terminal support", async (ctx) => {
        const folder = ctx.fixture("boards/bundled/terminal-menu-work");
        const label = "US-2432 bundled terminal menu";
        const originalTarget = await ctx.app.settings.get("terminal.open-in");
        const wasOpen = await ctx.app.window.menuBar.isOpen;
        const selectedId = await ctx.app.window.menuBar.selected.id;
        let folderId;
        let pageId;
        try {
            await ctx.app.fs.removeDir(folder, true);
            await ctx.app.fs.mkdir(folder);
            await ctx.app.settings.set("terminal.open-in", "persephone");
            const pagesBefore = new Set((await ctx.app.pages.all).map((entry) => entry.id));
            folderId = await ctx.app.menuFolders.add({ name: label, path: folder });
            await openFolderMenu(ctx, folderId, label);
            await ctx.call("menus[0].click", ["open-terminal-here"], { dialog: true });
            pageId = await ctx.waitFor((active) => active.app.pages.activePage.id,
                (id) => typeof id === "string" && !pagesBefore.has(id));
            const boardRoot = await ctx.waitFor((active) => active.app.pages[pageId].editor.boardRoot,
                (root) => typeof root === "string" && root.length > 0);
            ctx.expect(boardRoot.replace(/\\/g, "/")).toContain("assets/boards/terminal");
        } finally {
            await ctx.call("menus[0].close", [], { dialog: true }).catch(() => undefined);
            await closePage(ctx, pageId);
            if (folderId) await ctx.app.menuFolders.remove(folderId).catch(() => undefined);
            await ctx.app.settings.set("terminal.open-in", originalTarget);
            await ctx.app.fs.removeDir(folder, true);
            if (wasOpen) await ctx.app.window.menuBar.open(selectedId).catch(() => undefined);
            else await ctx.app.window.menuBar.close().catch(() => undefined);
        }
    }, { requires: ["launch"] }),

    test("bundled Terminal replaces a trusted same-identity copy and disabling it restores eligibility", async (ctx) => {
        const root = path.join(ctx.fixture(fixtureRoot), "terminal-copy");
        const manifest = JSON.parse(await ctx.app.fs.read(ctx.fixture(`${fixtureRoot}/board-manifest.json`)));
        const previousDisabled = await ctx.app.settings.get("disabled-bundled-boards");
        let trusted = false;
        const pageIds = [];
        try {
            await ctx.app.fs.removeDir(root, true);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "board-manifest.json"), JSON.stringify(manifest, null, 2));
            await ctx.app.fs.write(path.join(root, "index.html"), "<!doctype html><title>Terminal copy</title>");
            const pending = ctx.app.boards.registerBoard(root);
            pending.then(undefined, () => {});
            await waitForBoardDialog(ctx, "Trust this board?");
            await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
            trusted = await pending;
            ctx.expect(trusted).toBe(true);
            ctx.expect((await ctx.app.boards.list()).some((board) => board.root === root)).toBe(false);
            const pagesBefore = new Set((await ctx.app.pages.all).map((entry) => entry.id));
            await ctx.app.boards.openBoard(root);
            const routedPageId = await ctx.waitFor((active) => active.app.pages.activePage.id,
                (id) => typeof id === "string" && !pagesBefore.has(id));
            pageIds.push(routedPageId);
            const routedRoot = await ctx.waitFor((active) => active.app.pages[routedPageId].editor.boardRoot,
                (value) => typeof value === "string" && value.length > 0);
            ctx.expect(routedRoot.replace(/\\/g, "/")).toContain("assets/boards/terminal");
            await ctx.app.settings.set("disabled-bundled-boards", [...previousDisabled, "terminal"]);
            await ctx.waitFor((active) => active.app.boards.list(), (boards) => boards.some((board) => board.root === root && board.trusted));
        } finally {
            for (const pageId of pageIds) await closePage(ctx, pageId);
            await ctx.app.settings.set("disabled-bundled-boards", previousDisabled);
            if (trusted) await ctx.app.boards.unregisterBoard(root).catch(() => undefined);
            await ctx.app.fs.removeDir(root, true);
        }
    }, { requires: ["launch"] }),

    test("bundled Terminal opens a shell in the requested folder and runs a command", async (ctx) => {
        // US-2433: a test instance starts from the build folder, so node-pty must be found from the repository root.
        const folder = ctx.fixture("boards/bundled/terminal-session-work");
        let pageId;
        try {
            await ctx.app.fs.removeDir(folder, true);
            await ctx.app.fs.mkdir(folder);
            const opened = await ctx.call('capabilities["terminal.session"].open', [{ cwd: folder }], { timeout: 60000 });
            pageId = opened?.pageId;
            ctx.expect(opened?.result?.error).toBe(undefined);
            ctx.expect(typeof opened?.result?.tabId).toBe("string");
            // The open confirms the shell started; its integration script may report the first idle prompt a little
            // later, and run refuses (sending nothing) until it has.
            const run = await ctx.waitFor(async (active) => {
                try { return await active.call(`pages[${JSON.stringify(pageId)}].editor.app.tabs[0].run`, ["echo us2433-marker; pwd"], { timeout: 60000 }); }
                catch (error) { if (String(error).includes("has not reported an idle prompt")) return null; throw error; }
            }, Boolean, { timeout: 30000 });
            ctx.expect(run.timedOut).toBe(false);
            ctx.expect(run.output).toContain("us2433-marker");
            ctx.expect(run.output).toContain("terminal-session-work");
        } finally {
            await closePage(ctx, pageId);
            await ctx.app.fs.removeDir(folder, true).catch(() => undefined);
        }
    }, { requires: ["launch"] }),
];
