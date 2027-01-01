import fs from "node:fs";
import path from "node:path";
import { samePath } from "./path-comparison.mjs";

function sameRoot(left, right) {
    return samePath(left, right);
}

/** Retry the title read until the renderer has registered the dialog. */
export async function waitForBoardDialog(ctx, title, timeout = 10000) {
    return ctx.waitFor(
        (active) => active.call("dialogs[0].title", undefined, { dialog: true }).catch(() => null),
        (value) => value === title,
        { timeout, dialog: true },
    );
}

export function fixtureBoard(ctx, rel) {
    return ctx.fixture(`boards/${rel}`);
}

export async function resetBoardFile(ctx, root, relPath, content) {
    await ctx.app.fs.write(path.join(root, relPath), content);
}

export async function trustFixtureBoard(ctx, root) {
    await ctx.call("boards.registerBoard", [root], { dialog: true });
    await waitForBoardDialog(ctx, "Trust this board?");
    await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
    await ctx.waitFor(
        (active) => active.app.boards.list(),
        (boards) => boards.some((board) => sameRoot(board.root, root) && board.trusted),
        { timeout: 10000 },
    );
}

export async function openBoardPage(ctx, root) {
    await ctx.app.boards.openBoard(root);
    let id = await ctx.app.pages.activePage.id;
    if (id) {
        try {
            if (!sameRoot(await ctx.app.pages[id].editor.boardRoot, root)) id = null;
        } catch { id = null; }
    }
    if (!id) id = await ctx.waitFor(
        async (active) => {
            const pages = await active.app.pages.all;
            for (const page of pages) {
                if (page.editor === "board-view" || page.editor?.startsWith("board-editor:")) {
                    const candidateRoot = await active.app.pages[page.id].editor.boardRoot;
                    if (sameRoot(candidateRoot, root)) return page.id;
                }
            }
            return null;
        },
        (value) => value !== null,
        { timeout: 15000 },
    );
    await ctx.app.pages.showPage(id);
    await ctx.waitFor("pages.activePage.id", (value) => value === id, { timeout: 10000 });
    const editor = ctx.handle(ctx.app.pages[id].editor);
    await ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`, (value) => value === true, { timeout: 15000 });
    return { id, editor };
}

export async function closeBoardPage(ctx, id) {
    if (!id) return;
    try { await ctx.app.pages.closePage(id); } catch { /* cleanup must not hide the test failure */ }
}

export async function untrustBoard(ctx, root) {
    if (!root) return;
    try { await ctx.app.boards.unregisterBoard(root); } catch { /* already untrusted or the page is already closed */ }
}

// A board's declared settings on the Settings page.
const SETTING_SECTION = (namespace) => `[data-name="settings-section-board-${encodeURIComponent(namespace)}"]`;

export async function waitUntilActionable(ctx, selector) {
    const expression = `() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        if (!(target instanceof HTMLElement) || target.disabled || target.getClientRects().length === 0) return false;
        const rect = target.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit === target || target.contains(hit);
    }`;
    await ctx.waitFor((active) => active.app.window.screen.evaluate(expression), (value) => value === true);
}

export async function selectBoardSettings(ctx, namespace) {
    const settingsSelector = SETTING_SECTION(namespace);
    await ctx.app.pages.showSettingsPage();
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.editor === "settings-view"));
    // The name of the section: in the middle of a short one is a field, and the click would open it.
    await ctx.app.window.screen.click(`${settingsSelector} [data-type="settings-section"] > :first-child > [data-type="text"]`);
    return settingsSelector;
}

export async function closeSettingsIfNew(ctx, before) {
    try {
        const after = await ctx.app.pages.all;
        const opened = after.filter((page) => page.editor === "settings-view" && !before.some((old) => old.id === page.id));
        for (const page of opened) await ctx.app.pages.closePage(page.id);
    } catch { /* Cleanup must not mask the test result. */ }
}

/** Replace the whole text in one input event, so that exactly one write starts. */
export function replaceText(ctx, selector, text) {
    return ctx.app.window.screen.evaluate(`() => {
        const input = document.querySelector(${JSON.stringify(selector)});
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(text)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
    }`);
}

export async function settingsFilePath(ctx) {
    return path.join((await ctx.app.main.runtime.paths).userData, "data", "board-settings.json");
}

export function storedMode(file, namespace) {
    try { return JSON.parse(fs.readFileSync(file, "utf8"))[namespace]?.mode; } catch { return undefined; }
}

export async function resetMode(ctx, namespace) {
    const section = await selectBoardSettings(ctx, namespace);
    const resetSelector = `${section} button[data-type="button"]`;
    await waitUntilActionable(ctx, resetSelector);
    await ctx.app.window.screen.click(resetSelector);
}
