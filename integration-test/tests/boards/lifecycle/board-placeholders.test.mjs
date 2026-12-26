// A restored page that cannot show its board still switches to another editor with its unsaved text (US-2598, BED-B8).
import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";
import { segment, slot } from "../../editors/switching/helpers.mjs";
import { bestEffort, editTrustFile } from "../helpers.mjs";

const PERMISSIONS = Object.fromEntries(["execute", "service", "fileSystem", "openExternal", "appScripting",
    "network", "clipboardRead", "camera", "microphone", "computerAudio", "geolocation", "notifications", "themes"]
    .map((name) => [name, false]));

/** A content board, a file it claims, and a page that holds unsaved text the board wrote. */
async function openEdited(ctx, name, state) {
    const work = ctx.fixture(`boards/us2598/${name}`);
    fs.rmSync(work, { recursive: true, force: true });
    state.work = work;
    state.root = path.join(work, "board");
    state.file = path.join(work, "a.us2598c");
    fs.mkdirSync(state.root, { recursive: true });
    fs.writeFileSync(path.join(state.root, "board-manifest.json"), JSON.stringify({
        schemaVersion: 1, name: `US-2598 ${name}`, author: "Persephone test fixture", minBridgeVersion: "1.57.0",
        permissions: PERMISSIONS, editorKind: "content-host", fileMasks: ["*.us2598c"], editorPriority: 200,
    }));
    fs.writeFileSync(path.join(state.root, "index.html"), '<!doctype html><meta charset="utf-8"><title>US-2598</title><main>US-2598</main>\n');
    fs.writeFileSync(state.file, "saved text");
    await trustFixtureBoard(ctx, state.root);
    state.id = (await ctx.app.pages.openFile(state.file)).id;
    await ctx.waitFor(`pages[${JSON.stringify(state.id)}].editor.frameReady`, (value) => value === true, { timeout: 20000 });
    await ctx.app.pages[state.id].editor.evaluate('async () => { await window.persephone.host.getContent(); await window.persephone.host.setContent("unsaved text"); }');
    await ctx.waitFor(`pages[${JSON.stringify(state.id)}].modified`, (modified) => modified === true);
}

/** After the restart: the page says it cannot show the board; its switch gives the text to the Text editor. */
async function switchToText(ctx, state) {
    const { id } = state;
    await ctx.waitFor((active) => active.app.pages.all, (pages) => pages.some((page) => page.id === id), { timeout: 30000 });
    await ctx.app.pages.showPage(id);
    await ctx.waitFor((active) => active.app.window.screen.evaluate(
        `() => (document.querySelector(${JSON.stringify(slot(id))})?.innerText.trim().length ?? 0) > 0`), Boolean);
    await ctx.waitFor((active) => active.app.window.screen.evaluate(
        `() => document.querySelectorAll(${JSON.stringify(segment(id))}).length >= 2`), Boolean,
        { timeout: 10000, message: "the page offers the editor switch" });
    await ctx.app.window.screen.click(`${segment(id)}:not([aria-checked="true"])`);
    // Reading the editor of an untrusted board fails until the page has switched.
    await ctx.waitFor((active) => active.app.pages[id].editor.id, (editor) => editor === "monaco", { retryErrors: true });
    ctx.expect(await ctx.callText(`pages[${JSON.stringify(id)}].content`)).toBe("unsaved text");
    ctx.expect(await ctx.app.pages[id].modified).toBe(true);
    ctx.expect(fs.readFileSync(state.file, "utf8")).toBe("saved text");
}

async function cleanup(ctx, state) {
    // A modified page asks before it closes, so the work file is saved first.
    if (state.id) await bestEffort(() => ctx.app.pages[state.id].save());
    await closeBoardPage(ctx, state.id);
    if (state.root) await bestEffort(() => untrustBoard(ctx, state.root));
    if (state.work) await bestEffort(() => fs.rmSync(state.work, { recursive: true, force: true }));
}

export default [
    test("a page whose board folder is gone switches to Text with its unsaved text", async (ctx) => {
        const state = {};
        let away;
        try {
            await openEdited(ctx, "gone", state);
            away = `${state.root}-away`;
            await ctx.restartApp(() => fs.renameSync(state.root, away));
            await switchToText(ctx, state);
        } finally {
            if (away && fs.existsSync(away) && !fs.existsSync(state.root)) fs.renameSync(away, state.root);
            await cleanup(ctx, state);
        }
    }, { requires: ["launch"] }),

    test("an untrusted board page switches to Text with its unsaved text", async (ctx) => {
        const state = {};
        try {
            await openEdited(ctx, "untrusted", state);
            await editTrustFile(ctx, (boards) => {
                const index = boards.findIndex((board) => samePath(board.root, state.root));
                if (index >= 0) boards.splice(index, 1);
            });
            await switchToText(ctx, state);
        } finally {
            await cleanup(ctx, state);
        }
    }, { requires: ["launch"] }),
];
