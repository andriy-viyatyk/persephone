import { rm } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";

const FOLDER_NAME = "US-2117 terminal fixture folder";
const MARKER_NAME = "us-2117-terminal-working-directory.txt";
const SHELLS_BOARD = "terminal-host/shells-board";

function terminalTest(name, run) {
    return test(name, run, { requires: ["launch", "windows"] });
}

async function removeNamedFolder(ctx, folderPath) {
    for (const folder of await ctx.app.menuFolders.folders) {
        if (folder.name === FOLDER_NAME && folder.path === folderPath) {
            await ctx.app.menuFolders.remove(folder.id);
        }
    }
}

async function openFolderContextMenu(ctx, folderId, label) {
    await ctx.app.window.menuBar.open(folderId);
    const rowId = await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => {
            const list = document.querySelector('[data-name="menubar-folders"]');
            const rows = Array.from(list?.querySelectorAll('[data-type="list-item"]') ?? []);
            return rows.find((item) => item.textContent.trim().endsWith(${JSON.stringify(label)}))?.id ?? null;
        }`),
        // The list may still show the previous test's folder, which has the same name.
        (value) => typeof value === "string" && value.endsWith(folderId),
    );
    const selector = `[data-name="menubar-folders"] [id=${JSON.stringify(rowId)}]`;
    await ctx.app.window.screen.click(selector);
    await ctx.waitFor((active) => active.app.window.menuBar.selected.id, (id) => id === folderId);
    await ctx.call("window.screen.click", [selector, { button: "right" }], { dialog: true });
}

async function closeTerminalMenu(ctx) {
    await ctx.call("menus[0].close", [], { dialog: true }).catch(() => undefined);
}

async function restoreMenuBar(ctx, wasOpen, selectedId) {
    if (!wasOpen) {
        await ctx.app.window.menuBar.close();
        return;
    }
    try { await ctx.app.window.menuBar.open(selectedId); }
    catch { await ctx.app.window.menuBar.open(); }
}

async function cleanupTerminalTest(ctx, { originalCommand, originalTarget, wasOpen, selectedId, workDir }) {
    await closeTerminalMenu(ctx);
    try {
        await ctx.app.settings.set("terminal.command", originalCommand);
        await ctx.app.settings.set("terminal.open-in", originalTarget);
    }
    finally {
        try { await removeNamedFolder(ctx, workDir); }
        finally {
            try { await restoreMenuBar(ctx, wasOpen, selectedId); }
            finally { await ctx.app.fs.removeDir(workDir, true); }
        }
    }
}

export default [
    terminalTest("Open terminal here uses the selected folder and exits", async (ctx) => {
        const workDir = ctx.fixture("us-2117/terminal/work");
        const commandPath = ctx.fixture("us-2117/terminal/work/open-here.cmd");
        const fixtureCommand = ctx.fixture("capabilities/terminal/open-here.cmd");
        const originalCommand = await ctx.app.settings.get("terminal.command");
        const originalTarget = await ctx.app.settings.get("terminal.open-in");
        const wasOpen = await ctx.app.window.menuBar.isOpen;
        const selectedId = await ctx.app.window.menuBar.selected.id;
        let folderId;
        try {
            await ctx.app.fs.removeDir(workDir, true);
            await ctx.app.fs.mkdir(workDir);
            const commandText = await ctx.app.fs.read(fixtureCommand);
            await ctx.app.fs.write(commandPath, commandText);
            folderId = await ctx.app.menuFolders.add({ name: FOLDER_NAME, path: workDir });
            await ctx.app.settings.set("terminal.command", commandPath);
            await ctx.app.settings.set("terminal.open-in", "external");

            await openFolderContextMenu(ctx, folderId, FOLDER_NAME);
            await ctx.call("menus[0].click", ["open-terminal-here"], { dialog: true });
            const marker = `${workDir}/${MARKER_NAME}`;
            const recordedDirectory = await ctx.waitFor(
                async () => {
                    try { return await ctx.app.fs.read(marker); }
                    catch { return null; }
                },
                (value) => typeof value === "string" && value.trim().length > 0,
            );
            ctx.expect(samePath(recordedDirectory.trim(), workDir)).toBe(true);
        } finally {
            await cleanupTerminalTest(ctx, { originalCommand, originalTarget, wasOpen, selectedId, workDir });
        }
    }),

    terminalTest("Open terminal here warns when the folder disappears", async (ctx) => {
        const workDir = ctx.fixture("us-2117/terminal/missing-folder");
        const originalCommand = await ctx.app.settings.get("terminal.command");
        const originalTarget = await ctx.app.settings.get("terminal.open-in");
        const wasOpen = await ctx.app.window.menuBar.isOpen;
        const selectedId = await ctx.app.window.menuBar.selected.id;
        let folderId;
        let warning;
        try {
            await ctx.app.fs.removeDir(workDir, true);
            await ctx.app.fs.mkdir(workDir);
            folderId = await ctx.app.menuFolders.add({ name: FOLDER_NAME, path: workDir });
            await ctx.app.settings.set("terminal.command", "fixture-terminal-command-never-launched");
            await ctx.app.settings.set("terminal.open-in", "external");
            await openFolderContextMenu(ctx, folderId, FOLDER_NAME);
            // A call while the popup menu is open returns attention, so remove the folder from the test host.
            await rm(workDir, { recursive: true, force: true });
            await ctx.call("menus[0].click", ["open-terminal-here"], { dialog: true });
            const isFolderWarning = (alert) => alert.type === "warning" && alert.message.includes("Folder not found") && alert.message.includes(workDir);
            // waitFor returns the polled list, not the element the predicate found.
            const alerts = await ctx.waitFor(
                (active) => active.app.ui.alerts.list(),
                (list) => Array.isArray(list) && list.some(isFolderWarning),
            );
            warning = alerts.find(isFolderWarning);
            ctx.expect(warning.type).toBe("warning");
            ctx.expect(warning.message).toContain("Folder not found");
            ctx.expect(warning.message).toContain(workDir);
        } finally {
            if (warning?.key) {
                try { await ctx.app.ui.alerts.close(warning.key); }
                catch { /* The toast may have expired before cleanup. */ }
            }
            await cleanupTerminalTest(ctx, { originalCommand, originalTarget, wasOpen, selectedId, workDir });
        }
    }),

    test("two first terminal calls share one terminal host", async (ctx) => {
        const root = fixtureBoard(ctx, SHELLS_BOARD);
        const hosts = `electron.app.getAppMetrics().filter((entry) => entry.name === "Persephone terminal host")`;
        let page;
        try {
            await inMain(ctx, `${hosts}.forEach((entry) => process.kill(entry.pid)); return true;`);
            await ctx.waitFor(() => inMain(ctx, `return ${hosts}.length;`), (count) => count === 0);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const outcome = await page.editor.evaluate(`async () => {
                const terminal = await window.persephone.getCapability("terminal", { version: 1 });
                const results = await Promise.allSettled([terminal.shells(), terminal.shells()]);
                return results.map((result) => result.status === "fulfilled" ? "answered" : String(result.reason?.message));
            }`);
            ctx.expect(outcome).toEqual(["answered", "answered"]);
            ctx.expect(await inMain(ctx, `return ${hosts}.length;`)).toBe(1);
        } finally {
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
        }
    }, { requires: ["launch"] }),
];
