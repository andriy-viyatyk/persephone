import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { closeBoardPage, trustFixtureBoard, untrustBoard, waitForBoardDialog } from "../../../helpers/boards.mjs";
import { denyAccess, restoreAccess } from "../../../helpers/deny-access.mjs";
import {
    addSourceThroughSettings, createRemote, removeFixture, removeSourceThroughSettings,
} from "../../../helpers/git-catalog.mjs";
import { samePath } from "../../../helpers/path-comparison.mjs";

const ZIP_ID = "us2095-versioned";
const BAD_SHA_ID = "us2095-bad-sha";
const KEPT = "the user's own file";

const PERMISSIONS = Object.fromEntries(["execute", "service", "fileSystem", "openExternal", "appScripting",
    "network", "clipboardRead", "camera", "microphone", "computerAudio", "geolocation", "notifications", "themes"]
    .map((name) => [name, false]));

const manifest = (id) => JSON.stringify({
    schemaVersion: 1, id, name: id, version: "1.0.0", minBridgeVersion: "1.30.0", permissions: PERMISSIONS,
}, null, 2);

async function installedRecords(ctx) {
    const file = path.join(path.dirname(ctx.fixture(".")), "data", "installedBoards.json");
    return JSON.parse(await readFile(file, "utf8").catch(() => "[]"));
}

/** A folder of the user's own at `<dir>/<id>`, in a directory only this test uses. */
async function createOwnFolder(ctx, id) {
    const dir = ctx.fixture(`boards/catalog-work/us2544-${randomUUID().slice(0, 8)}`);
    const root = path.join(dir, id);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "mine.txt"), KEPT, "utf8");
    return { dir, root };
}

/** Start an install from Board Info over the existing folder and confirm the replace question. */
async function startReplace(ctx, id, dir, sourceKey) {
    const install = ctx.app.boards.installPublished(id, { dir, ...(sourceKey ? { sourceKey } : {}) });
    install.then(undefined, () => {}); // resolves only after Register; these tests stop before it
    const pageId = await ctx.waitFor(
        async (active) => (await active.app.pages.all).find((page) => page.editor === "board-info")?.id ?? null,
        Boolean, { timeout: 15000 });
    await ctx.app.pages.showPage(pageId);
    await ctx.waitFor("pages.activePage.id", (value) => value === pageId, { timeout: 10000 });
    await ctx.waitFor(`pages[${JSON.stringify(pageId)}].editor.matches`,
        (matches) => matches.some((entry) => entry.id === id), { timeout: 30000 });
    await ctx.app.window.screen.waitFor({ selector: '[data-name="board-info-download"]' });
    await ctx.call("window.screen.click", ['[data-name="board-info-download"]'], { dialog: true });
    await waitForBoardDialog(ctx, "Folder already exists");
    await ctx.call("dialogs[0].click", ["Delete & continue"], { dialog: true });
    return pageId;
}

/** Wait until the catalog tile of `id` reaches one of `states`; resolves to that tile. */
async function waitForTile(ctx, pageId, id, states) {
    const matches = await ctx.waitFor(`pages[${JSON.stringify(pageId)}].editor.matches`,
        (entries) => states.includes(entries.find((entry) => entry.id === id)?.installState), { timeout: 45000 });
    return matches.find((entry) => entry.id === id);
}

/** Cleanup only: never hides the test result. Removes nothing but what the test created. */
async function cleanup(ctx, id, pageId, dir, root) {
    try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
    await closeBoardPage(ctx, pageId);
    try {
        if ((await installedRecords(ctx)).some((entry) => entry.id === id && samePath(entry.root, root))) {
            const reply = await ctx.call("boards.uninstallBoard", [id], { dialog: true });
            if (reply?.pending) {
                await ctx.waitFor(
                    (active) => active.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => null),
                    (buttons) => Array.isArray(buttons) && buttons.includes("Delete"), { timeout: 10000 });
                await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
                await ctx.waitFor(async () => (await installedRecords(ctx)).some((entry) => entry.id === id),
                    (present) => present === false, { timeout: 10000 });
            }
        }
    } catch { /* the profile reset is the final cleanup */ }
    await untrustBoard(ctx, root);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

export default [
    test("US-2544 a failed ZIP replace from Board Info keeps the existing folder", async (ctx) => {
        const { dir, root } = await createOwnFolder(ctx, BAD_SHA_ID);
        let pageId;
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            pageId = await startReplace(ctx, BAD_SHA_ID, dir);
            const tile = await waitForTile(ctx, pageId, BAD_SHA_ID, ["error"]);
            ctx.expect(tile.error).toContain("Checksum mismatch");
            ctx.expect(await readFile(path.join(root, "mine.txt"), "utf8")).toBe(KEPT);
            ctx.expect(await readdir(root)).toEqual(["mine.txt"]);
            ctx.expect(await readdir(dir)).toEqual([BAD_SHA_ID]);
        } finally {
            await cleanup(ctx, BAD_SHA_ID, pageId, dir, root);
        }
    }, { requires: ["launch"] }),

    test("US-2544 a successful ZIP replace leaves no old folder and the new board is not trusted", async (ctx) => {
        const { dir, root } = await createOwnFolder(ctx, ZIP_ID);
        let pageId;
        try {
            // The old folder is a trusted board: that trust was given to the old files only.
            await writeFile(path.join(root, "board-manifest.json"), manifest("us2544-old"), "utf8");
            await writeFile(path.join(root, "index.html"), "old board", "utf8");
            await trustFixtureBoard(ctx, root);
            await ctx.app.boards.checkPublishedUpdates(true);
            pageId = await startReplace(ctx, ZIP_ID, dir);
            await waitForTile(ctx, pageId, ZIP_ID, ["downloaded", "registered"]);

            ctx.expect(await readFile(path.join(root, "index.html"), "utf8")).toContain("US-2095 marker: v1.1.0");
            ctx.expect(await ctx.app.fs.exists(path.join(root, "mine.txt"))).toBe(false);
            await ctx.waitFor(() => readdir(dir), (names) => !names.some((name) => name.includes(".replaced-")));
            const record = (await installedRecords(ctx)).find((entry) => entry.id === ZIP_ID);
            ctx.expect(samePath(record?.root, root)).toBe(true);
            const listing = (await ctx.app.boards.list()).find((entry) => entry.installed?.id === ZIP_ID);
            ctx.expect(listing.trusted).toBe(false);
        } finally {
            await cleanup(ctx, ZIP_ID, pageId, dir, root);
        }
    }, { requires: ["launch"] }),

    test("US-2544 a failed Git replace from Board Info keeps the existing folder", async (ctx) => {
        const suffix = randomUUID().slice(0, 8);
        const slug = `us2544-git-${suffix}`;
        const id = `us2544-board-${suffix}`;
        const { dir, root } = await createOwnFolder(ctx, id);
        let remote;
        let away;
        let source;
        let pageId;
        try {
            // The catalog clone is partial: it reads the manifest, so the checkout must fetch the other files.
            remote = await createRemote(slug, {
                "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [{ id, path: `boards/${id}` }] }),
                [`boards/${id}/board-manifest.json`]: manifest(id),
                [`boards/${id}/index.html`]: `fixture ${suffix}`,
            }, [`${id}-v1.0.0`]);
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.waitFor((active) => active.app.boards.searchPublished(),
                (entries) => entries.some((entry) => entry.id === id), { timeout: 30000 });
            away = `${remote.bare}.away`;
            await rename(remote.bare, away);

            pageId = await startReplace(ctx, id, dir, source.key);
            await waitForTile(ctx, pageId, id, ["error"]);
            ctx.expect(await readFile(path.join(root, "mine.txt"), "utf8")).toBe(KEPT);
            ctx.expect(await readdir(root)).toEqual(["mine.txt"]);
            ctx.expect(await readdir(dir)).toEqual([id]);
            ctx.expect((await installedRecords(ctx)).some((entry) => entry.id === id)).toBe(false);
        } finally {
            if (away) await rename(away, remote.bare).catch(() => undefined);
            await cleanup(ctx, id, pageId, dir, root);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2544 an existing folder that cannot be moved aside is left as it is", async (ctx) => {
        const { dir, root } = await createOwnFolder(ctx, ZIP_ID);
        let pageId;
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            // The folder itself cannot be renamed or deleted; the files in it still can.
            denyAccess(root, "(DE)");
            denyAccess(dir, "(DC)");
            pageId = await startReplace(ctx, ZIP_ID, dir);
            const tile = await waitForTile(ctx, pageId, ZIP_ID, ["error"]);
            ctx.expect(tile.error).toContain("could not be moved aside");
            ctx.expect(await readFile(path.join(root, "mine.txt"), "utf8")).toBe(KEPT);
            ctx.expect(await readdir(root)).toEqual(["mine.txt"]);
            ctx.expect(await readdir(dir)).toEqual([ZIP_ID]);
        } finally {
            restoreAccess(root);
            restoreAccess(dir);
            await cleanup(ctx, ZIP_ID, pageId, dir, root);
        }
    }, { requires: ["launch", "windows"] }),
];
