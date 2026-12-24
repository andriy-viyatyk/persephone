// US-2592: after Save As or a rename, the board frame, main's read access and the local copy follow the new file.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { withSaveDialogAnswer } from "../../helpers/save-dialog.mjs";
import { clickTabMenuItem, closeOwnedPages, openTabMenu } from "../../helpers/shell-helpers.mjs";
import { dialogTitle, openBytes } from "../../core/documents/helpers.mjs";
import { readFromBoard } from "../helpers.mjs";

const BOARD = "document-path/path-board";
const SEED = "seed text\n";
const WAIT = { timeout: 10000 };

const pagePath = (id, member) => `pages[${JSON.stringify(id)}].${member}`;
const disk = (file) => readFile(file, "utf8").catch(() => undefined);

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2592/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

/** The trusted fixture board; `opened` collects the pages the test must close. */
async function withBoard(ctx, run) {
    const root = fixtureBoard(ctx, BOARD);
    const opened = [];
    try {
        await trustFixtureBoard(ctx, root);
        await run({ root, opened });
    } finally {
        if (await dialogTitle(ctx) !== null) await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
        await closeOwnedPages(ctx, opened);
        await untrustBoard(ctx, root);
    }
}

async function boardEditor(ctx, id) {
    await ctx.app.pages.showPage(id);
    await ctx.waitFor(pagePath(id, "editor.frameReady"), (value) => value === true, { timeout: 15000 });
    return ctx.handle(ctx.app.pages[id].editor);
}

async function openDocument(ctx, opened, file) {
    await writeFile(file, SEED);
    const id = (await ctx.app.pages.openFile(file)).id;
    opened.push(id);
    return { id, editor: await boardEditor(ctx, id) };
}

const filePathIn = (editor) => editor.evaluate("async () => (await window.persephone.getFilePath()) ?? null");
const sourceUrlIn = (editor) => editor.evaluate("async () => (await window.persephone.getSourceUrl()) ?? null");

async function writeInBoard(editor, text) {
    await editor.evaluate(`async () => {
        await window.persephone.host.setContent(${JSON.stringify(text)});
        await window.persephone.host.save();
    }`);
}

/** The value once it is `expected`, else what it still was when the wait ended. */
async function settled(ctx, read, expected) {
    try {
        return await ctx.waitFor(read, (value) => value === expected, WAIT);
    } catch {
        return await read();
    }
}

async function saveAs(ctx, id, target) {
    await withSaveDialogAnswer(ctx, target, async () => {
        await openTabMenu(ctx, id);
        await clickTabMenuItem(ctx, "save-as");
        await ctx.waitFor(pagePath(id, "filePath"), (value) => value === target, WAIT);
    });
}

async function renameTab(ctx, id, name) {
    await openTabMenu(ctx, id);
    await clickTabMenuItem(ctx, "rename");
    await ctx.waitFor(dialogTitle, (title) => title === "Rename File", WAIT);
    await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', name], { dialog: true });
    await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });
}

export default [
    test("board path: Save As and rename: getFilePath names the new file and only it is written", (ctx) =>
        withBoard(ctx, async ({ opened }) => {
            const root = await folder(ctx, "save-as");
            const [a, b, c] = ["a", "b", "c"].map((name) => path.join(root, `${name}.us2592`));
            const { id, editor } = await openDocument(ctx, opened, a);
            ctx.expect(await filePathIn(editor)).toBe(a);

            await saveAs(ctx, id, b);
            ctx.expect({
                filePath: await settled(ctx, () => filePathIn(editor), b),
                sourceUrl: await settled(ctx, () => sourceUrlIn(editor), b),
            }).toEqual({ filePath: b, sourceUrl: b });
            await writeInBoard(editor, "one");
            await ctx.waitFor(() => disk(b), (value) => value === "one", WAIT);
            ctx.expect(await disk(a)).toBe(SEED);

            await renameTab(ctx, id, "c.us2592");
            await ctx.waitFor(pagePath(id, "filePath"), (value) => value === c, WAIT);
            ctx.expect({
                filePath: await settled(ctx, () => filePathIn(editor), c),
                sourceUrl: await settled(ctx, () => sourceUrlIn(editor), c),
            }).toEqual({ filePath: c, sourceUrl: c });
            await writeInBoard(editor, "two");
            await ctx.waitFor(() => disk(c), (value) => value === "two", WAIT);
            ctx.expect(existsSync(b)).toBe(false);
            ctx.expect(await disk(a)).toBe(SEED);
        })),

    test("board path: after Save As a board without file access reads and watches the new file only", (ctx) =>
        withBoard(ctx, async ({ opened }) => {
            const root = await folder(ctx, "access");
            const [a, b, c] = ["a", "b", "c"].map((name) => path.join(root, `${name}.us2592`));
            const { id, editor } = await openDocument(ctx, opened, a);
            const watch = (file) => editor.evaluate(`async () => {
                window.batches = [];
                try { await window.persephone.watch(${JSON.stringify(file)}, (batch) => window.batches.push(batch)); return "watching"; }
                catch (error) { return String(error); }
            }`);
            const ended = () => settled(ctx, () => editor.evaluate("() => window.batches.some((batch) => !!batch.ended)"), true);
            ctx.expect(await watch(a)).toBe("watching");

            await saveAs(ctx, id, b);
            await ctx.waitFor(() => disk(b), (value) => value === SEED, WAIT);
            const firstWatchEnded = await ended();
            const readNew = await readFromBoard({ editor }, b);
            const watchNew = await watch(b);
            ctx.expect({ firstWatchEnded, readNew, watchNew })
                .toEqual({ firstWatchEnded: true, readNew: SEED, watchNew: "watching" });

            // The file the page was opened with stays readable as the board's delivered source. A file that was
            // only ever the hosted document does not.
            await saveAs(ctx, id, c);
            await ctx.waitFor(() => disk(c), (value) => value === SEED, WAIT);
            const secondWatchEnded = await ended();
            ctx.expect({
                secondWatchEnded,
                readNew: await readFromBoard({ editor }, c),
                oldRefused: (await readFromBoard({ editor }, b)) !== SEED,
                watchOld: (await watch(b)) !== "watching",
            }).toEqual({ secondWatchEnded: true, readNew: SEED, oldRefused: true, watchOld: true });
        })),

    test("board path: a rename outside the tab is followed, also after reload and restart", (ctx) =>
        withBoard(ctx, async ({ opened }) => {
            const root = await folder(ctx, "outside");
            const a = path.join(root, "a.us2592");
            const b = path.join(root, "b.us2592");
            const { id, editor } = await openDocument(ctx, opened, a);
            ctx.expect(await filePathIn(editor)).toBe(a);

            await ctx.app.fs.rename(a, b);
            await ctx.waitFor(pagePath(id, "filePath"), (value) => value === b, WAIT);
            ctx.expect(await settled(ctx, () => filePathIn(editor), b)).toBe(b);

            await editor.reload();
            ctx.expect(await filePathIn(await boardEditor(ctx, id))).toBe(b);
            ctx.expect((await ctx.app.pages.openFile(b)).id).toBe(id);
            await writeFile(a, "another file under the old name");
            const other = (await ctx.app.pages.openFile(a)).id;
            opened.push(other);
            ctx.expect(other === id).toBe(false);

            await ctx.restartApp();
            ctx.expect(await filePathIn(await boardEditor(ctx, id))).toBe(b);
        }), { requires: ["launch"] }),

    test("board path: a renamed archive entry gets a new copy", (ctx) =>
        withBoard(ctx, async ({ opened }) => {
            await folder(ctx, "zip");
            const zip = new JSZip();
            zip.file("sample.us2592", SEED);
            const { id } = await openBytes(ctx, "us-2592/zip/entries.zip",
                await zip.generateAsync({ type: "nodebuffer" }), "sample.us2592");
            opened.push(id);
            const editor = await boardEditor(ctx, id);
            const first = await filePathIn(editor);
            ctx.expect(path.basename(first)).toBe("sample.us2592");

            await renameTab(ctx, id, "other.us2592");
            await ctx.waitFor(pagePath(id, "filePath"), (value) => value.endsWith("!other.us2592"), WAIT);
            const name = async (from) => path.basename((await filePathIn(from)) ?? "");
            const second = await settled(ctx, () => name(editor), "other.us2592");
            const copy = await filePathIn(editor);
            const result = {
                second,
                copyText: await disk(copy),
                oldCopyExists: await settled(ctx, async () => existsSync(first), false),
            };
            await editor.reload();
            result.afterReload = await name(await boardEditor(ctx, id));
            ctx.expect(result).toEqual(
                { second: "other.us2592", copyText: SEED, oldCopyExists: false, afterReload: "other.us2592" });
        })),

    test("board path: two frames that ask together share one read", (ctx) =>
        withBoard(ctx, async ({ root, opened }) => {
            const marker = "us2592-frames";
            const reads = async () => (await (await fetch(ctx.httpUrl(`/guarded/stats?m=${marker}`))).json()).requests;
            await ctx.script(`await app.pages.openUrl(${JSON.stringify(ctx.httpUrl(`/guarded?m=${marker}`))},
                { editor: ${JSON.stringify(`board-editor:${root}`)} }); return true;`);
            const id = await ctx.app.pages.activePage.id;
            opened.push(id);
            const editor = await boardEditor(ctx, id);
            await editor.switchTab("board-secondary:side");
            await ctx.waitFor(() => editor.evaluate("() => window.ready === true && window.VIEW"),
                (value) => value === "side", WAIT);
            await editor.switchTab("main");

            const before = await reads();
            await editor.evaluate("async () => { await window.persephone.state.set({ go: true }); }");
            const state = await ctx.waitFor(
                () => editor.evaluate("async () => await window.persephone.state.get()"),
                (value) => !!value?.main && !!value?.side, WAIT);
            const after = await reads();
            // The whole answer is shown on a failure: an error text in place of a path explains itself.
            ctx.expect({ side: state.side, name: path.basename(state.main), text: await disk(state.main), reads: after - before })
                .toEqual({ side: state.main, name: "guarded", text: `guarded ${marker}\n`, reads: 1 });
        })),
];
