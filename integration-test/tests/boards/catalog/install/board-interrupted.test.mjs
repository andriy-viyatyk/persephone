import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { closeBoardPage, openBoardPage, trustFixtureBoard, untrustBoard } from "../../../helpers/boards.mjs";
import {
    addSourceThroughSettings, createRemote, git, refreshSourceThroughSettings, removeFixture,
    removeSourceThroughSettings,
} from "../../../helpers/git-catalog.mjs";
import { samePath } from "../../../helpers/path-comparison.mjs";
import {
    cleanupBoard, editRecords, installedListing, installedRecord, installedRecords, manifestText,
} from "../helpers.mjs";

const ZIP_ID = "us2095-versioned";

function workDir(ctx, label) {
    return ctx.fixture(`boards/catalog-work/us2619-${label}-${randomUUID().slice(0, 8)}`);
}

const catalogText = (id, boardPath) => JSON.stringify({ schemaVersion: 1, boards: [{ id, path: boardPath }] });

/** A repository with one released board, added as a source. */
async function gitBoardFixture(ctx, label) {
    const suffix = randomUUID().slice(0, 8);
    const slug = `us2619-${label}-${suffix}`;
    const id = `us2619-${label}-board-${suffix}`;
    const remote = await createRemote(slug, {
        "catalog.json": catalogText(id, `boards/${id}`),
        [`boards/${id}/board-manifest.json`]: manifestText(id),
        [`boards/${id}/index.html`]: "release 1.0.0",
        [`boards/${id}/.gitignore`]: "ignored.local\n",
    }, [`${id}-v1.0.0`]);
    const source = await addSourceThroughSettings(ctx, slug, slug);
    await ctx.app.boards.checkPublishedUpdates(true);
    await ctx.waitFor((active) => active.app.boards.searchPublished(),
        (entries) => entries.some((entry) => entry.id === id), { timeout: 30000 });
    return { slug, id, remote, source };
}

async function removeGitBoardFixture(ctx, fixture) {
    if (!fixture) return;
    await removeSourceThroughSettings(ctx, fixture.source.key);
    await removeFixture(fixture.slug);
}

async function openBoardInfo(ctx, root) {
    const page = await openBoardPage(ctx, root);
    await ctx.app.window.screen.click("[data-name=\"board-toolbar-more\"]");
    // Not exact: an available update is named in the menu item too.
    await ctx.app.window.screen.click("text=Board properties");
    await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (value) => value === "board-info");
    return page;
}

/** Every file of the folder with its content. */
async function snapshot(root) {
    const names = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
        .sort();
    return Promise.all(names.map(async (name) => [name, await readFile(path.join(root, name), "utf8")]));
}

async function downloadError(ctx, id, options) {
    try { await ctx.app.boards.downloadPublished(id, options); return ""; } catch (error) { return String(error); }
}

export default [
    test("US-2619 an install without a record is finished by the next install", async (ctx) => {
        const dir = workDir(ctx, "resume");
        let fixture;
        let root;
        try {
            fixture = await gitBoardFixture(ctx, "resume");
            const { id, source } = fixture;
            root = path.join(dir, id);
            await mkdir(dir, { recursive: true });
            await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });
            // Trust left on the path, as a cut-off replace of a trusted folder leaves it.
            await trustFixtureBoard(ctx, root);
            // The window closed after the checkout and before the record.
            await editRecords(ctx, (records) => records.filter((entry) => entry.id !== id));
            const before = (await stat(path.join(root, "index.html"))).mtimeMs;

            const failure = await downloadError(ctx, id, { dir, sourceKey: source.key });
            ctx.expect(failure).toBe("");
            const record = await installedRecord(ctx, id);
            ctx.expect({ origin: record?.origin, version: record?.version, atRoot: samePath(record?.root ?? "", root) })
                .toEqual({ origin: "installed", version: "1.0.0", atRoot: true });
            ctx.expect((await stat(path.join(root, "index.html"))).mtimeMs).toBe(before);
            ctx.expect((await installedListing(ctx, id))?.trusted).toBe(false);
        } finally {
            await untrustBoard(ctx, root);
            if (fixture) await cleanupBoard(ctx, fixture.id, dir);
            await removeGitBoardFixture(ctx, fixture);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2619 guard: a changed or extended folder is not taken over", async (ctx) => {
        const dir = workDir(ctx, "guard");
        let fixture;
        try {
            fixture = await gitBoardFixture(ctx, "guard");
            const { id, source } = fixture;
            const root = path.join(dir, id);
            await mkdir(dir, { recursive: true });
            await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });
            await editRecords(ctx, (records) => records.filter((entry) => entry.id !== id));
            const released = await readFile(path.join(root, "index.html"), "utf8");

            const refused = async () => {
                const before = await snapshot(root);
                ctx.expect(await downloadError(ctx, id, { dir, sourceKey: source.key }))
                    .toContain("Target board folder already exists");
                ctx.expect(await snapshot(root)).toEqual(before);
                ctx.expect((await installedRecords(ctx)).some((entry) => entry.id === id)).toBe(false);
            };

            await writeFile(path.join(root, "index.html"), "edited by the user", "utf8");
            await refused();
            await writeFile(path.join(root, "index.html"), released, "utf8");
            // A file the board's own ignore rules name is still the user's file.
            await writeFile(path.join(root, "ignored.local"), "local data", "utf8");
            await refused();
        } finally {
            if (fixture) await cleanupBoard(ctx, fixture.id, dir);
            await removeGitBoardFixture(ctx, fixture);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2619 a switch whose record was lost follows the moved folder", async (ctx) => {
        const dir = workDir(ctx, "moved");
        let fixture;
        let root;
        let pageId;
        try {
            fixture = await gitBoardFixture(ctx, "moved");
            const { id, source, remote } = fixture;
            root = path.join(dir, id);
            await mkdir(dir, { recursive: true });
            await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });

            // The maintainer moves the board in the repository and releases 1.1.0 from the new folder.
            await mkdir(path.join(remote.work, "packages"), { recursive: true });
            git(["-C", remote.work, "mv", `boards/${id}`, `packages/${id}`]);
            await writeFile(path.join(remote.work, "catalog.json"), catalogText(id, `packages/${id}`), "utf8");
            await writeFile(path.join(remote.work, "packages", id, "board-manifest.json"), manifestText(id, "1.1.0"), "utf8");
            await writeFile(path.join(remote.work, "packages", id, "index.html"), "release 1.1.0", "utf8");
            git(["-C", remote.work, "commit", "-am", "move the board and release 1.1.0"]);
            git(["-C", remote.work, "tag", `${id}-v1.1.0`]);
            git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            await refreshSourceThroughSettings(ctx, source.key);

            const saved = await installedRecords(ctx);
            await ctx.app.boards.installPublished(id, { dir, sourceKey: source.key, version: "1.1.0" });
            ctx.expect(await readFile(path.join(root, "index.html"), "utf8")).toBe("release 1.1.0");
            // The window closed after the files moved and before the record was written.
            await editRecords(ctx, () => saved);

            await trustFixtureBoard(ctx, root);
            pageId = (await openBoardInfo(ctx, root)).id;
            await ctx.waitFor(() => installedRecord(ctx, id), (record) => record?.path === `packages/${id}`,
                { timeout: 30000 }).catch(async (error) => {
                const shown = await ctx.app.window.screen.evaluate("() => document.body.innerText");
                const reason = String(shown).split("\n").filter((line) => /revision|fatal|git/i.test(line)).join(" | ");
                const record = await installedRecord(ctx, id);
                throw new Error(`The record was not repaired: path ${record?.path}, version ${record?.version}. Board Info: ${reason || "(no Git message)"}. ${error.message}`);
            });
            const repaired = await installedRecord(ctx, id);
            ctx.expect({ version: repaired.version, origin: repaired.origin })
                .toEqual({ version: "1.1.0", origin: "installed" });

            await closeBoardPage(ctx, pageId);
            pageId = undefined;
            // Not back to 1.0.0: its tag has no folder at the path the catalog lists now.
            await writeFile(path.join(remote.work, "packages", id, "board-manifest.json"), manifestText(id, "1.2.0"), "utf8");
            await writeFile(path.join(remote.work, "packages", id, "index.html"), "release 1.2.0", "utf8");
            git(["-C", remote.work, "commit", "-am", "release 1.2.0"]);
            git(["-C", remote.work, "tag", `${id}-v1.2.0`]);
            git(["-C", remote.work, "push", "origin", "main", "--tags"]);
            await refreshSourceThroughSettings(ctx, source.key);
            await ctx.app.boards.installPublished(id, { dir, sourceKey: source.key, version: "1.2.0" });
            ctx.expect(await readFile(path.join(root, "index.html"), "utf8")).toBe("release 1.2.0");
            ctx.expect((await installedRecord(ctx, id)).version).toBe("1.2.0");
        } finally {
            await closeBoardPage(ctx, pageId);
            await untrustBoard(ctx, root);
            if (fixture) await cleanupBoard(ctx, fixture.id, dir);
            await removeGitBoardFixture(ctx, fixture);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2619 a version swap cut off between its renames gets its folder back", async (ctx) => {
        const dir = workDir(ctx, "swap");
        const root = path.join(dir, ZIP_ID);
        const swapId = randomUUID();
        const backup = path.join(dir, `.${ZIP_ID}.old-${swapId}`);
        const staging = path.join(dir, `.${ZIP_ID}.staging-${swapId}`);
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.app.boards.downloadPublished(ZIP_ID, { dir });
            const files = await snapshot(root);
            await mkdir(staging);
            await writeFile(path.join(staging, "index.html"), "half installed", "utf8");
            await rename(root, backup);

            const listed = await installedListing(ctx, ZIP_ID);
            ctx.expect({ listed: Boolean(listed), folders: (await readdir(dir)).sort() })
                .toEqual({ listed: true, folders: [ZIP_ID] });
            ctx.expect(await snapshot(root)).toEqual(files);
        } finally {
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch"] }),

    test("US-2619 guard: a leftover backup alone does not restore a deleted board", async (ctx) => {
        const dir = workDir(ctx, "backup");
        const root = path.join(dir, ZIP_ID);
        const backup = path.join(dir, `.${ZIP_ID}.old-${randomUUID()}`);
        try {
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.app.boards.downloadPublished(ZIP_ID, { dir });
            const files = await snapshot(root);
            await rename(root, backup);

            ctx.expect(await installedListing(ctx, ZIP_ID)).toBe(undefined);
            ctx.expect(await installedRecord(ctx, ZIP_ID)).toBe(undefined);
            ctx.expect(await readdir(dir)).toEqual([path.basename(backup)]);
            ctx.expect(await snapshot(backup)).toEqual(files);
        } finally {
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch"] }),
];
