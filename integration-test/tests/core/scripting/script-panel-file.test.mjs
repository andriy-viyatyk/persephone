import { writeFileSync } from "node:fs";
import { test } from "../../../lib/context.mjs";
import { closePages, pagePath } from "./helpers.mjs";

// US-2545: the script panel never runs an old copy of a library script and never overwrites a newer file without a question.

const WAIT = { timeout: 10000 };
const PANEL = '[data-name="script-monaco-host"]';
const CONFLICT_TITLE = "File Changed on Disk";

const scriptText = (result) => `page.content = "${result}"; return page.content;\n`;

/** A library with one script, a text page with the panel open and the script selected. */
async function withPanelScript(ctx, name, body) {
    const root = ctx.fixture(`us-2545/${name}`);
    const library = ctx.fixture(`us-2545/${name}/library`);
    const folder = ctx.fixture(`us-2545/${name}/library/script-panel/all`);
    const script = ctx.fixture(`us-2545/${name}/library/script-panel/all/panel.js`);
    const source = ctx.fixture(`us-2545/${name}/source.txt`);
    const opened = [];
    const previousPath = await ctx.app.settings.get("script-library.path");
    try {
        await ctx.app.fs.mkdir(folder);
        await ctx.app.fs.write(script, scriptText("result-one"));
        await ctx.app.fs.write(source, "source\n");
        await ctx.app.settings.set("script-library.path", library);
        const { id } = await ctx.app.pages.openFile(source);
        opened.push(id);
        await ctx.app.pages.showPage(id);
        await ctx.app.pages[id].editor.toggleScriptPanel();
        await ctx.waitFor((active) => active.app.pages[id].editor.scriptAvailableScripts,
            (value) => Array.isArray(value) && value.includes(script), WAIT);
        await ctx.app.pages[id].editor.selectScript(script);
        await ctx.waitFor((active) => active.app.pages[id].editor.scriptSelectedScript, (value) => value === script, WAIT);
        await waitPanelText(ctx, "result-one");
        await body({ id, script, opened });
    } finally {
        for (let i = 0; i < 3 && (await dialogTitle(ctx)) !== null; i++) {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        }
        await ctx.app.settings.set("script-library.path", previousPath ?? "").catch(() => {});
        await closePages(ctx, opened);
        await ctx.app.fs.removeDir(root, true).catch(() => {});
    }
}

const waitPanelText = (ctx, expected) => ctx.waitFor(
    (active) => active.app.window.screen.evaluate(
        `() => document.querySelector('${PANEL} .view-lines')?.textContent ?? ""`),
    (value) => value.includes(expected),
    { ...WAIT, message: `Expected the script panel to show "${expected}".` },
);

const disk = (ctx, file) => ctx.callText("fs.read", [file], { dialog: true });

const waitDisk = (ctx, file, expected) => ctx.waitFor(
    (active) => disk(active, file), (value) => value === expected,
    { ...WAIT, message: `Expected the script file to hold ${JSON.stringify(expected)}.` },
);

const dirty = (ctx, id) => ctx.call(pagePath(id, "editor.scriptDirty"), undefined, { dialog: true });

const waitDirty = (ctx, id, expected) => ctx.waitFor(
    (active) => dirty(active, id), (value) => value === expected,
    { ...WAIT, message: `Expected scriptDirty to be ${expected}.` },
);

async function dialogTitle(ctx) {
    try { return await ctx.callText("dialogs[0].title", undefined, { dialog: true }); }
    catch { return null; }
}

/** Run the panel's script and wait for its result on the source page. */
async function runPanel(ctx, id, opened, expected) {
    await ctx.app.window.screen.click('[data-name="script-run"]');
    await ctx.waitFor((active) => active.app.pages[id].content, (value) => value === expected,
        { ...WAIT, message: `Expected the panel script to give "${expected}".` });
    const grouped = await ctx.app.pages[id].grouped;
    opened.push(grouped.id);
}

/** A user edit at the end of the panel's script. */
async function typeInPanel(ctx, keys) {
    await ctx.app.window.screen.click(`${PANEL} .view-lines`);
    await ctx.app.window.screen.pressKey("Control+End");
    for (const key of keys) await ctx.app.window.screen.pressKey(key);
}

async function pressPanelSave(ctx) {
    await ctx.call("window.screen.click", ['[data-name="script-save"]'], { dialog: true });
}

async function saveAndAnswer(ctx, button) {
    await pressPanelSave(ctx);
    await ctx.waitFor(dialogTitle, (value) => value === CONFLICT_TITLE,
        { ...WAIT, message: `Expected the "${CONFLICT_TITLE}" dialog.` });
    ctx.expect(await ctx.call("dialogs[0].buttons", undefined, { dialog: true })).toEqual(["Overwrite", "Reload", "Cancel"]);
    await ctx.call("dialogs[0].click", [button], { dialog: true });
    await ctx.waitFor(dialogTitle, (value) => value === null, WAIT);
}

export default [
    test("script panel: a change saved in a tab reaches the panel", async (ctx) => {
        await withPanelScript(ctx, "tab", async ({ id, script, opened }) => {
            await ctx.app.window.screen.click('[data-name="script-open-tab"]');
            const scriptPageId = await ctx.waitFor(
                (active) => active.call("pages.activePage.id"), (value) => value !== id, WAIT,
            );
            opened.push(scriptPageId);
            // An edit before the file is loaded would rightly ask about a conflict on save.
            await ctx.waitFor((active) => active.callText(pagePath(scriptPageId, "content")),
                (value) => value === scriptText("result-one"), WAIT);
            await ctx.set(pagePath(scriptPageId, "content"), scriptText("result-two"));
            await ctx.waitFor((active) => active.call(pagePath(scriptPageId, "modified")), (value) => value === true, WAIT);
            // The page loads its editor: a key pressed before it has the focus is lost.
            const editorLines = `[data-name="page-slot"][data-page-id=${JSON.stringify(scriptPageId)}] [data-name="page-editor"] .view-lines`;
            await ctx.app.window.screen.waitFor({ selector: editorLines, state: "visible" });
            await ctx.app.window.screen.click(editorLines);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(
                `() => !!document.activeElement?.closest('[data-page-id=${JSON.stringify(scriptPageId)}] [data-name="page-editor"]')`),
                (value) => value === true, WAIT);
            await ctx.app.window.screen.pressKey("Control+S");
            await waitDisk(ctx, script, scriptText("result-two"));

            await ctx.app.pages.showPage(id);
            await waitPanelText(ctx, "result-two");
            await runPanel(ctx, id, opened, "result-two");
        });
    }),

    test("script panel: a panel with edits asks before it overwrites a changed file", async (ctx) => {
        await withPanelScript(ctx, "ask", async ({ id, script, opened }) => {
            const mine = `${scriptText("result-one")}//x`;
            const theirs = scriptText("result-outside");
            await typeInPanel(ctx, ["/", "/", "x"]);
            await waitDirty(ctx, id, true);
            await ctx.app.fs.write(script, theirs);

            await saveAndAnswer(ctx, "Cancel");
            ctx.expect(await disk(ctx, script)).toBe(theirs);
            ctx.expect(await dirty(ctx, id)).toBe(true);

            const refused = await ctx.app.pages[id].editor.saveScript().then(() => "saved", (error) => error.message);
            ctx.expect(refused).toContain("changed on disk");
            ctx.expect(await disk(ctx, script)).toBe(theirs);

            await saveAndAnswer(ctx, "Overwrite");
            // The panel editor writes its own line endings.
            await ctx.waitFor(async (active) => (await disk(active, script)).replaceAll("\r\n", "\n"),
                (value) => value === mine, { ...WAIT, message: "Expected the script file to hold the panel's text." });
            await waitDirty(ctx, id, false);

            await typeInPanel(ctx, ["y"]);
            await waitDirty(ctx, id, true);
            await ctx.app.fs.write(script, scriptText("result-reload"));
            await saveAndAnswer(ctx, "Reload");
            await waitDirty(ctx, id, false);
            ctx.expect(await disk(ctx, script)).toBe(scriptText("result-reload"));
            await waitPanelText(ctx, "result-reload");
            await runPanel(ctx, id, opened, "result-reload");
        });
    }),

    test("script panel: a change made while the app was closed is shown", async (ctx) => {
        await withPanelScript(ctx, "restart", async ({ id, script, opened }) => {
            await ctx.restartApp(() => writeFileSync(script, scriptText("result-two")));
            await ctx.app.pages.showPage(id);
            await waitPanelText(ctx, "result-two");
            await runPanel(ctx, id, opened, "result-two");
        });
    }, { requires: ["launch"] }),

    test("script panel: a deleted script can be saved again", async (ctx) => {
        await withPanelScript(ctx, "deleted", async ({ id, script }) => {
            ctx.expect(await dirty(ctx, id)).toBe(false);
            await ctx.app.fs.delete(script);
            await waitDirty(ctx, id, true);

            await pressPanelSave(ctx);
            await waitDisk(ctx, script, scriptText("result-one"));
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            await waitDirty(ctx, id, false);
        });
    }),
];
