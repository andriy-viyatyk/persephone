import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { denyAccess, restoreAccess } from "../../helpers/deny-access.mjs";
import {
    addSourceThroughSettings,
    createRemote,
    git,
    readStoredResult,
    refreshSourceThroughSettings,
    removeFixture,
    removeSourceThroughSettings,
    repoPathFor,
    waitForSourceRow,
} from "../../helpers/git-catalog.mjs";

const ZIP_ID = "us2095-versioned";
const PERMISSIONS = Object.fromEntries(["execute", "service", "fileSystem", "openExternal", "appScripting",
    "network", "clipboardRead", "camera", "microphone", "computerAudio", "geolocation", "notifications", "themes"]
    .map((name) => [name, false]));

function boardFiles(id) {
    return {
        [`boards/${id}/board-manifest.json`]: JSON.stringify({
            schemaVersion: 1, id, name: id, version: "1.0.0", minBridgeVersion: "1.30.0", permissions: PERMISSIONS,
        }, null, 2),
        [`boards/${id}/index.html`]: "fixture",
    };
}

function catalogText(ids) {
    return JSON.stringify({ schemaVersion: 1, boards: ids.map((id) => ({ id, path: `boards/${id}` })) });
}

async function installedRecord(ctx, id) {
    const file = path.join(path.dirname(ctx.fixture(".")), "data", "installedBoards.json");
    return JSON.parse(await readFile(file, "utf8")).find((entry) => entry.id === id);
}

async function installedListing(ctx, id) {
    return (await ctx.app.boards.list()).find((entry) => entry.installed?.id === id);
}

async function uninstall(ctx, id) {
    const reply = await ctx.call("boards.uninstallBoard", [id], { dialog: true });
    ctx.expect(reply?.pending).toBe(true);
    await ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => null),
        (buttons) => Array.isArray(buttons) && buttons.includes("Delete"),
        { timeout: 10000 },
    );
    await ctx.call("dialogs[0].click", ["Delete"], { dialog: true });
    await ctx.waitFor((active) => active.app.boards.list(),
        (boards) => !boards.some((board) => board.installed?.id === id), { timeout: 10000 });
}

/** Cleanup only: never hides the test result. */
async function cleanupBoard(ctx, id, dir) {
    try { if (await installedListing(ctx, id)) await uninstall(ctx, id); } catch { /* best-effort */ }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

export default [
    test("a Git board removed from its catalog can still be uninstalled and renamed", async (ctx) => {
        const suffix = randomUUID().slice(0, 8);
        const slug = `us2475-removed-${suffix}`;
        const renamedId = `us2475-rename-${suffix}`;
        const removedId = `us2475-uninstall-${suffix}`;
        const ids = [renamedId, removedId];
        const dir = ctx.fixture(`boards/catalog-work/${slug}`);
        const renamedRoot = path.join(dir, renamedId);
        const removedRoot = path.join(dir, removedId);
        const remote = await createRemote(slug,
            { "catalog.json": catalogText(ids), ...boardFiles(renamedId), ...boardFiles(removedId) },
            ids.map((id) => `${id}-v1.0.0`));
        let source;
        try {
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.waitFor((active) => active.app.boards.searchPublished(),
                (entries) => ids.every((id) => entries.some((entry) => entry.id === id)), { timeout: 30000 });
            await mkdir(dir, { recursive: true });
            for (const id of ids) await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });

            await writeFile(path.join(remote.work, "catalog.json"), catalogText([]), "utf8");
            git(["-C", remote.work, "commit", "-am", "remove the boards from the catalog"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            await refreshSourceThroughSettings(ctx, source.key);

            await uninstall(ctx, removedId);
            ctx.expect(await ctx.app.fs.exists(removedRoot)).toBe(false);

            const newRoot = await ctx.app.boards.renameBoard(renamedRoot, "renamed");
            ctx.expect(await ctx.app.fs.exists(renamedRoot)).toBe(false);
            ctx.expect(await ctx.app.fs.exists(path.join(newRoot, "index.html"))).toBe(true);
            ctx.expect((await installedListing(ctx, renamedId))?.root).toBe(newRoot);
            const record = await installedRecord(ctx, renamedId);
            ctx.expect({ root: record.root, path: record.path }).toEqual({ root: newRoot, path: `boards/${renamedId}` });

            await uninstall(ctx, renamedId);
            ctx.expect(await ctx.app.fs.exists(newRoot)).toBe(false);
        } finally {
            for (const id of ids) await cleanupBoard(ctx, id, dir);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("one unwritable or damaged catalog cache does not hide the other repositories", async (ctx) => {
        const suffix = randomUUID().slice(0, 8);
        const damagedSlug = `us2475-damaged-${suffix}`;
        const otherSlug = `us2475-other-${suffix}`;
        await createRemote(damagedSlug, { "catalog.json": catalogText([]) });
        await createRemote(otherSlug, { "catalog.json": catalogText([]) });
        let damaged;
        let other;
        let resultFile;
        try {
            damaged = await addSourceThroughSettings(ctx, damagedSlug, damagedSlug);
            await waitForSourceRow(ctx, damaged.key);
            resultFile = path.join(path.dirname(repoPathFor(ctx, damaged.key)), "refresh.json");
            const stored = await readStoredResult(ctx, damaged.key);
            const at = new Date().toISOString();

            // An error without a code makes the next read rewrite the file; read-only makes that write fail.
            await writeFile(resultFile, JSON.stringify({ ...stored, lastError: { at, message: "fixture failure" } }), "utf8");
            await chmod(resultFile, 0o444);
            other = await addSourceThroughSettings(ctx, otherSlug, otherSlug);
            await waitForSourceRow(ctx, other.key);
            await waitForSourceRow(ctx, damaged.key);
            await chmod(resultFile, 0o666);

            // An error code of a newer version, then broken JSON: Refresh writes a good file again.
            for (const content of [JSON.stringify({ ...stored, lastError: { at, message: "x", code: "from-a-newer-version" } }), "{"]) {
                await writeFile(resultFile, content, "utf8");
                const state = await refreshSourceThroughSettings(ctx, damaged.key);
                ctx.expect(state.lastError).toBe(undefined);
                await waitForSourceRow(ctx, damaged.key);
            }
        } finally {
            if (resultFile) await chmod(resultFile, 0o666).catch(() => undefined);
            if (other) await removeSourceThroughSettings(ctx, other.key);
            if (damaged) await removeSourceThroughSettings(ctx, damaged.key);
            await removeFixture(damagedSlug);
            await removeFixture(otherSlug);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("a ZIP install that fails while extracting leaves no folder and the next try works", async (ctx) => {
        const dir = ctx.fixture("boards/catalog-work/us2475-zip-partial");
        const root = path.join(dir, ZIP_ID);
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await mkdir(dir, { recursive: true });
            // Folders created below `dir` refuse new files; `dir` itself does not.
            denyAccess(dir, "(CI)(IO)(WD)");
            let failed = false;
            try { await ctx.app.boards.downloadPublished(ZIP_ID, { dir }); } catch { failed = true; }
            ctx.expect(failed).toBe(true);
            ctx.expect(await readdir(dir)).toEqual([]);

            restoreAccess(dir);
            ctx.expect(await ctx.app.boards.downloadPublished(ZIP_ID, { dir })).toBe(root);
            ctx.expect(await ctx.callText("fs.read", [`${root}/index.html`])).toContain("US-2095 marker: v1.1.0");
        } finally {
            restoreAccess(dir);
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch", "windows"] }),

    test("a ZIP update whose backup cannot be deleted still records the new version", async (ctx) => {
        const dir = ctx.fixture("boards/catalog-work/us2475-backup-locked");
        const root = path.join(dir, ZIP_ID);
        const backups = async () => (await readdir(dir).catch(() => []))
            .filter((name) => name.startsWith(`.${ZIP_ID}.old-`))
            .map((name) => path.join(dir, name));
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.app.boards.downloadPublished(ZIP_ID, { dir });
            await mkdir(path.join(root, "locked"));
            await writeFile(path.join(root, "locked", "keep.txt"), "cannot be deleted", "utf8");
            // The board folder can still be renamed, but this one file in it cannot be deleted.
            denyAccess(path.join(root, "locked"), "(DC)");
            denyAccess(path.join(root, "locked", "keep.txt"), "(DE)");

            ctx.expect(await ctx.app.boards.downloadPublished(ZIP_ID, { dir, version: "1.0.0" })).toBe(root);
            ctx.expect(await ctx.callText("fs.read", [`${root}/index.html`])).toContain("US-2095 marker: v1.0.0");
            ctx.expect((await installedListing(ctx, ZIP_ID)).installed.version).toBe("1.0.0");
        } finally {
            for (const folder of [root, ...await backups()]) {
                restoreAccess(path.join(folder, "locked"));
                restoreAccess(path.join(folder, "locked", "keep.txt"));
            }
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch", "windows"] }),

    test("an installed board stays recorded while its parent folder is missing", async (ctx) => {
        const dir = ctx.fixture("boards/catalog-work/us2475-missing-parent");
        const drive = path.join(dir, "drive");
        const away = path.join(dir, "drive-away");
        const root = path.join(drive, ZIP_ID);
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.app.boards.downloadPublished(ZIP_ID, { dir: drive });
            // Stands for a drive that is not connected: the whole parent folder is gone.
            await rename(drive, away);
            ctx.expect((await installedListing(ctx, ZIP_ID))?.root).toBe(root);
            await rename(away, drive);
            ctx.expect((await installedListing(ctx, ZIP_ID))?.installed.version).toBe("1.1.0");
        } finally {
            await rename(away, drive).catch(() => undefined);
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch"] }),
];
