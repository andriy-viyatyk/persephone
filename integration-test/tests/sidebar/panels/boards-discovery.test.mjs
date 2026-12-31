import { test } from "../../../lib/context.mjs";
import { closePages } from "../../helpers/sidebar-helpers.mjs";
import { trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { ROW_LABEL, TOOLTIP } from "../../helpers/ui-parts.mjs";

async function listedRoots(ctx, pageId) {
    return await ctx.app.pages[pageId].panels.boards.boardEntries;
}

async function openBoardContextMenu(ctx, label) {
    const snapshot = await ctx.callText("window.screen.snapshot", [{ interactive: true, root: '[data-type="boards-tree"][data-name="explorer-boards"]' }], { dialog: true });
    const row = snapshot.split("\n").find((line) => line.includes("treeitem") && line.includes(label));
    const ref = row?.match(/\bref=(e\d+)\b/)?.[1] ?? row?.match(/\b(e\d+)\s+treeitem\b/)?.[1];
    if (!ref) throw new Error(`Could not find board row: ${label}`);
    await ctx.call("window.screen.click", [{ ref }, { button: "right" }], { dialog: true });
    return await ctx.call("menus[0].items", undefined, { dialog: true });
}

async function chooseBoardMenuItem(ctx, id) {
    await ctx.call("menus[0].click", [id], { dialog: true });
}

export default [
    test("Boards panel discovers direct .boards entries without granting trust and refreshes live", async (ctx) => {
        const workspaceRoot = ctx.fixture("boards/boards-discovery/workspace");
        const untrustedRoot = ctx.fixture("boards/boards-discovery/workspace/.boards/sample");
        const outsideRoot = ctx.fixture("boards/boards-discovery/workspace/trusted-outside");
        const addedRoot = ctx.fixture("boards/boards-discovery/workspace/.boards/added-live");
        const ownedIds = [];
        let trustedOutside = false;
        let sampleTrusted = false;
        try {
            await ctx.app.fs.mkdir(outsideRoot);
            await ctx.app.fs.write(`${outsideRoot}/board-manifest.json`, JSON.stringify({ schemaVersion: 1, name: "Trusted Outside" }));
            await ctx.app.fs.write(`${outsideRoot}/index.html`, "<!doctype html><title>Trusted Outside</title>");
            await trustFixtureBoard(ctx, outsideRoot);
            trustedOutside = true;

            const workspace = await ctx.app.pages.openFile(workspaceRoot);
            ownedIds.push(workspace.id);
            await ctx.waitFor((active) => active.app.pages[workspace.id].panels.explorer, Boolean);
            await ctx.app.window.screen.click('[data-name="explorer-boards"]');

            const initialEntries = await ctx.waitFor(
                (active) => listedRoots(active, workspace.id),
                (entries) => entries?.some((entry) => entry.root === untrustedRoot)
                    && entries?.some((entry) => entry.root === outsideRoot),
            );
            ctx.expect(initialEntries.find((entry) => entry.root === untrustedRoot).trusted).toBe(false);
            ctx.expect(initialEntries.find((entry) => entry.root === outsideRoot).trusted).toBe(true);
            ctx.expect(initialEntries.some((entry) => entry.root.includes("hidden"))).toBe(false);
            ctx.expect(initialEntries.some((entry) => entry.root.endsWith("not-a-board"))).toBe(false);

            const untrustedRow = await ctx.app.window.screen.evaluate(`() => {
                const row = document.querySelector('[data-name="explorer-boards"] [data-name="boards-board-untrusted"]');
                const probe = document.createElement('span');
                probe.style.color = 'var(--pk-text-muted)';
                row?.append(probe);
                const expectedColor = probe.isConnected ? getComputedStyle(probe).color : '';
                probe.remove();
                return row && {
                    text: row.innerText,
                    color: getComputedStyle(row.querySelector('${ROW_LABEL}')).color,
                    expectedColor,
                };
            }`);
            ctx.expect(untrustedRow?.text).toContain("sample");
            // An untrusted board does not choose what the list calls it.
            ctx.expect(untrustedRow?.text).not.toContain("Discovered Sample");
            ctx.expect(untrustedRow?.color).toBe(untrustedRow?.expectedColor);
            await ctx.app.window.screen.hover('[data-name="explorer-boards"] [data-name="boards-board-untrusted"]');
            ctx.expect(await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('${TOOLTIP}')?.textContent?.trim()`), (text) => text === "Not trusted. Open to review permissions.")).toBe("Not trusted. Open to review permissions.");

            const menuItems = await openBoardContextMenu(ctx, "sample");
            const menuIds = menuItems.map((item) => item.id);
            ctx.expect(menuIds).toContain("open-in-new-tab");
            ctx.expect(menuIds).toContain("copy-board-path");
            ctx.expect(menuIds).toContain("open-board-folder");
            ctx.expect(menuIds).toContain("delete-board");
            ctx.expect(menuIds).not.toContain("untrust-board");
            ctx.expect(menuIds).not.toContain("create-board-shortcut");
            await ctx.call("menus[0].close", [], { dialog: true });

            await ctx.app.window.screen.click('[data-name="explorer-boards"] [data-name="boards-board-untrusted"]');
            // The board editor may open the trust dialog at once, so these reads pass the dialog option.
            // The board facade refuses reads until trust is answered; the trust view shows the board path instead.
            await ctx.waitFor((active) => active.call("window.screen.evaluate", [
                '() => document.querySelector("[data-name=board-trust]")?.parentElement?.innerText ?? ""',
            ], { dialog: true }), (text) => text.includes(untrustedRoot));
            const openDialog = await ctx.call("dialogs[0].title", undefined, { dialog: true }).catch(() => null);
            if (openDialog !== "Trust this board?") {
                await ctx.app.window.screen.click('[data-name="board-trust"]');
                await ctx.waitFor((active) => active.call("dialogs[0].title", undefined, { dialog: true }).catch(() => null), (title) => title === "Trust this board?");
            }
            await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
            sampleTrusted = true;
            await ctx.waitFor((active) => listedRoots(active, workspace.id), (entries) => entries.filter((entry) => entry.root === untrustedRoot && entry.trusted).length === 1);
            // Rows: the trusted board outside .boards and the now trusted sample, each once, none light.
            // A permitted board is listed by its manifest name, as on its tab.
            const trustedRows = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate('() => [...document.querySelectorAll("[data-name=explorer-boards] [data-name=boards-board]")].map((row) => row.innerText.trim())'),
                (rows) => rows.includes("Discovered Sample") && rows.includes("Trusted Outside"),
            );
            ctx.expect(trustedRows.filter((text) => text === "Discovered Sample").length).toBe(1);
            ctx.expect(trustedRows.includes("sample")).toBe(false);
            ctx.expect(await ctx.app.window.screen.evaluate('() => document.querySelectorAll("[data-name=explorer-boards] [data-name=boards-board-untrusted]").length')).toBe(0);
            await openBoardContextMenu(ctx, "Discovered Sample");
            await chooseBoardMenuItem(ctx, "untrust-board");
            await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
            // The trusted board is still open in the workspace page, so removal asks to close it first.
            await ctx.waitFor((active) => active.call("dialogs[0].title", undefined, { dialog: true }).catch(() => null), (title) => title === "Board is open");
            await ctx.call("dialogs[0].click", ["Close board & continue"], { dialog: true });
            await ctx.waitFor((active) => listedRoots(active, workspace.id), (entries) => entries.some((entry) => entry.root === untrustedRoot && !entry.trusted));
            ctx.expect(await ctx.app.window.screen.evaluate('() => document.querySelectorAll("[data-name=explorer-boards] [data-name=boards-board-untrusted]").length')).toBe(1);
            sampleTrusted = false;

            await ctx.app.fs.mkdir(addedRoot);
            await ctx.app.fs.write(`${addedRoot}/board-manifest.json`, JSON.stringify({ schemaVersion: 1, name: "Added Live" }));
            await ctx.app.fs.write(`${addedRoot}/index.html`, "<!doctype html><title>Added Live</title>");
            const liveEntries = await ctx.waitFor((active) => listedRoots(active, workspace.id), (entries) => entries.some((entry) => entry.root === addedRoot));
            ctx.expect(liveEntries.some((entry) => entry.root === addedRoot && !entry.trusted)).toBe(true);
        } finally {
            await closePages(ctx, ownedIds);
            if (sampleTrusted) await untrustBoard(ctx, untrustedRoot);
            if (trustedOutside) await untrustBoard(ctx, outsideRoot);
        }
    }),
];
