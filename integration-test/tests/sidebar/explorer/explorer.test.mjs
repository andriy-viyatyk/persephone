import { execFile } from "node:child_process";
import { promises as nodeFs, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { isWindows } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import {
    chooseTreeMenuItem,
    answerInputDialog,
    closeExplorerFixture,
    deniedReadCode,
    denyRead,
    dialogText,
    dismissAlerts,
    dropOsFiles,
    explorerItems,
    explorerRowRef,
    explorerRowRefs,
    focusedButton,
    moveToTrashLabel,
    openExplorerFixture,
    openTreeContextMenu,
    selectedExplorerRows,
    waitForExplorerEntry,
} from "../../helpers/sidebar-helpers.mjs";
import { closePendingDialog, shellPagePath } from "../../helpers/shell-helpers.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { pressLayoutKey, UKRAINIAN } from "../../helpers/layout-keys.mjs";
import { withUserClipboard } from "../../helpers/clipboard.mjs";

export { restoreClipboard as afterEach } from "../../helpers/clipboard.mjs";

// US-2447. Items named `persephone-ui-test-bin-*` skip the test trash folder and meet the real Recycle Bin.
const BIN_PREFIX = "persephone-ui-test-bin-";
const press = (ctx, key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
const clickButton = (ctx, label) => ctx.call("window.screen.click", [`text=${JSON.stringify(label)}`], { dialog: true });
const waitForDialogText = (ctx, part) => ctx.waitFor(() => dialogText(ctx), (text) => text.includes(part));
const waitForNoDialog = (ctx) => ctx.waitFor(() => dialogText(ctx), (text) => text === "");
const waitForGone = (ctx, target) => ctx.waitFor(() => ctx.app.fs.exists(target), (exists) => exists === false);

/** Ask to delete a row from its context menu; the row is never opened. */
async function askToDelete(ctx, name) {
    await openTreeContextMenu(ctx, name);
    await chooseTreeMenuItem(ctx, "delete");
}

/** The first question names the bin, and nothing but Cancel has the focus. */
async function expectBinQuestion(ctx) {
    await waitForDialogText(ctx, isWindows ? "to the Recycle Bin?" : "to Trash?");
    await ctx.waitFor(() => focusedButton(ctx), (text) => text === "Cancel");
}

/** A file of 4 TiB that takes no disk space: larger than any Recycle Bin. */
async function createSparseFile(filePath) {
    await nodeFs.writeFile(filePath, "");
    await promisify(execFile)("fsutil", ["sparse", "setflag", filePath]);
    await nodeFs.truncate(filePath, 4 * 1024 ** 4);
}

/** Remove a junction itself, never through it. A test unlinks its junctions before it removes its folder. */
async function unlinkJunction(link) {
    await nodeFs.unlink(link).catch((error) => { if (error.code !== "ENOENT") throw error; });
}

/** The smallest asar archive: an empty file list. Written without Electron's asar patch, which would look inside it. */
async function writeEmptyAsar(filePath) {
    const originalFs = createRequire(import.meta.url)("original-fs");
    const json = Buffer.from('{"files":{}}');
    const header = Buffer.alloc(8 + Math.ceil(json.length / 4) * 4);
    header.writeUInt32LE(header.length - 4, 0);
    header.writeUInt32LE(json.length, 4);
    json.copy(header, 8);
    const size = Buffer.alloc(8);
    size.writeUInt32LE(4, 0);
    size.writeUInt32LE(header.length, 4);
    await originalFs.promises.writeFile(filePath, Buffer.concat([size, header]));
}

const readOrCode = (filePath) => nodeFs.readFile(filePath, "utf8").catch((error) => error.code);
const exists = (filePath) => nodeFs.lstat(filePath).then(() => true, () => false);
/** The alert messages; readable while a dialog is open. */
const alertTexts = async (ctx) => (await ctx.call("ui.alerts.list", [], { dialog: true })).map((alert) => alert.message);
const clickDialog = async (ctx, label) => {
    await ctx.waitFor(() => dialogText(ctx), (text) => text.includes(label));
    await ctx.call("dialogs[0].click", [label], { dialog: true });
};

export default [
    test("Explorer keeps native filename separators distinct during rename", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2205/explorer-path-identity", {});
        const literalName = isWindows ? "before.txt" : "a\\b.txt";
        const renamedName = isWindows ? "after.txt" : "renamed.txt";
        const nestedName = isWindows ? "sibling.txt" : "a/b.txt";
        const nestedEntryName = isWindows ? nestedName : "b.txt";
        const literalPath = path.join(fixture.folderPath, literalName);
        const renamedPath = path.join(fixture.folderPath, renamedName);
        const nestedPath = path.join(fixture.folderPath, nestedName);
        try {
            await nodeFs.mkdir(path.dirname(nestedPath), { recursive: true });
            await nodeFs.writeFile(literalPath, "Literal file contents.\n");
            await nodeFs.writeFile(nestedPath, "Nested file contents.\n");
            await explorerItems(ctx, fixture.pageId, [literalName, isWindows ? "sibling.txt" : "a"]);

            const literalRow = await explorerRowRef(ctx, literalName);
            await ctx.app.window.screen.click({ ref: literalRow });
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.app.pages[fixture.pageId].content,
                (value) => value === "Literal file contents.\n",
            )).toBe("Literal file contents.\n");

            if (!isWindows) await fixture.pageRoot.panels.explorer.expand(path.dirname(nestedPath));
            const nestedRow = await explorerRowRef(ctx, nestedEntryName);
            await ctx.app.window.screen.click({ ref: nestedRow });
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.app.pages[fixture.pageId].content,
                (value) => value === "Nested file contents.\n",
            )).toBe("Nested file contents.\n");

            await openTreeContextMenu(ctx, literalName);
            await chooseTreeMenuItem(ctx, "rename");
            await answerInputDialog(ctx, renamedName, "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(renamedPath), Boolean);
            ctx.expect(await nodeFs.readFile(renamedPath, "utf8")).toBe("Literal file contents.\n");
            ctx.expect(await nodeFs.readFile(nestedPath, "utf8")).toBe("Nested file contents.\n");
            ctx.expect(await ctx.app.fs.exists(literalPath)).toBe(false);
            await waitForExplorerEntry(ctx, fixture.pageId, renamedName);
            await waitForExplorerEntry(ctx, fixture.pageId, literalName, false);
        } finally {
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("Explorer lists fixture entries, expands folders, navigates in place, and reveals the active file", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2039/explorer-navigation", {
            "top.txt": "Top level.\n",
            "nested/inside.txt": "Nested file.\n",
        });
        try {
            const pageRoot = ctx.app.pages[fixture.pageId];
            const initialItems = await explorerItems(ctx, fixture.pageId);
            ctx.expect(initialItems.some((item) => item.title === "top.txt")).toBe(true);
            ctx.expect(initialItems.some((item) => item.title === "nested" && item.isDirectory)).toBe(true);

            const initialSnapshot = await ctx.callText("window.screen.snapshot", [{ interactive: true }]);
            ctx.expect(initialSnapshot).toContain('treeitem "explorer-navigation"');
            ctx.expect(initialSnapshot).toContain('treeitem "top.txt"');
            ctx.expect(initialSnapshot.includes('treeitem "inside.txt"')).toBe(false);

            await pageRoot.panels.explorer.expand(ctx.fixture("us-2039/explorer-navigation/nested"));
            const expandedSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "inside.txt"'),
            );
            ctx.expect(expandedSnapshot).toContain('treeitem "inside.txt"');

            const topRowRef = await explorerRowRef(ctx, "top.txt");
            await ctx.app.window.screen.click({ ref: topRowRef });
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].filePath, (filePath) => filePath === ctx.fixture("us-2039/explorer-navigation/top.txt"));
            ctx.expect((await ctx.app.pages.all).some((page) => page.id !== fixture.pageId && page.title === "top.txt")).toBe(false);

            await pageRoot.panels.explorer.collapse(ctx.fixture("us-2039/explorer-navigation/nested"));
            const hiddenBeforeNavigation = await ctx.callText("window.screen.snapshot", [{ interactive: true }]);
            ctx.expect(hiddenBeforeNavigation.includes('treeitem "inside.txt"')).toBe(false);

            await ctx.app.pages.navigatePageTo(fixture.pageId, ctx.fixture("us-2039/explorer-navigation/nested/inside.txt"));
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].filePath, (filePath) => filePath === ctx.fixture("us-2039/explorer-navigation/nested/inside.txt"));
            const revealedSnapshot = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "inside.txt"'),
            );
            ctx.expect(revealedSnapshot).toContain('treeitem "inside.txt"');
            const selectedRows = await ctx.waitFor(
                (activeContext) => selectedExplorerRows(activeContext),
                (rows) => rows.some((row) => row.includes("inside.txt")),
            );
            ctx.expect(selectedRows.some((row) => row.includes("inside.txt"))).toBe(true);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("A folder collapsed during a mass deletion shows what is left when it is opened again", async (ctx) => {
        const folder = "us-2536/explorer-mass-deletion";
        const removed = Array.from({ length: 150 }, (_, index) => `gone-${String(index).padStart(3, "0")}`);
        const fixture = await openExplorerFixture(ctx, folder, {
            "marker.txt": "Deleted last.\n",
            "list/kept.txt": "Stays.\n",
            ...Object.fromEntries(removed.map((name) => [`list/${name}/file.txt`, "Goes.\n"])),
        });
        const snapshot = (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true, root: '[data-type="tree-provider-view"]' }]);
        const toggleList = async (button) => {
            const lines = (await snapshot(ctx)).split("\n");
            const row = lines.findIndex((line) => line.includes('treeitem "list"'));
            const ref = lines.slice(row).find((line) => line.includes(`button "${button}"`))?.match(/\bref=(e\d+)\b/)?.[1];
            await ctx.app.window.screen.click({ ref });
        };
        try {
            await toggleList("Expand");
            await ctx.waitFor(snapshot, (text) => text.includes(`treeitem "${removed[0]}"`));
            await toggleList("Collapse");
            await ctx.waitFor(snapshot, (text) => !text.includes(`treeitem "${removed[0]}"`));

            // More changes than one batch lists one by one, so the tree is rebuilt.
            await Promise.all(removed.map((name) => nodeFs.rm(path.join(fixture.folderPath, "list", name), { recursive: true })));
            await nodeFs.rm(path.join(fixture.folderPath, "marker.txt"));
            // The row, not `listItems`: that one reads the disk and is ahead of the tree.
            await ctx.waitFor(snapshot, (text) => !text.includes('treeitem "marker.txt"'));

            await toggleList("Expand");
            const reopened = await ctx.waitFor(snapshot, (text) => text.includes('treeitem "kept.txt"'));
            ctx.expect(reopened.includes('treeitem "gone-')).toBe(false);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("New File, New Folder and Rename never replace an existing item", async (ctx) => {
        const fixtureFolder = "us-2446/explorer-new-name";
        const fixture = await openExplorerFixture(ctx, fixtureFolder, {
            "keep.txt": "Keep me.\n",
            "other.txt": "Other.\n",
            "Case.txt": "Case.\n",
            "sub/.keep": "placeholder\n",
        });
        const filePath = (name) => ctx.fixture(`${fixtureFolder}/${name}`);
        const readText = (name) => nodeFs.readFile(filePath(name), "utf8");
        const input = '[data-name="input-dialog-input"] input';
        const dialogCount = (context) => context.call("dialogs.count", undefined, { dialog: true });
        // The real keys: the text goes into the focused field and Enter is pressed with no target.
        const enter = async (value) => {
            await ctx.waitFor(dialogCount, (count) => count === 1);
            if (value !== undefined) await ctx.call("window.screen.type", [input, value], { dialog: true });
            await ctx.call("window.screen.pressKey", ["Enter"], { dialog: true });
        };
        const openFromMenu = async (row, item) => {
            await openTreeContextMenu(ctx, row);
            await chooseTreeMenuItem(ctx, item);
        };
        const pressF2 = async (row) => {
            const ref = await explorerRowRef(ctx, row);
            await ctx.call("window.screen.pressKey", ["F2", { target: { ref } }], { dialog: true });
        };
        const answered = () => ctx.waitFor(
            async (context) => {
                const count = await dialogCount(context);
                return { count, error: count ? await context.call("dialogs[0].error", undefined, { dialog: true }).catch(() => "") : "" };
            },
            (state) => state.count === 0 || Boolean(state.error),
        );
        const expectRefused = async (name) => {
            const state = await answered();
            ctx.expect(state.count).toBe(1);
            ctx.expect(state.error ?? "").toContain(name);
        };
        const expectClosed = () => ctx.waitFor(dialogCount, (count) => count === 0);
        try {
            await openFromMenu("other.txt", "new-file");
            await enter("keep.txt");
            await answered();
            ctx.expect(await readText("keep.txt")).toBe("Keep me.\n");
            await expectRefused("keep.txt");
            await enter("fresh.txt");
            await expectClosed();
            await waitForExplorerEntry(ctx, fixture.pageId, "fresh.txt");
            ctx.expect(await readText("fresh.txt")).toBe("");

            await openFromMenu("other.txt", "new-folder");
            // Answered with the button this time: the field must have the focus again after the refusal.
            await ctx.waitFor(dialogCount, (count) => count === 1);
            await ctx.call("window.screen.type", [input, "sub"], { dialog: true });
            await clickButton(ctx, "Create");
            await expectRefused("sub");
            await ctx.waitFor(
                () => ctx.call("window.screen.evaluate", ["() => Boolean(document.activeElement?.closest('[data-name=input-dialog-input]'))"], { dialog: true }),
                Boolean,
            );
            await enter("made");
            await expectClosed();
            await waitForExplorerEntry(ctx, fixture.pageId, "made");
            ctx.expect((await nodeFs.stat(filePath("made"))).isDirectory()).toBe(true);

            await openFromMenu("other.txt", "rename");
            await enter("keep.txt");
            await answered();
            ctx.expect(await readText("keep.txt")).toBe("Keep me.\n");
            ctx.expect(await readText("other.txt")).toBe("Other.\n");
            await expectRefused("keep.txt");
            await enter("a/b.txt");
            await ctx.waitFor(
                (context) => context.call("dialogs[0].error", undefined, { dialog: true }),
                (error) => String(error).includes("a/b.txt"),
            );
            await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            await expectClosed();

            await pressF2("other.txt");
            await enter();
            await expectClosed();
            ctx.expect(await readText("other.txt")).toBe("Other.\n");

            await pressF2("Case.txt");
            await enter("case.txt");
            await expectClosed();
            await ctx.waitFor(() => nodeFs.readdir(fixture.folderPath), (names) => names.includes("case.txt"));
            await waitForExplorerEntry(ctx, fixture.pageId, "case.txt");
            ctx.expect(await readText("case.txt")).toBe("Case.\n");

            if (!isWindows) {
                await nodeFs.writeFile(filePath("Case.txt"), "Upper.\n");
                await waitForExplorerEntry(ctx, fixture.pageId, "Case.txt");
                await pressF2("Case.txt");
                await enter("case.txt");
                await expectRefused("case.txt");
                ctx.expect(await readText("case.txt")).toBe("Case.\n");
                ctx.expect(await readText("Case.txt")).toBe("Upper.\n");
                await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
                await expectClosed();
            }
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("Explorer context menu creates, renames, and deletes fixture entries", async (ctx) => {
        const fixtureFolder = "us-2039/explorer-file-operations-reviewed";
        const fixture = await openExplorerFixture(ctx, fixtureFolder, {
            "source.txt": "Copy and move me.\n",
            "move.txt": "Move me without replacing another file.\n",
            "open-before-rename.txt": "This page should follow its file rename.\n",
            "keyboard-rename.txt": "Rename this row with F2.\n",
            "keyboard-delete.txt": "Delete this row from the keyboard.\n",
            "destination/.keep": "placeholder\n",
        });
        const filePath = (name) => ctx.fixture(`${fixtureFolder}/${name}`);
        try {
            await fixture.pageRoot.panels.explorer.expand(filePath("destination"));
            await openTreeContextMenu(ctx, "source.txt");
            await chooseTreeMenuItem(ctx, "new-file");
            const inputSnapshot = await ctx.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true });
            ctx.expect(inputSnapshot).toContain("textbox");
            await answerInputDialog(ctx, "created.txt", "Create");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("created.txt")), Boolean);
            await waitForExplorerEntry(ctx, fixture.pageId, "created.txt");

            await openTreeContextMenu(ctx, "source.txt");
            await chooseTreeMenuItem(ctx, "new-folder");
            await answerInputDialog(ctx, "created-folder", "Create");
            await ctx.waitFor((activeContext) => activeContext.app.fs.stat(filePath("created-folder")), (stat) => stat.exists && stat.isDirectory);
            await waitForExplorerEntry(ctx, fixture.pageId, "created-folder");

            await openTreeContextMenu(ctx, "created-folder");
            await chooseTreeMenuItem(ctx, "rename");
            await answerInputDialog(ctx, "renamed-folder", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.stat(filePath("renamed-folder")), (stat) => stat.exists && stat.isDirectory);
            ctx.expect((await ctx.app.fs.stat(filePath("created-folder"))).exists).toBe(false);
            await waitForExplorerEntry(ctx, fixture.pageId, "renamed-folder");
            await waitForExplorerEntry(ctx, fixture.pageId, "created-folder", false);

            await ctx.app.pages.navigatePageTo(fixture.pageId, filePath("open-before-rename.txt"));
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].filePath, (path) => path === filePath("open-before-rename.txt"));
            await openTreeContextMenu(ctx, "open-before-rename.txt");
            await chooseTreeMenuItem(ctx, "rename");
            await answerInputDialog(ctx, "renamed-open.txt", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("renamed-open.txt")), Boolean);
            ctx.expect(await ctx.app.fs.exists(filePath("open-before-rename.txt"))).toBe(false);
            await waitForExplorerEntry(ctx, fixture.pageId, "renamed-open.txt");
            await waitForExplorerEntry(ctx, fixture.pageId, "open-before-rename.txt", false);
            await ctx.waitFor((activeContext) => activeContext.app.pages[fixture.pageId].filePath, (path) => path === filePath("renamed-open.txt"));
            ctx.expect(await ctx.callText(shellPagePath(fixture.pageId, "title"))).toBe("renamed-open.txt");

            await openTreeContextMenu(ctx, "created.txt");
            await chooseTreeMenuItem(ctx, "rename");
            await answerInputDialog(ctx, "renamed.txt", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("renamed.txt")), Boolean);
            ctx.expect(await ctx.app.fs.exists(filePath("created.txt"))).toBe(false);
            await waitForExplorerEntry(ctx, fixture.pageId, "renamed.txt");
            await waitForExplorerEntry(ctx, fixture.pageId, "created.txt", false);

            await openTreeContextMenu(ctx, "renamed.txt");
            await chooseTreeMenuItem(ctx, "delete");
            await ctx.call("window.screen.click", [`text=${JSON.stringify(moveToTrashLabel)}`], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("renamed.txt")), (exists) => exists === false);
            await waitForExplorerEntry(ctx, fixture.pageId, "renamed.txt", false);

            const renameRowRef = await explorerRowRef(ctx, "keyboard-rename.txt");
            await ctx.call("window.screen.pressKey", ["F2", { target: { ref: renameRowRef } }], { dialog: true });
            await answerInputDialog(ctx, "keyboard-renamed.txt", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("keyboard-renamed.txt")), Boolean);
            await waitForExplorerEntry(ctx, fixture.pageId, "keyboard-renamed.txt");
            await waitForExplorerEntry(ctx, fixture.pageId, "keyboard-rename.txt", false);

            const deleteRowRef = await explorerRowRef(ctx, "keyboard-delete.txt");
            await ctx.app.window.screen.click({ ref: deleteRowRef });
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate("document.activeElement.closest('[data-type=tree-provider-view]')!==null"),
                Boolean,
            );
            await ctx.call("window.screen.pressKey", ["Delete"], { dialog: true });
            await ctx.call("dialogs[0].click", [moveToTrashLabel], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("keyboard-delete.txt")), (exists) => exists === false);
            await waitForExplorerEntry(ctx, fixture.pageId, "keyboard-delete.txt", false);

            await openTreeContextMenu(ctx, "renamed-folder");
            await chooseTreeMenuItem(ctx, "delete");
            await ctx.call("window.screen.click", [`text=${JSON.stringify(moveToTrashLabel)}`], { dialog: true });
            const folderDeletion = await ctx.waitFor(
                async (activeContext) => ({
                    stat: await activeContext.app.fs.stat(filePath("renamed-folder")),
                    items: await explorerItems(activeContext, fixture.pageId),
                }),
                (state) => !state.stat.exists && !state.items.some((item) => item.title === "renamed-folder"),
            );
            ctx.expect(folderDeletion.stat.exists).toBe(false);
            ctx.expect(folderDeletion.items.some((item) => item.title === "renamed-folder")).toBe(false);

        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("Explorer copies and moves fixture entries with the OS file clipboard", async (ctx) => {
        await withUserClipboard(ctx, async () => {
            const fixtureFolder = "us-2039/explorer-file-clipboard";
            const fixture = await openExplorerFixture(ctx, fixtureFolder, {
                "source.txt": "Copy and move me.\n",
                "move.txt": "Move me without replacing another file.\n",
                "destination/.keep": "placeholder\n",
            });
            const filePath = (name) => ctx.fixture(`${fixtureFolder}/${name}`);
            try {
                await fixture.pageRoot.panels.explorer.expand(filePath("destination"));

                // Copy and cut use the Explorer's real OS file clipboard; paste into the destination folder.
                await openTreeContextMenu(ctx, "source.txt");
                await chooseTreeMenuItem(ctx, "copy");
                await openTreeContextMenu(ctx, "destination");
                await chooseTreeMenuItem(ctx, "paste");
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("destination/source.txt")), Boolean);
                const copiedSnapshot = await ctx.waitFor(
                    (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                    (snapshot) => (snapshot.match(/treeitem "source\.txt"/g) ?? []).length === 2,
                );
                ctx.expect((copiedSnapshot.match(/treeitem "source\.txt"/g) ?? []).length).toBe(2);
                ctx.expect(await ctx.app.fs.exists(filePath("source.txt"))).toBe(true);

                await openTreeContextMenu(ctx, "move.txt");
                await chooseTreeMenuItem(ctx, "cut");
                await openTreeContextMenu(ctx, "destination");
                await chooseTreeMenuItem(ctx, "paste");
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("destination/move.txt")), Boolean);
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("move.txt")), (exists) => exists === false);
                const movedSnapshot = await ctx.waitFor(
                    (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                    (snapshot) => snapshot.includes('treeitem "move.txt" [level=3]')
                        && !snapshot.includes('treeitem "move.txt" [level=2]'),
                );
                ctx.expect(movedSnapshot).toContain('treeitem "move.txt" [level=3]');
                await waitForExplorerEntry(ctx, fixture.pageId, "move.txt", false);
            } finally {
                await closeExplorerFixture(ctx, fixture);
            }
        });
    }, { requires: ["desktop", "windows"] }),

    test("pasting into a folder that cannot be listed changes nothing", async (ctx) => {
        await withUserClipboard(ctx, async () => {
            const folder = "us-2471/paste-denied";
            const filePath = (name) => ctx.fixture(`${folder}/${name}`);
            let fixture;
            let restore;
            try {
                fixture = await openExplorerFixture(ctx, folder, {
                    "source.txt": "new text",
                    "target/source.txt": "old text",
                });
                await openTreeContextMenu(ctx, "source.txt");
                await chooseTreeMenuItem(ctx, "copy");
                restore = await denyRead(filePath("target"));
                await openTreeContextMenu(ctx, "target");
                await chooseTreeMenuItem(ctx, "paste");

                await ctx.waitFor(() => ctx.app.ui.alerts.list(),
                    (alerts) => alerts.some((alert) => alert.message.includes(deniedReadCode)),
                    { timeout: 10000, message: "a message says why nothing was pasted" });
                ctx.expect(await dialogText(ctx)).toBe("");
                await restore();
                restore = undefined;
                ctx.expect(await nodeFs.readFile(filePath("target/source.txt"), "utf8")).toBe("old text");
            } finally {
                if (restore) await restore();
                await closePendingDialog(ctx);
                await dismissAlerts(ctx);
                await closeExplorerFixture(ctx, fixture);
                await nodeFs.rm(ctx.fixture(folder), { recursive: true, force: true });
            }
        });
    }, { requires: ["desktop", "windows"] }),

    test("pasting where the items already are says so", async (ctx) => {
        await withUserClipboard(ctx, async () => {
            const folder = "us-2471/paste-in-place";
            const rootName = "paste-in-place";
            const filePath = (name) => ctx.fixture(`${folder}/${name}`);
            let fixture;
            const menu = async (row, item) => {
                await openTreeContextMenu(ctx, row);
                await chooseTreeMenuItem(ctx, item);
            };
            const alreadyThere = (alerts) => alerts.filter((alert) => alert.message.includes("already in this folder"));
            // Dialog-aware: a question left open must not fail the read.
            const alerts = () => ctx.call("ui.alerts.list", [], { dialog: true });
            const expectAlreadyThere = async () => {
                // A question means the paste went ahead; stop waiting for the message then.
                await ctx.waitFor(
                    async () => (await dialogText(ctx)) !== "" || alreadyThere(await alerts()).length > 0,
                    Boolean,
                    { timeout: 10000, message: "the paste answers with a message or a question" },
                );
                ctx.expect(await dialogText(ctx)).toBe("");
                ctx.expect(alreadyThere(await alerts()).length).toBeGreaterThan(0);
                await dismissAlerts(ctx);
            };
            try {
                fixture = await openExplorerFixture(ctx, folder, { "a.txt": "a text", "other/b.txt": "b text" });
                await menu("a.txt", "copy");
                await menu(rootName, "paste");
                await expectAlreadyThere();

                await menu("a.txt", "cut");
                await menu(rootName, "paste");
                await expectAlreadyThere();
                ctx.expect(await ctx.app.fs.exists(filePath("a.txt"))).toBe(true);

                await fixture.pageRoot.panels.explorer.expand(filePath("other"));
                await menu("other", "paste");
                await ctx.waitFor(() => ctx.app.fs.exists(filePath("other/a.txt")), Boolean,
                    { message: "the clipboard is still cut: a.txt moves into other" });
                await waitForGone(ctx, filePath("a.txt"));

                await nodeFs.writeFile(filePath("c.txt"), "c text");
                const refs = await explorerRowRefs(ctx, ["a.txt", "c.txt"]);
                await ctx.app.window.screen.click({ ref: refs["a.txt"] });
                await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "c.txt") }, { modifiers: ["Control"] });
                await ctx.waitFor(() => selectedExplorerRows(ctx), (rows) => rows.length === 2);
                await menu("c.txt", "copy");
                await menu(rootName, "paste");
                await ctx.waitFor(() => ctx.app.fs.exists(filePath("a.txt")), Boolean, { message: "a.txt appears in the root" });
                ctx.expect(await dialogText(ctx)).toBe("");
                ctx.expect(await nodeFs.readFile(filePath("c.txt"), "utf8")).toBe("c text");
            } finally {
                await closePendingDialog(ctx);
                await dismissAlerts(ctx);
                await closeExplorerFixture(ctx, fixture);
                await nodeFs.rm(ctx.fixture(folder), { recursive: true, force: true });
            }
        });
    }, { requires: ["desktop", "windows"] }),

    test("Explorer Delete moves a file to the Recycle Bin", async (ctx) => {
        const name = `${BIN_PREFIX}small.txt`;
        const fixture = await openExplorerFixture(ctx, "us-2447/bin-small", { [name]: "Delete me.\n" });
        const filePath = path.join(fixture.folderPath, name);
        try {
            await closePendingDialog(ctx);
            await askToDelete(ctx, name);
            await expectBinQuestion(ctx);
            await press(ctx, "Enter");
            await waitForNoDialog(ctx);
            ctx.expect(await nodeFs.readFile(filePath, "utf8")).toBe("Delete me.\n");

            await askToDelete(ctx, name);
            await expectBinQuestion(ctx);
            await clickButton(ctx, moveToTrashLabel);
            await waitForGone(ctx, filePath);
            await waitForExplorerEntry(ctx, fixture.pageId, name, false);
            ctx.expect(await dialogText(ctx)).toBe("");
        } finally {
            await closePendingDialog(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("Explorer asks before a permanent delete when there is no bin", async (ctx) => {
        const name = `${BIN_PREFIX}huge.bin`;
        const fixture = await openExplorerFixture(ctx, "us-2447/bin-huge", { "keep.txt": "keep\n" });
        const filePath = path.join(fixture.folderPath, name);
        try {
            await closePendingDialog(ctx);
            await createSparseFile(filePath);
            await waitForExplorerEntry(ctx, fixture.pageId, name);
            const askPermanently = async () => {
                await askToDelete(ctx, name);
                await expectBinQuestion(ctx);
                await clickButton(ctx, moveToTrashLabel);
                await waitForDialogText(ctx, "permanently");
                const text = await dialogText(ctx);
                ctx.expect(text).toContain("cannot be undone");
                ctx.expect(text).toContain("too large");
                await ctx.waitFor(() => focusedButton(ctx), (label) => label === "Cancel");
            };

            await askPermanently();
            await press(ctx, "Enter");
            await waitForNoDialog(ctx);
            ctx.expect((await nodeFs.stat(filePath)).size).toBe(4 * 1024 ** 4);

            await askPermanently();
            await clickButton(ctx, "Delete permanently");
            await waitForGone(ctx, filePath);
            await waitForExplorerEntry(ctx, fixture.pageId, name, false);
        } finally {
            await closePendingDialog(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(filePath, { force: true });
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }, { requires: ["windows"] }),

    test("Explorer never moves a neighbour of a name ending in a dot", async (ctx) => {
        const name = `${BIN_PREFIX}dot`;
        const fixture = await openExplorerFixture(ctx, "us-2447/bin-dot", { "keep.txt": "keep\n" });
        const plainPath = path.resolve(fixture.folderPath, name);
        // Only the long-path form addresses a name ending in a dot.
        const dottedPath = `\\\\?\\${plainPath}.`;
        const names = async () => (await nodeFs.readdir(fixture.folderPath)).filter((entry) => entry.startsWith(name)).sort();
        try {
            await closePendingDialog(ctx);
            await nodeFs.writeFile(plainPath, "neighbour\n");
            await nodeFs.writeFile(dottedPath, "dotted\n");
            await waitForExplorerEntry(ctx, fixture.pageId, `${name}.`);
            await waitForExplorerEntry(ctx, fixture.pageId, name);
            const askPermanently = async () => {
                await askToDelete(ctx, `${name}.`);
                await expectBinQuestion(ctx);
                await clickButton(ctx, moveToTrashLabel);
                await waitForDialogText(ctx, "permanently");
                ctx.expect(await dialogText(ctx)).toContain("ends with a dot or a space");
            };

            await askPermanently();
            await clickButton(ctx, "Cancel");
            await waitForNoDialog(ctx);
            ctx.expect(await names()).toEqual([name, `${name}.`]);

            await askPermanently();
            await clickButton(ctx, "Delete permanently");
            await ctx.waitFor(names, (entries) => entries.length === 1);
            ctx.expect(await names()).toEqual([name]);
            ctx.expect(await nodeFs.readFile(plainPath, "utf8")).toBe("neighbour\n");
        } finally {
            await closePendingDialog(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(dottedPath, { force: true });
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }, { requires: ["windows"] }),

    test("Explorer deletes a folder while a file in its subfolder is open", async (ctx) => {
        const fixtureFolder = "us-2447/open-inside";
        const fixture = await openExplorerFixture(ctx, fixtureFolder, {
            "outer/inner/open.txt": "Open in the page.\n",
            "keep.txt": "keep\n",
        });
        const outerPath = ctx.fixture(`${fixtureFolder}/outer`);
        try {
            await closePendingDialog(ctx);
            await fixture.pageRoot.panels.explorer.expand(outerPath);
            await fixture.pageRoot.panels.explorer.expand(ctx.fixture(`${fixtureFolder}/outer/inner`));
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "open.txt") });
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[fixture.pageId].content,
                (value) => value === "Open in the page.\n",
            );

            await openTreeContextMenu(ctx, "outer");
            await chooseTreeMenuItem(ctx, "delete");
            await expectBinQuestion(ctx);
            await clickButton(ctx, moveToTrashLabel);
            await waitForGone(ctx, outerPath);
            await waitForExplorerEntry(ctx, fixture.pageId, "outer", false);
            ctx.expect(await dialogText(ctx)).toBe("");
        } finally {
            await closePendingDialog(ctx);
            await closeExplorerFixture(ctx, fixture);
            await nodeFs.rm(fixture.folderPath, { recursive: true, force: true });
        }
    }),

    test("dragging an Explorer file row fails safely without moving the file or wedging the app", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2039/explorer-drag-cancel", {
            "drag.txt": "The guarded drag must leave this file here.\n",
            "destination/.keep": "placeholder\n",
        });
        const sourcePath = ctx.fixture("us-2039/explorer-drag-cancel/drag.txt");
        const destinationPath = ctx.fixture("us-2039/explorer-drag-cancel/destination/drag.txt");
        try {
            const rowRefs = await explorerRowRefs(ctx, ["drag.txt", "destination"]);
            let dragError;
            try {
                await ctx.app.window.screen.drag({ ref: rowRefs["drag.txt"] }, { ref: rowRefs.destination });
            } catch (error) {
                dragError = error;
            }

            ctx.expect(dragError?.message ?? "").toContain("drag cannot perform HTML5 drag-and-drop in the app window");
            ctx.expect(await ctx.app.fs.exists(sourcePath)).toBe(true);
            ctx.expect(await ctx.app.fs.exists(destinationPath)).toBe(false);
            await waitForExplorerEntry(ctx, fixture.pageId, "drag.txt");

            const pages = await ctx.app.pages.all;
            ctx.expect(pages.some((page) => page.id === fixture.pageId)).toBe(true);
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),

    test("a cancelled file row drag leaves tooltips working", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2493/tooltips", { "drag.txt": "x\n" });
        const screen = ctx.app.window.screen;
        try {
            await explorerRowRefs(ctx, ["drag.txt"]);
            await screen.evaluate(`() => {
                const view = document.querySelector('[data-type="tree-provider-view"]');
                const row = [...view.querySelectorAll('[role="treeitem"]')]
                    .find((item) => item.textContent.trim().endsWith("drag.txt"));
                view.addEventListener("dragstart", (event) => event.preventDefault(), { capture: true, once: true });
                row.dispatchEvent(new DragEvent("dragstart",
                    { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
            }`);
            await screen.hover('[data-name="explorer-collapse-all"]');
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-type=\"tooltip\"]'))"),
                Boolean, { message: "No tooltip after a cancelled drag" });
        } finally {
            // Releases the flag on unfixed code, so later tests keep their tooltips.
            await screen.evaluate("() => document.dispatchEvent(new DragEvent('dragend'))");
            await closeExplorerFixture(ctx, fixture);
        }
    }),


    test("Small faults: a cut file that cannot be deleted is reported", async (ctx) => {
        await withUserClipboard(ctx, async () => {
            const folder = "us-2500/cut-locked";
            const filePath = (name) => ctx.fixture(`${folder}/${name}`);
            let fixture;
            let release;
            try {
                fixture = await openExplorerFixture(ctx, folder, { "locked.txt": "held text", "destination/.keep": "" });
                await dismissAlerts(ctx);
                release = await lockFile(filePath("locked.txt"), "Read");
                await openTreeContextMenu(ctx, "locked.txt");
                await chooseTreeMenuItem(ctx, "cut");
                await openTreeContextMenu(ctx, "destination");
                await chooseTreeMenuItem(ctx, "paste");

                await ctx.waitFor(() => ctx.app.ui.alerts.list(),
                    (alerts) => alerts.some((alert) => alert.message.includes("locked.txt")),
                    { timeout: 10000, message: "a message names the file that stayed" });
                ctx.expect(await nodeFs.readFile(filePath("destination/locked.txt"), "utf8")).toBe("held text");
                ctx.expect(await nodeFs.readFile(filePath("locked.txt"), "utf8")).toBe("held text");
            } finally {
                if (release) await release();
                await closePendingDialog(ctx);
                await dismissAlerts(ctx);
                await closeExplorerFixture(ctx, fixture);
                await nodeFs.rm(ctx.fixture(folder), { recursive: true, force: true });
            }
        });
    }, { requires: ["desktop", "windows"] }),

    test("Delete permanently of a folder keeps what its junction points to", async (ctx) => {
        const folder = "us-2538";
        const filePath = (name) => ctx.fixture(`${folder}/${name}`);
        const projectPath = filePath("root/project");
        const linkPath = filePath("root/project/sub/link");
        let fixture;
        let release;
        try {
            fixture = await openExplorerFixture(ctx, `${folder}/root`, { "project/a.txt": "a", "project/locked.txt": "held" });
            await nodeFs.mkdir(filePath("outside"), { recursive: true });
            await nodeFs.writeFile(filePath("outside/keep.txt"), "keep");
            await nodeFs.mkdir(filePath("root/project/sub"));
            symlinkSync(filePath("outside"), linkPath, "junction");
            await writeEmptyAsar(filePath("root/project/app.asar"));
            // A held file keeps the folder out of the test trash, so the app offers the permanent delete.
            release = await lockFile(filePath("root/project/locked.txt"), "Read");

            await closePendingDialog(ctx);
            await askToDelete(ctx, "project");
            await expectBinQuestion(ctx);
            await clickButton(ctx, moveToTrashLabel);
            await waitForDialogText(ctx, "permanently");
            await release();
            release = undefined;
            await clickButton(ctx, "Delete permanently");
            await waitForGone(ctx, projectPath);
            ctx.expect(await readOrCode(filePath("outside/keep.txt"))).toBe("keep");
        } finally {
            if (release) await release();
            await closePendingDialog(ctx);
            await dismissAlerts(ctx);
            await closeExplorerFixture(ctx, fixture);
            await unlinkJunction(linkPath);
            await ctx.app.fs.removeDir(ctx.fixture(folder), true).catch(() => {});
        }
    }, { requires: ["windows"] }),

    test("Moving two files with one name keeps both", async (ctx) => {
        const folder = "us-2539/one-name";
        const filePath = (name) => ctx.fixture(`${folder}/${name}`);
        let fixture;
        try {
            fixture = await openExplorerFixture(ctx, folder, { "a/notes.txt": "a text", "b/notes.txt": "b text", "target/.keep": "" });
            await dismissAlerts(ctx);
            await dropOsFiles(ctx, [filePath("a/notes.txt"), filePath("b/notes.txt")], "target");
            await clickDialog(ctx, "Move");
            await ctx.waitFor(
                async () => (await alertTexts(ctx)).some((message) => message.includes("also named"))
                    || !(await exists(filePath("b/notes.txt"))),
                Boolean,
                { timeout: 10000, message: "the move ends" },
            );
            ctx.expect(await readOrCode(filePath("target/notes.txt"))).toBe("a text");
            ctx.expect(await readOrCode(filePath("b/notes.txt"))).toBe("b text");
            ctx.expect(await exists(filePath("a/notes.txt"))).toBe(false);
            await ctx.waitFor(() => alertTexts(ctx), (messages) => messages.some((message) => message.includes("also named")));
        } finally {
            await closePendingDialog(ctx);
            await dismissAlerts(ctx);
            await closeExplorerFixture(ctx, fixture);
            await ctx.app.fs.removeDir(ctx.fixture(folder), true);
        }
    }),

    test("A link in a copied folder is skipped and the rest arrives", async (ctx) => {
        const folder = "us-2539/link-inside";
        const filePath = (name) => ctx.fixture(`${folder}/${name}`);
        // Every junction points to a folder of this test.
        const links = [filePath("src/b-link"), filePath("src2/b-link")];
        let fixture;
        try {
            fixture = await openExplorerFixture(ctx, folder, {
                "src/a.txt": "a", "src/c.txt": "c",
                "src2/a.txt": "a2", "src2/c.txt": "c2",
                "outside/keep.txt": "keep",
                "target/.keep": "", "target/src2/old.txt": "old",
            });
            for (const link of links) symlinkSync(filePath("outside"), link, "junction");
            await dismissAlerts(ctx);
            const report = () => ctx.waitFor(() => alertTexts(ctx), (messages) => messages.length > 0,
                { timeout: 10000, message: "a message reports the link" });

            await dropOsFiles(ctx, [filePath("src")], "target");
            await clickDialog(ctx, "Copy");
            const copied = (await report()).join("\n");
            ctx.expect(await readOrCode(filePath("target/src/c.txt"))).toBe("c");
            ctx.expect(await readOrCode(filePath("target/src/a.txt"))).toBe("a");
            ctx.expect(await exists(filePath("target/src/b-link"))).toBe(false);
            ctx.expect(copied).toContain("b-link");
            ctx.expect(copied).toContain("is a link");
            await dismissAlerts(ctx);

            await dropOsFiles(ctx, [filePath("src2")], "target");
            await clickDialog(ctx, "Move");
            await ctx.waitFor(() => dialogText(ctx), (text) => text.includes("overwritten"));
            await clickDialog(ctx, "Overwrite");
            const moved = (await report()).join("\n");
            ctx.expect(await readOrCode(filePath("target/src2/a.txt"))).toBe("a2");
            ctx.expect(await readOrCode(filePath("target/src2/c.txt"))).toBe("c2");
            ctx.expect(await exists(filePath("target/src2/b-link"))).toBe(false);
            ctx.expect(await readOrCode(filePath("src2/c.txt"))).toBe("c2");
            ctx.expect(await exists(filePath("src2/b-link"))).toBe(true);
            ctx.expect(await readOrCode(filePath("outside/keep.txt"))).toBe("keep");
            ctx.expect(moved).toContain("was not removed");
        } finally {
            await closePendingDialog(ctx);
            await dismissAlerts(ctx);
            await closeExplorerFixture(ctx, fixture);
            for (const link of links) await unlinkJunction(link);
            await ctx.app.fs.removeDir(ctx.fixture(folder), true);
        }
    }, { requires: ["windows"] }),

    test("Moving a folder onto a junction of itself keeps it", async (ctx) => {
        const folder = "us-2539/onto-itself";
        const filePath = (name) => ctx.fixture(`${folder}/${name}`);
        const linkPath = filePath("target/data");
        let fixture;
        try {
            fixture = await openExplorerFixture(ctx, folder, { "loop/data/x.txt": "x", "target/.keep": "" });
            symlinkSync(filePath("loop/data"), linkPath, "junction");
            await dismissAlerts(ctx);
            const alreadyThere = async () => (await alertTexts(ctx)).some((message) => message.includes("already in this folder"));
            await dropOsFiles(ctx, [filePath("loop/data")], "target");
            // A question means the drop went ahead; stop waiting for the message then.
            await ctx.waitFor(async () => (await dialogText(ctx)) !== "" || await alreadyThere(), Boolean,
                { timeout: 10000, message: "the drop answers with a message or a question" });
            ctx.expect(await dialogText(ctx)).toBe("");
            ctx.expect(await alreadyThere()).toBe(true);
            ctx.expect(await readOrCode(filePath("loop/data/x.txt"))).toBe("x");
        } finally {
            await closePendingDialog(ctx);
            await dismissAlerts(ctx);
            await closeExplorerFixture(ctx, fixture);
            await unlinkJunction(linkPath);
            await ctx.app.fs.removeDir(ctx.fixture(folder), true);
        }
    }, { requires: ["windows"] }),

    test("Moving a folder into a target that links back into it keeps it", async (ctx) => {
        const folder = "us-2539/back-into-itself";
        const filePath = (name) => ctx.fixture(`${folder}/${name}`);
        // Both ends of the junction are folders of this test.
        const linkPath = filePath("target/src/sub");
        let fixture;
        try {
            fixture = await openExplorerFixture(ctx, folder, { "src/a.txt": "a", "src/sub/x.txt": "x", "target/src/.keep": "" });
            symlinkSync(filePath("src/sub"), linkPath, "junction");
            await dismissAlerts(ctx);
            await dropOsFiles(ctx, [filePath("src")], "target");
            await clickDialog(ctx, "Move");
            await ctx.waitFor(() => dialogText(ctx), (text) => text.includes("overwritten"));
            await clickDialog(ctx, "Overwrite");
            await ctx.waitFor(
                async () => (await alertTexts(ctx)).length > 0 || !(await exists(filePath("src/a.txt"))),
                Boolean,
                { timeout: 10000, message: "the move ends" },
            );
            ctx.expect(await readOrCode(filePath("src/sub/x.txt"))).toBe("x");
            ctx.expect(await readOrCode(filePath("src/a.txt"))).toBe("a");
            ctx.expect(await readOrCode(filePath("target/src/a.txt"))).toBe("a");
            await ctx.waitFor(() => alertTexts(ctx),
                (messages) => messages.some((message) => message.includes("was not removed")));
        } finally {
            await closePendingDialog(ctx);
            await dismissAlerts(ctx);
            await closeExplorerFixture(ctx, fixture);
            await unlinkJunction(linkPath);
            await ctx.app.fs.removeDir(ctx.fixture(folder), true);
        }
    }, { requires: ["windows"] }),

    test("Keyboard layout: Ctrl+F searches the Explorer tree on a Ukrainian layout", async (ctx) => {
        const fixture = await openExplorerFixture(ctx, "us-2533/explorer-find", { "top.txt": "Top level.\n" });
        try {
            await pressLayoutKey(ctx, '[data-type="tree-provider-view"]', "KeyF", UKRAINIAN.KeyF);
            await ctx.waitFor((activeContext) => activeContext.app.window.screen.count('[data-name="tree-provider-search-input"]'),
                (count) => count > 0, { timeout: 3000, message: "Ctrl+F on a Ukrainian layout opens the tree search" });
        } finally {
            await closeExplorerFixture(ctx, fixture);
        }
    }),
];
