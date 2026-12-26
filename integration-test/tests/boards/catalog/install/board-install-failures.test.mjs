import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { closeBoardPage } from "../../../helpers/boards.mjs";
import { denyAccess, restoreAccess } from "../../../helpers/deny-access.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";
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
} from "../../../helpers/git-catalog.mjs";
import { PERMISSIONS, installedListing, installedRecord, uninstall } from "../helpers.mjs";

const ZIP_ID = "us2095-versioned";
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

/** Cleanup only: never hides the test result. */
async function cleanupBoard(ctx, id, dir) {
    try { if (await installedListing(ctx, id)) await uninstall(ctx, id); } catch { /* best-effort */ }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

// US-2615: a repository with one board released as 1.0.0, added as a source.
async function releasedBoard(ctx, label, files = {}) {
    const slug = `us2615-${label}-${randomUUID().slice(0, 8)}`;
    const id = `${slug}-board`;
    const remote = await createRemote(slug, { "catalog.json": catalogText([id]), ...boardFiles(id),
        ...Object.fromEntries(Object.entries(files).map(([name, content]) => [`boards/${id}/${name}`, content])) }, [`${id}-v1.0.0`]);
    const source = await addSourceThroughSettings(ctx, slug, slug);
    await ctx.app.boards.checkPublishedUpdates(true);
    await ctx.waitFor((active) => active.app.boards.searchPublished(),
        (entries) => entries.some((entry) => entry.id === id), { timeout: 30000 });
    return { slug, id, remote, source };
}

/** Release 1.1.0 of the board with `files` changed (`null` removes one), and refresh. */
async function releaseNext(ctx, board, files) {
    const folder = path.join(board.remote.work, "boards", board.id);
    const manifest = boardFiles(board.id)[`boards/${board.id}/board-manifest.json`].replace('"1.0.0"', '"1.1.0"');
    for (const [relative, content] of Object.entries({ "board-manifest.json": manifest, ...files })) {
        const target = path.join(folder, relative);
        if (content === null) { await rm(target, { force: true }); continue; }
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
    }
    git(["-C", board.remote.work, "add", "--all"]);
    git(["-C", board.remote.work, "commit", "-m", "board 1.1.0"]);
    git(["-C", board.remote.work, "tag", `${board.id}-v1.1.0`]);
    git(["-C", board.remote.work, "push", "origin", "main", `${board.id}-v1.1.0`]);
    await refreshSourceThroughSettings(ctx, board.source.key);
}

async function removeBoardSource(ctx, board) {
    if (!board) return;
    await removeSourceThroughSettings(ctx, board.source.key);
    await removeFixture(board.slug);
}

const textOf = async (file) => (await readFile(file, "utf8").catch(() => null))?.replaceAll("\r\n", "\n") ?? null;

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

    test("US-2615 a version switch that cannot write one file is taken back", async (ctx) => {
        const dir = ctx.fixture(`boards/catalog-work/us2615-switch-${randomUUID().slice(0, 8)}`);
        let board;
        let releaseLock;
        try {
            board = await releasedBoard(ctx, "switch", { "held.txt": "held 1\n", "removed.txt": "removed 1\n" });
            const { id, source } = board;
            const root = path.join(dir, id);
            const file = (name) => textOf(path.join(root, name));
            await mkdir(dir, { recursive: true });
            await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });
            await releaseNext(ctx, board, { "index.html": "release 1.1.0", "held.txt": "held 2\n", "removed.txt": null,
                "added.txt": "added 2\n", "more/added.txt": "added 2\n" });
            await writeFile(path.join(root, "local.txt"), "my own file\n", "utf8");
            const switchVersion = async () => {
                try { return await ctx.app.boards.installPublished(id, { dir, sourceKey: source.key, version: "1.1.0" }) === root ? "ok" : "refused"; }
                catch (error) { return String(error); }
            };

            releaseLock = await lockFile(path.join(root, "held.txt"), "Read");
            const first = await switchVersion();
            await releaseLock();
            releaseLock = undefined;
            ctx.expect(first === "ok").toBe(false);
            const after = {
                index: await file("index.html"), held: await file("held.txt"), removed: await file("removed.txt"),
                added: await file("added.txt"), nested: await file("more/added.txt"), local: await file("local.txt"),
                version: (await installedRecord(ctx, id)).version,
            };
            const second = await switchVersion();
            ctx.expect({ ...after, second }).toEqual({
                index: "fixture", held: "held 1\n", removed: "removed 1\n",
                added: null, nested: null, local: "my own file\n", version: "1.0.0", second: "ok",
            });
            ctx.expect(await file("held.txt")).toBe("held 2\n");
            ctx.expect(await file("local.txt")).toBe("my own file\n");
        } finally {
            await releaseLock?.();
            // The error toast of the failed switch would cover buttons of later tests.
            await ctx.call("window.screen.evaluate", ["() => document.querySelectorAll('[data-type=\"notification\"] [data-part=\"close\"] [data-type=\"icon-button\"]').forEach((button) => button.click())"], { dialog: true }).catch(() => undefined);
            if (board) await cleanupBoard(ctx, board.id, dir);
            await removeBoardSource(ctx, board);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2615 a board installs into a folder with missing parents", async (ctx) => {
        // None of `work`, `a` and `b` exists.
        const work = ctx.fixture(`boards/catalog-work/us2615-parents-${randomUUID().slice(0, 8)}`);
        const dir = path.join(work, "a", "b");
        let board;
        try {
            board = await releasedBoard(ctx, "parents");
            const root = path.join(dir, board.id);
            let failure = "";
            try { await ctx.app.boards.downloadPublished(board.id, { dir, sourceKey: board.source.key }); }
            catch (error) { failure = String(error); }
            ctx.expect(failure).toBe("");
            ctx.expect(await textOf(path.join(root, "index.html"))).toBe("fixture");
            ctx.expect((await installedRecord(ctx, board.id)).version).toBe("1.0.0");
        } finally {
            if (board) await cleanupBoard(ctx, board.id, work);
            await removeBoardSource(ctx, board);
        }
    }, { requires: ["git"] }),

    test("US-2615 a board install into an empty existing folder still works", async (ctx) => {
        const dir = ctx.fixture(`boards/catalog-work/us2615-empty-${randomUUID().slice(0, 8)}`);
        let board;
        let pageId;
        try {
            board = await releasedBoard(ctx, "empty");
            const { id, source } = board;
            const root = path.join(dir, id);
            await mkdir(root, { recursive: true });
            // The script members refuse an existing folder; Board Info asks and then installs there.
            ctx.app.boards.installPublished(id, { dir, sourceKey: source.key }).then(undefined, () => {}); // resolves only after Register
            pageId = await ctx.waitFor(async (active) => (await active.app.pages.all).find((page) => page.editor === "board-info")?.id ?? null,
                Boolean, { timeout: 15000 });
            await ctx.app.pages.showPage(pageId);
            await ctx.waitFor("pages.activePage.id", (value) => value === pageId, { timeout: 10000 });
            await ctx.app.window.screen.waitFor({ selector: '[data-name="board-info-download"]' });
            await ctx.call("window.screen.click", ['[data-name="board-info-download"]'], { dialog: true });
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title === "Folder already exists", { timeout: 15000, dialog: true });
            await ctx.call("dialogs[0].click", ["Delete & continue"], { dialog: true });
            await ctx.waitFor(() => installedRecord(ctx, id).catch(() => undefined), Boolean, { timeout: 30000 });
            ctx.expect(await textOf(path.join(root, "index.html"))).toBe("fixture");
            ctx.expect((await installedRecord(ctx, id)).version).toBe("1.0.0");
        } finally {
            try { await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true }); } catch { /* no dialog is open */ }
            await closeBoardPage(ctx, pageId);
            if (board) await cleanupBoard(ctx, board.id, dir);
            await removeBoardSource(ctx, board);
        }
    }, { requires: ["git"] }),
];
