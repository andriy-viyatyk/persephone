// Folder view modes (folderViewMode.json) are shared by the windows. Every folder is synthetic.
import fs from "node:fs";
import path from "node:path";
import { pathsAreCaseInsensitive, toForwardSlashPath } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import {
    alertMessages, closeAlerts, dataFolder, keptContents, readJson, readText, removeKeptCopies, settle,
} from "../../core/data-files/helpers.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { menuRow } from "../../helpers/ui-parts.mjs";

const FILE = "folderViewMode.json";
const DIALOG = { dialog: true };

const modeKey = (folder) => {
    const normalized = toForwardSlashPath(folder);
    return pathsAreCaseInsensitive ? normalized.toLowerCase() : normalized;
};

/** `""` is the main window. */
const prefixOf = (created) => (created ? `windows[${created.index}].` : "");
const pagePath = (prefix, id) => `${prefix}pages[${JSON.stringify(id)}]`;

async function makeFolders(ctx, root, folders) {
    const workspace = ctx.fixture(`us-2584/${root}/ws`);
    fs.rmSync(workspace, { recursive: true, force: true });
    const paths = {};
    for (const name of folders) {
        paths[name] = path.join(workspace, ...name.split("/"));
        fs.mkdirSync(paths[name], { recursive: true });
        fs.writeFileSync(path.join(paths[name], "note.txt"), "Synthetic.\n");
    }
    return { workspace, ...paths };
}

/** Show `folder` in the Folder View of the page `id`. */
async function showFolder(ctx, prefix, id, workspace, folder) {
    const link = JSON.stringify({ type: "file", url: workspace, category: folder });
    await ctx.call(`${prefix}pages.navigatePageTo`, [id, "tree-category://v1." + Buffer.from(link).toString("base64")]);
    const page = pagePath(prefix, id);
    await ctx.waitFor(`${page}.editor.id`, (value) => value === "category-view", { timeout: 20000 });
    await ctx.waitFor(`${page}.editor.categoryPath`, (value) => value === folder);
    await ctx.waitFor(`${page}.editor.providerType`, (value) => value === "file", { timeout: 20000 });
}

async function openFolderPage(ctx, prefix, workspace, folder, opened) {
    const { id } = await ctx.call(`${prefix}pages.openFile`, [workspace]);
    opened.push({ prefix, id });
    await ctx.waitFor(`${pagePath(prefix, id)}.panels.explorer`, Boolean, { timeout: 20000 });
    await showFolder(ctx, prefix, id, workspace, folder);
    return id;
}

const waitForMode = (ctx, prefix, id, mode) =>
    ctx.waitFor(`${pagePath(prefix, id)}.editor.viewMode`, (value) => value === mode);

/**
 * In a second window the whole choice runs inside one evaluate: a menu that stays open there between two calls
 * counts as attention in another window and stops the run.
 */
function chooseInSecondWindow(ctx, prefix, mode) {
    const script = `() => new Promise((resolve, reject) => {
        const shown = (selector) => [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length);
        shown('[data-name="folder-view-mode"]').click();
        const started = Date.now();
        const tick = () => {
            const row = shown('${menuRow(mode)}');
            if (row) { row.click(); resolve(true); }
            else if (Date.now() - started > 5000) reject(new Error("The view mode menu did not open."));
            else setTimeout(tick, 50);
        };
        tick();
    })`;
    return ctx.call(`${prefix}window.screen.evaluate`, [script]);
}

async function chooseViewMode(ctx, prefix, id, mode) {
    await ctx.call(`${prefix}pages.showPage`, [id]);
    if (prefix) await chooseInSecondWindow(ctx, prefix, mode);
    else {
        await ctx.call("window.screen.click", ['[data-name="folder-view-mode"]'], DIALOG);
        await ctx.waitFor((active) => active.call("menus[0].items", undefined, DIALOG),
            (items) => items.some((item) => item.id === mode));
        await ctx.call("menus[0].click", [mode], DIALOG);
    }
    await waitForMode(ctx, prefix, id, mode);
}

/** The view mode file, its original text, and the cleanup of everything a test made. */
async function withModeFile(ctx, run) {
    const data = await dataFolder(ctx);
    const file = path.join(data, FILE);
    const original = readText(file);
    const opened = [];
    const windows = [];
    const createWindow = async () => {
        const created = await ctx.call("windows.createTestWindow", []);
        windows.push(created);
        return created;
    };
    try {
        removeKeptCopies(data, FILE);
        await closeAlerts(ctx);
        await run({ data, file, opened, createWindow });
    } finally {
        for (const { prefix, id } of opened) {
            if (!prefix) try { await ctx.call("menus[0].close", [], DIALOG); } catch { /* no menu */ }
            try { await ctx.call(`${prefix}pages.closePage`, [id]); } catch { /* cleanup */ }
        }
        for (const created of windows) {
            try { await ctx.call("windows.disposeTestWindow", [created.index, created.windowId]); } catch { /* cleanup */ }
        }
        fs.writeFileSync(file, original || "{}");
        removeKeptCopies(data, FILE);
        await closeAlerts(ctx);
    }
}

const waitForKey = (ctx, file, folder, mode) =>
    ctx.waitFor(async () => readJson(file)?.[modeKey(folder)], (value) => value === mode);

export default [
    test("view modes set in two windows are both kept", (ctx) => withModeFile(ctx, async ({ file, opened, createWindow }) => {
        const { workspace, docs, photos, "work/sub": sub } = await makeFolders(ctx, "two-windows", ["docs", "photos", "work/sub"]);
        const work = path.dirname(sub);
        fs.writeFileSync(file, "{}");
        const second = prefixOf(await createWindow());

        const docsPage = await openFolderPage(ctx, "", workspace, docs, opened);
        const subPage = await openFolderPage(ctx, "", workspace, sub, opened);
        const photosPage = await openFolderPage(ctx, second, workspace, photos, opened);
        ctx.expect(subPage === docsPage).toBe(false);
        for (const [prefix, id] of [["", docsPage], ["", subPage], [second, photosPage]]) {
            await waitForMode(ctx, prefix, id, "list");
        }

        await chooseViewMode(ctx, second, photosPage, "tiles-landscape");
        await waitForKey(ctx, file, photos, "tiles-landscape");
        await showFolder(ctx, second, photosPage, workspace, work);
        await chooseViewMode(ctx, second, photosPage, "tiles-portrait");
        await waitForKey(ctx, file, work, "tiles-portrait");
        await chooseViewMode(ctx, "", docsPage, "tiles-portrait-big");
        await waitForKey(ctx, file, docs, "tiles-portrait-big");
        // The page that was open before keeps its mode, so choosing the inherited one is a real choice.
        ctx.expect(await ctx.call(`${pagePath("", subPage)}.editor.viewMode`)).toBe("list");
        await chooseViewMode(ctx, "", subPage, "tiles-portrait");

        const expected = {
            docs: "tiles-portrait-big", photos: "tiles-landscape", work: "tiles-portrait", sub: null,
        };
        const stored = await settle(ctx, async () => {
            const saved = readJson(file) ?? {};
            const mode = (folder) => saved[modeKey(folder)] ?? null;
            return { docs: mode(docs), photos: mode(photos), work: mode(work), sub: mode(sub) };
        }, (value) => JSON.stringify(value) === JSON.stringify(expected));
        ctx.expect(stored).toEqual(expected);

        const photosInFirst = await openFolderPage(ctx, "", workspace, photos, opened);
        await waitForMode(ctx, "", photosInFirst, "tiles-landscape");
        const docsInSecond = await openFolderPage(ctx, second, workspace, docs, opened);
        await waitForMode(ctx, second, docsInSecond, "tiles-portrait-big");
    }), { requires: ["windows"] }),

    test("a view mode that cannot be saved is reported and the page keeps it", (ctx) => withModeFile(ctx, async ({ file, opened }) => {
        const { workspace, docs } = await makeFolders(ctx, "locked", ["docs"]);
        fs.writeFileSync(file, "{}");
        const page = await openFolderPage(ctx, "", workspace, docs, opened);
        await waitForMode(ctx, "", page, "list");
        const release = await lockFile(file, "Read");
        try {
            await chooseViewMode(ctx, "", page, "tiles-landscape");
            const messages = await settle(ctx, alertMessages, (list) => list.some((message) => message.includes(FILE)));
            ctx.expect({
                reported: (messages ?? []).some((message) => message.includes(FILE)),
                mode: await ctx.app.pages[page].editor.viewMode,
                file: readText(file),
            }).toEqual({ reported: true, mode: "tiles-landscape", file: "{}" });
        } finally {
            await release();
        }
    }), { requires: ["windows"] }),

    test("an unknown view mode in the file is ignored", (ctx) => withModeFile(ctx, async ({ file, opened, createWindow }) => {
        const { workspace, parent, "parent/child": child } = await makeFolders(ctx, "unknown-mode", ["parent", "parent/child"]);
        fs.writeFileSync(file, JSON.stringify({ [modeKey(parent)]: "tiles-portrait", [modeKey(child)]: "mosaic" }));
        // A new window has not read the file yet.
        const second = prefixOf(await createWindow());
        const page = await openFolderPage(ctx, second, workspace, child, opened);
        const mode = await settle(ctx, () => ctx.call(`${pagePath(second, page)}.editor.viewMode`),
            (value) => value === "tiles-portrait");
        ctx.expect(mode).toBe("tiles-portrait");
    }), { requires: ["windows"] }),

    test("a damaged view mode file is kept before the next choice", (ctx) => withModeFile(ctx, async ({ data, file, opened, createWindow }) => {
        const { workspace, docs } = await makeFolders(ctx, "damaged", ["docs"]);
        const damaged = '{"cut';
        fs.writeFileSync(file, damaged);
        const second = prefixOf(await createWindow());
        const page = await openFolderPage(ctx, second, workspace, docs, opened);
        await chooseViewMode(ctx, second, page, "tiles-landscape");
        await waitForKey(ctx, file, docs, "tiles-landscape");
        ctx.expect(keptContents(data, FILE)).toEqual([damaged]);
    }), { requires: ["windows"] }),
];
