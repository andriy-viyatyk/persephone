import { execFile } from "node:child_process";
import { promises as nodeFs } from "node:fs";
import { promisify } from "node:util";
import { isWindows } from "../../../src/shared/platform.ts";
import { closeOwnedPages } from "./shell-helpers.mjs";
import { ROW_LABEL, TREE_ARROW } from "./ui-parts.mjs";

/** The button that confirms a delete of local files: it moves them to the Recycle Bin (Windows) or the Trash. */
export const moveToTrashLabel = isWindows ? "Move to Recycle Bin" : "Move to Trash";

/**
 * The accessible name of a row in a snapshot, as a pattern. It is the whole text of the row: the folder sign, the name, the
 * buttons that show under the mouse, and beside the root folder its path between left-to-right marks.
 */
const rowNamePattern = (name) =>
    `(?:\u{1F4C1} ?)?${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?: Edit| Delete)*(?: ?\u200E[^"]*)?`;

/** The snapshot line of a tree row. */
export const treeRowPattern = (name) => new RegExp(`treeitem "${rowNamePattern(name)}"`, "u");

/** The text of the open dialog, or "" when none is open. */
export const dialogText = (ctx) => ctx.call("window.screen.evaluate",
    ["() => document.querySelector('[data-type=dialog]')?.textContent ?? ''"], { dialog: true });

/** The text of the focused button, or "" when the focus is elsewhere. */
export const focusedButton = (ctx) => ctx.call("window.screen.evaluate",
    ["() => document.activeElement?.closest('[data-type=dialog]') && document.activeElement.tagName === 'BUTTON' ? document.activeElement.textContent.trim() : ''"], { dialog: true });

/** The error code a denied read gives. */
export const deniedReadCode = isWindows ? "EPERM" : "EACCES";

/** Take away the right to read a file, or to list a folder. Returns the function that gives it back. */
export async function denyRead(target) {
    if (isWindows) {
        const icacls = (...args) => promisify(execFile)("icacls", [target, ...args]);
        await icacls("/deny", "*S-1-1-0:(RD)");
        return async () => { await icacls("/remove:d", "*S-1-1-0"); };
    }
    const { mode } = await nodeFs.stat(target);
    await nodeFs.chmod(target, 0);
    return async () => { await nodeFs.chmod(target, mode); };
}

/** The rows of the Explorer tree as shown. */
export const explorerTreeRows = (ctx) => ctx.call("window.screen.evaluate",
    [`() => Array.from(document.querySelectorAll('[data-type="tree-provider-view"] [role="treeitem"]'))
        .filter((row) => row.getClientRects().length && row.checkVisibility({ visibilityProperty: true }))
        .map((row) => row.innerText.trim())`], { dialog: true });

/** Whether an element matching `selector` is in the window. */
export const elementShown = (ctx, selector) => ctx.call("window.screen.evaluate",
    [`() => Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .some((element) => element.getClientRects().length && element.checkVisibility({ visibilityProperty: true }))`], { dialog: true });

/** The text of the first element matching `selector`, or "". */
export const elementText = (ctx, selector) => ctx.call("window.screen.evaluate",
    [`() => document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`], { dialog: true });

/** Close every alert left on screen. */
export async function dismissAlerts(ctx) {
    for (const alert of await ctx.app.ui.alerts.list()) await ctx.app.ui.alerts.close(alert.key).catch(() => undefined);
}

export async function clickSidebarText(ctx, label) {
    await ctx.app.window.screen.click(`text=${JSON.stringify(label)}`);
}

export async function clickSidebarRow(ctx, selector, label) {
    const index = await ctx.app.window.screen.evaluate(
        `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).findIndex((row) => row.innerText.includes(${JSON.stringify(label)}))`,
    );
    if (index < 0) throw new Error(`Could not find sidebar row ${JSON.stringify(label)} in ${selector}.`);
    await ctx.app.window.screen.click(selector, { nth: index });
}

export async function openExplorerFixture(ctx, folder, files) {
    const folderPath = ctx.fixture(folder);
    await ctx.app.fs.removeDir(folderPath, true);
    await ctx.app.fs.mkdir(folderPath);
    for (const [relativePath, content] of Object.entries(files)) {
        await ctx.app.fs.write(ctx.fixture(`${folder}/${relativePath}`), content);
    }
    const page = await ctx.app.pages.openFile(folderPath);
    const pageRoot = ctx.handle(ctx.app.pages[page.id]);
    await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].panels.explorer, Boolean);
    const expectedTitles = [...new Set(Object.keys(files).map((relativePath) => relativePath.split(/[\\/]/, 1)[0]))];
    await explorerItems(ctx, page.id, expectedTitles);
    return { pageId: page.id, pageRoot, folderPath };
}

export async function closeExplorerFixture(ctx, fixture) {
    await closePages(ctx, [fixture?.pageId]);
}

export async function explorerItems(ctx, pageId, expectedTitles = []) {
    return ctx.waitFor(
        (activeContext) => activeContext.app.pages[pageId].panels.explorer.listItems(),
        (items) => Array.isArray(items) && expectedTitles.every((title) => items.some((item) => item.title === title)),
    );
}

export async function waitForExplorerEntry(ctx, pageId, title, present = true) {
    return ctx.waitFor(
        (activeContext) => explorerItems(activeContext, pageId),
        (items) => items.some((item) => item.title === title) === present,
    );
}

export async function selectedExplorerRows(ctx) {
    return ctx.app.window.screen.evaluate(
        '() => Array.from(document.querySelectorAll(\'[data-type="tree-provider-view"] [role="treeitem"][aria-selected="true"]\')).map((row) => row.innerText.trim())',
    );
}

export async function explorerRowRefs(ctx, names) {
    // The panel lists its items before its tree is drawn, and a snapshot of a missing root is an error, not a retry.
    await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.count('[data-type="tree-provider-view"]'),
        (count) => count > 0,
    );
    return ctx.waitFor(
        async (activeContext) => {
            const snapshot = await activeContext.callText("window.screen.snapshot", [{ interactive: true, root: '[data-type="tree-provider-view"]' }]);
            const refs = {};
            for (const name of names) {
                const pattern = treeRowPattern(name);
                const row = snapshot.split("\n").find((line) => pattern.test(line));
                const ref = row?.match(/\bref=(e\d+)\b/)?.[1] ?? row?.match(/\b(e\d+)\s+treeitem\b/)?.[1];
                if (ref) refs[name] = ref;
            }
            return refs;
        },
        (refs) => names.every((name) => Boolean(refs[name])),
    );
}

/** Open or close a folder of the Explorer by its arrow. A click beside the arrow would open its page. */
export async function toggleExplorerFolder(ctx, name) {
    const arrows = `[data-type="tree-provider-view"] [role="treeitem"] > ${TREE_ARROW}`;
    const nth = await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.evaluate(`() => [...document.querySelectorAll(${JSON.stringify(arrows)})]
            .findIndex((arrow) => arrow.parentElement.querySelector("${ROW_LABEL}").textContent === ${JSON.stringify(name)})`),
        (index) => index >= 0,
    );
    await ctx.app.window.screen.click(arrows, { nth });
}

export async function explorerRowRef(ctx, name) {
    return (await explorerRowRefs(ctx, [name]))[name];
}

export async function openTreeContextMenu(ctx, name) {
    const ref = await explorerRowRef(ctx, name);
    await ctx.call("window.screen.click", [{ ref }, { button: "right" }], { dialog: true });
    await ctx.call("menus[0].items", undefined, { dialog: true });
}

export async function chooseTreeMenuItem(ctx, itemId) {
    await ctx.call("menus[0].click", [itemId], { dialog: true });
}

/**
 * Drop `paths` on the Explorer row `rowName` as an OS file drag does, without a native drag, dialog or clipboard.
 * The app's own drop handlers and tree drop run; only the File-to-path lookup of the preload bridge is replaced.
 */
export async function dropOsFiles(ctx, paths, rowName) {
    await explorerRowRef(ctx, rowName);
    await ctx.call("window.screen.evaluate", [`() => {
        const paths = ${JSON.stringify(paths)};
        const row = [...document.querySelectorAll('[data-type="tree-provider-view"] [role="treeitem"]')]
            .find((item) => item.textContent.trim().endsWith(${JSON.stringify(rowName)}));
        if (!row) throw new Error("No Explorer row " + ${JSON.stringify(rowName)});
        const data = new DataTransfer();
        paths.forEach((filePath, index) => data.items.add(
            new File([""], filePath.split(/[\\\\/]/).pop(), { lastModified: index + 1 })));
        const original = window.electron.getPathForFile;
        window.electron.getPathForFile = (file) => paths[file.lastModified - 1];
        try {
            for (const type of ["dragenter", "dragover", "drop"]) {
                row.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
            }
        } finally {
            window.electron.getPathForFile = original;
        }
    }`], { dialog: true });
}

export async function answerInputDialog(ctx, value, buttonLabel) {
    const snapshot = await ctx.waitFor(
        (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
        (text) => text.includes("textbox"),
    );
    const inputs = snapshot.split("\n").filter((line) => line.includes("textbox"));
    const input = inputs.at(-1);
    const ref = input?.match(/\bref=(e\d+)\b/)?.[1] ?? input?.match(/\b(e\d+)\s+textbox\b/)?.[1];
    if (!ref) throw new Error("Could not find the text input in the open dialog.");
    await ctx.call("window.screen.click", [{ ref }], { dialog: true });
    await ctx.call("window.screen.pressKey", ["Control+A"], { dialog: true });
    await ctx.call("window.screen.type", [{ ref }, value], { dialog: true });
    await ctx.call("window.screen.click", [`text=${JSON.stringify(buttonLabel)}`], { dialog: true });
}

export async function readSidebarRows(ctx, selector) {
    return ctx.app.window.screen.evaluate(
        `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).map((row) => row.innerText.trim())`,
    );
}

export async function closePages(ctx, pageIds) {
    await closeOwnedPages(ctx, pageIds);
}

export function rowLine(snapshot, name) {
    const row = rowNamePattern(name);
    // Tile mode names a row by its full path, so a name right after a path separator also matches.
    const pattern = new RegExp(`(?:(?:treeitem|option|generic) "${row}"|"[^"]*[\\\\/]${row}")`, "u");
    return snapshot.split("\n").find((entry) => pattern.test(entry) && /\bref=e\d+\b/u.test(entry));
}
