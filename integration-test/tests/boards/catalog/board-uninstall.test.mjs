import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    closePublishDialog, configureTestIdentity, createOwnedBoard, makeBoardReady, openBoardInfo, openPublish,
    openRelease, releaseAndWait, submitPublish, typeReleaseVersion, withPublishedBoard,
} from "../../helpers/board-publish.mjs";
import { closeBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import {
    addSourceThroughSettings, createRemote, removeFixture, removeSourceThroughSettings,
} from "../../helpers/git-catalog.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import {
    DIALOG, answer, askUninstall, cleanupBoard, editRecords, installedListing, installedRecord, manifestText,
    installedRecords, recordsFile, waitForNoRecord,
} from "./helpers.mjs";

const ZIP_ID = "us2095-versioned";

function workDir(ctx, label) {
    return ctx.fixture(`boards/catalog-work/us2619-${label}-${randomUUID().slice(0, 8)}`);
}

/** The path as a question shows it, whatever the separators. */
const comparable = (text) => String(text).replaceAll("\\", "/").toLowerCase();

async function installZip(ctx, dir) {
    await ctx.app.boards.checkPublishedUpdates(true);
    await ctx.app.boards.downloadPublished(ZIP_ID, { dir });
    return path.join(dir, ZIP_ID);
}

const setOrigin = (ctx, id, origin) => editRecords(ctx, (records) => records.map((entry) => {
    if (entry.id !== id) return entry;
    const { origin: _old, ...rest } = entry;
    return origin === undefined ? rest : { ...rest, origin };
}));

const exists = (ctx, file) => ctx.app.fs.exists(file);

/** Every file of the folder with its content; empty when the folder is gone. */
async function snapshot(root) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    const names = entries.filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
        .sort();
    return Promise.all(names.map(async (name) => [name, await readFile(path.join(root, name), "utf8")]));
}

export default [
    test("US-2619 a board published from its folder keeps it on uninstall", async (ctx) => {
        await withPublishedBoard(ctx, "us2619-own", {}, async ({ boardId, root, page }) => {
            try {
                await closeBoardPage(ctx, page.id);
                const origin = (await installedRecord(ctx, boardId))?.origin;
                const files = await snapshot(root);

                const question = await askUninstall(ctx, boardId);
                // Press the button that uninstalls, whichever question was asked: the files tell what it did.
                await answer(ctx, question.buttons.includes("Remove") ? "Remove" : "Delete");
                await waitForNoRecord(ctx, boardId);

                const listing = (await ctx.app.boards.list()).find((entry) => comparable(entry.root) === comparable(root));
                ctx.expect({
                    buttons: question.buttons,
                    namesPath: comparable(question.message).includes(comparable(root)),
                    saysStays: question.message.includes("stays"),
                    origin,
                    filesKept: JSON.stringify(await snapshot(root)) === JSON.stringify(files),
                    trusted: Boolean(listing?.trusted),
                }).toEqual({
                    buttons: ["Remove", "Cancel"], namesPath: true, saysStays: true, origin: "published",
                    filesKept: true, trusted: false,
                });
            } finally {
                await ctx.call("dialogs[0].click", ["Cancel"], DIALOG).catch(() => undefined);
            }
        });
    }, { requires: ["launch", "git"] }),

    test("US-2619 release keeps the origin and a released published folder is not taken as an install", async (ctx) => {
        const slug = `us2619-released-${randomUUID().slice(0, 8)}`;
        let root;
        let source;
        let page;
        try {
            // Only files that are published: nothing but the app's own knowledge tells this folder from an install.
            root = await createOwnedBoard(ctx, slug);
            await createRemote(slug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }) });
            await configureTestIdentity(ctx);
            const manifest = JSON.parse(await ctx.app.fs.read(path.join(root, "board-manifest.json")));
            await resetBoardFile(ctx, root, "board-manifest.json",
                `${JSON.stringify({ ...manifest, version: "1.0.0" }, null, 2)}\n`);
            await trustFixtureBoard(ctx, root);
            source = await addSourceThroughSettings(ctx, slug, slug);
            page = await openBoardInfo(ctx, root);
            await openPublish(ctx, slug);
            ctx.expect(await submitPublish(ctx)).toContain("Completed successfully.");
            await closePublishDialog(ctx);
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.0");
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            await closePublishDialog(ctx);
            ctx.expect((await installedRecord(ctx, slug))?.origin).toBe("published");
            await closeBoardPage(ctx, page.id);
            page = undefined;

            await editRecords(ctx, (records) => records.filter((entry) => entry.id !== slug));
            await ctx.app.boards.checkPublishedUpdates(true);
            const files = await snapshot(root);
            let failure = "";
            try { await ctx.app.boards.downloadPublished(slug, { dir: path.dirname(root), sourceKey: source.key }); }
            catch (error) { failure = String(error); }
            ctx.expect(failure).toContain("Target board folder already exists");
            ctx.expect(await snapshot(root)).toEqual(files);
            ctx.expect((await installedRecords(ctx)).some((entry) => entry.id === slug)).toBe(false);
        } finally {
            await ctx.call("dialogs[0].cancel", [], DIALOG).catch(() => undefined);
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            if (root) await rm(root, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2619 a Git record of an older version keeps the folder unless Delete is chosen", async (ctx) => {
        const suffix = randomUUID().slice(0, 8);
        const slug = `us2619-old-${suffix}`;
        const keptId = `us2619-kept-${suffix}`;
        const deletedId = `us2619-deleted-${suffix}`;
        const ids = [keptId, deletedId];
        const dir = workDir(ctx, "old");
        const files = { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: ids.map((id) => ({ id, path: `boards/${id}` })) }) };
        for (const id of ids) {
            files[`boards/${id}/board-manifest.json`] = manifestText(id);
            files[`boards/${id}/index.html`] = "fixture";
        }
        let source;
        try {
            await createRemote(slug, files, ids.map((id) => `${id}-v1.0.0`));
            source = await addSourceThroughSettings(ctx, slug, slug);
            await ctx.app.boards.checkPublishedUpdates(true);
            await ctx.waitFor((active) => active.app.boards.searchPublished(),
                (entries) => ids.every((id) => entries.some((entry) => entry.id === id)), { timeout: 30000 });
            await mkdir(dir, { recursive: true });
            for (const id of ids) await ctx.app.boards.downloadPublished(id, { dir, sourceKey: source.key });
            for (const id of ids) await setOrigin(ctx, id, undefined);

            for (const [id, button, folderStays] of [[keptId, "Uninstall, keep the folder", true], [deletedId, "Uninstall and delete the folder", false]]) {
                const question = await askUninstall(ctx, id);
                ctx.expect(question.buttons).toEqual(["Uninstall, keep the folder", "Uninstall and delete the folder", "Cancel"]);
                ctx.expect(comparable(question.message)).toContain(comparable(path.join(dir, id)));
                await answer(ctx, button);
                await waitForNoRecord(ctx, id);
                ctx.expect(await exists(ctx, path.join(dir, id, "index.html"))).toBe(folderStays);
            }
        } finally {
            for (const id of ids) await cleanupBoard(ctx, id, dir);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2619 a ZIP record of an older version is deleted as before", async (ctx) => {
        const dir = workDir(ctx, "zip");
        try {
            const root = await installZip(ctx, dir);
            ctx.expect((await installedRecord(ctx, ZIP_ID)).origin).toBe("installed");
            await setOrigin(ctx, ZIP_ID, undefined);

            const question = await askUninstall(ctx, ZIP_ID);
            ctx.expect(question.buttons).toEqual(["Delete", "Cancel"]);
            ctx.expect(comparable(question.message)).toContain(comparable(root));
            await answer(ctx, "Delete");
            await waitForNoRecord(ctx, ZIP_ID);
            ctx.expect(await exists(ctx, root)).toBe(false);
        } finally {
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch"] }),

    test("US-2619 a failed record write leaves the published folder and the next try works", async (ctx) => {
        const dir = workDir(ctx, "locked");
        let release;
        try {
            const root = await installZip(ctx, dir);
            await setOrigin(ctx, ZIP_ID, "published");
            release = await lockFile(recordsFile(ctx), "Read");

            // The raw call keeps the runId, to read how the uninstall ended.
            const reply = await ctx._getClient().rawCall("boards.uninstallBoard", [ZIP_ID], { timeout: 60000 });
            const runId = reply._meta?.["persephone/pending"]?.runId;
            ctx.expect(Boolean(runId)).toBe(true);
            const buttons = await ctx.waitFor(
                (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
                (value) => Array.isArray(value) && value.includes("Cancel"), { timeout: 10000 });
            ctx.expect(buttons).toEqual(["Remove", "Cancel"]);
            await answer(ctx, "Remove");
            const done = await ctx._getClient().rawCall("script.result", [runId], { timeout: 60000 });
            ctx.expect(done.isError === true).toBe(true);
            ctx.expect(await exists(ctx, path.join(root, "index.html"))).toBe(true);

            await release();
            release = undefined;
            ctx.expect(Boolean(await installedRecord(ctx, ZIP_ID))).toBe(true);
            await askUninstall(ctx, ZIP_ID);
            await answer(ctx, "Remove");
            await waitForNoRecord(ctx, ZIP_ID);
            ctx.expect(await exists(ctx, path.join(root, "index.html"))).toBe(true);
        } finally {
            await release?.();
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch", "windows"] }),

    test("US-2619 Delete download asks and names the path", async (ctx) => {
        const dir = workDir(ctx, "download");
        const root = path.join(dir, ZIP_ID);
        const index = path.join(root, "index.html");
        let pageId;
        try {
            await mkdir(dir, { recursive: true });
            await ctx.app.boards.checkPublishedUpdates(true);
            const install = ctx.app.boards.installPublished(ZIP_ID, { dir });
            install.then(undefined, () => {}); // resolves only after Register; this test stops before it
            pageId = await ctx.waitFor(
                async (active) => (await active.app.pages.all).find((page) => page.editor === "board-info")?.id ?? null,
                Boolean, { timeout: 15000 });
            await ctx.app.pages.showPage(pageId);
            await ctx.app.window.screen.waitFor({ selector: '[data-name="board-info-download"]' });
            await ctx.call("window.screen.click", ['[data-name="board-info-download"]'], DIALOG);
            await ctx.app.window.screen.waitFor({ selector: '[data-name="board-info-delete"]' });
            await writeFile(index, "edited by the user", "utf8");

            /** Press Delete download; resolves when it has asked, or when it has removed the folder without asking. */
            const press = async () => {
                await ctx.call("window.screen.click", ['[data-name="board-info-delete"]'], DIALOG);
                // Not through `fs.exists`: an app call that meets the open dialog is refused.
                const state = await ctx.waitFor(async (active) => ({
                    buttons: await active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
                    folder: existsSync(index),
                }), (value) => Array.isArray(value.buttons) || !value.folder, { timeout: 10000 });
                ctx.expect({ asked: Array.isArray(state.buttons), folder: state.folder })
                    .toEqual({ asked: true, folder: true });
                const message = await ctx.callText("dialogs[0].message", undefined, DIALOG);
                ctx.expect(comparable(message)).toContain(comparable(root));
                return state.buttons;
            };

            ctx.expect(await press()).toEqual(["Delete", "Cancel"]);
            await answer(ctx, "Cancel");
            ctx.expect(await readFile(index, "utf8")).toBe("edited by the user");

            await setOrigin(ctx, ZIP_ID, "published");
            await installedListing(ctx, ZIP_ID);
            ctx.expect(await press()).toEqual(["Remove", "Cancel"]);
            await answer(ctx, "Remove");
            await waitForNoRecord(ctx, ZIP_ID);
            ctx.expect(await readFile(index, "utf8")).toBe("edited by the user");
        } finally {
            await closeBoardPage(ctx, pageId);
            await cleanupBoard(ctx, ZIP_ID, dir);
        }
    }, { requires: ["launch"] }),
];
