// A `!` in a real name is not an archive separator (US-2566).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import { fixtureBoard } from "../../helpers/boards.mjs";
import { clickTabMenuItem, closePagesCreatedSince, closeTabMenu, openTabMenu } from "../../helpers/shell-helpers.mjs";
import { samePath } from "../../helpers/path-comparison.mjs";

const WAIT = { timeout: 15000 };
const page = (id, member) => `pages[${JSON.stringify(id)}].${member}`;

/** A fresh folder of this test; the pages that the test opens are closed afterwards. */
async function withCase(ctx, name, body) {
    const base = path.resolve(ctx.fixture(`us-2566/${name}`));
    const known = new Set((await ctx.app.pages.all).map((item) => item.id));
    await rm(base, { recursive: true, force: true });
    await mkdir(base, { recursive: true });
    try {
        await body(base);
    } finally {
        try { await closeTabMenu(ctx); await ctx.call("dialogs[0].cancel", [], { dialog: true }); } catch { /* none is open */ }
        try { await closePagesCreatedSince(ctx, known); } catch { /* cleanup must not hide the failure */ }
    }
}

async function makeZip(file, entries) {
    const zip = new JSZip();
    for (const [name, text] of Object.entries(entries)) zip.file(name, text);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
}

const zipEntry = async (file, name) => (await JSZip.loadAsync(await readFile(file))).file(name)?.async("string");

const waitContent = (ctx, id, expected, of = "") => ctx.waitFor(
    (active) => active.callText(page(id, "content")).catch((error) => String(error.message ?? error)),
    (value) => value === expected,
    { ...WAIT, message: `The page ${of} does not show ${JSON.stringify(expected)}` },
);

async function openWithContent(ctx, filePath, expected) {
    const opened = await ctx.app.pages.openFile(filePath);
    await waitContent(ctx, opened.id, expected, filePath);
    return opened.id;
}

async function setAndSave(ctx, id, text) {
    await ctx.set(page(id, "content"), text);
    await ctx.call(page(id, "editor.saveFile"), []);
    await ctx.waitFor((active) => active.app.pages[id].modified, (value) => value === false, WAIT);
}

export default [
    test('a variables file in a folder "!work" is read', async (ctx) => {
        const original = await ctx.app.settings.get("board-vars.file");
        await withCase(ctx, "vars", async (base) => {
            const file = path.join(base, "!work", "vars.env.json");
            const namespace = await ctx.app.boardVars.namespaceFor(fixtureBoard(ctx, "bridge/bridge-board"));
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, JSON.stringify({ [namespace]: { default: { FAKE_TOKEN: "fixture-value" } } }) + "\n");
            try {
                await ctx.app.settings.set("board-vars.file", "");
                await ctx.app.settings.set("board-vars.file", file);
                ctx.expect(await ctx.app.boardVars.list(namespace)).toEqual(["FAKE_TOKEN"]);
            } finally {
                await ctx.app.settings.set("board-vars.file", original);
            }
        });
    }),

    test('a project under "!dev" has a workspace folder', async (ctx) => {
        await withCase(ctx, "workspace", async (base) => {
            const project = path.join(base, "!dev", "project");
            await mkdir(project, { recursive: true });
            await writeFile(path.join(project, "readme.txt"), "project\n");
            const opened = await ctx.app.pages.openFolder(project);
            const folder = await ctx.app.pages[opened.id].workspaceFolder;
            ctx.expect(samePath(folder, project) ? project : folder).toBe(project);
        });
    }),

    test('a real folder "data.zip!old" next to data.zip is a folder', async (ctx) => {
        await withCase(ctx, "real-folder", async (base) => {
            const archive = path.join(base, "data.zip");
            const folder = path.join(base, "data.zip!old");
            const file = path.join(folder, "a.txt");
            const renamed = path.join(folder, "b.txt");
            await makeZip(archive, { "inside.txt": "entry of the archive\n" });
            const bytes = await readFile(archive);
            const unchanged = async () => ctx.expect(bytes.equals(await readFile(archive))).toBe(true);
            await mkdir(folder);
            await writeFile(file, "a real file\n");

            const id = await openWithContent(ctx, file, "a real file\n");
            await unchanged();
            await setAndSave(ctx, id, "a real file, saved\n");
            ctx.expect(await readFile(file, "utf8")).toBe("a real file, saved\n");
            await unchanged();

            await openTabMenu(ctx, id);
            await clickTabMenuItem(ctx, "rename");
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Rename File");
            await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', "b.txt"], { dialog: true });
            await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });
            await ctx.waitFor((active) => active.app.pages.all, (items) => items.some((item) => item.id === id && item.title === "b.txt"), WAIT);
            ctx.expect(await readFile(renamed, "utf8")).toBe("a real file, saved\n");
            await unchanged();

            await ctx.app.pages.openFolder(folder);
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[role="treeitem"]'))
                .some((row) => row.checkVisibility() && row.textContent.includes("b.txt"))`), Boolean, { ...WAIT, message: "The Explorer does not show b.txt" });
            await unchanged();

            await ctx.app.fs.removeDir(folder, true);
            ctx.expect(await ctx.app.fs.exists(folder)).toBe(false);
            await unchanged();
        });
    }),

    test('entries of archives in a "!" folder and with "!" in the archive name open, save and restore', async (ctx) => {
        await withCase(ctx, "entries", async (base) => {
            const archives = [path.join(base, "!arch", "box.zip"), path.join(base, "own", "a.zip!b.zip")];
            const ids = [];
            for (const archive of archives) {
                await makeZip(archive, { "note.txt": "first\n" });
                const id = await openWithContent(ctx, `${archive}!note.txt`, "first\n");
                ids.push(id);
                await setAndSave(ctx, id, "saved\n");
                ctx.expect(await zipEntry(archive, "note.txt")).toBe("saved\n");
                await ctx.set(page(id, "content"), "unsaved\n");
                await ctx.waitFor((active) => active.app.pages[id].modified, Boolean, WAIT);
            }

            await ctx.restartApp();

            for (const [index, id] of ids.entries()) {
                await ctx.app.pages.showPage(id);
                await waitContent(ctx, id, "unsaved\n");
                await ctx.call(page(id, "editor.saveFile"), []);
                await ctx.waitFor(() => zipEntry(archives[index], "note.txt"), (value) => value === "unsaved\n", WAIT);
            }
        });
    }, { requires: ["launch"] }),
];
