import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isLinux } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import { profileFolder } from "../../helpers/profile-scan.mjs";
import { HOST, withShareStandIn } from "../../helpers/share-stand-in.mjs";
import { closeOwnedPages, content, member, tabDeleted } from "./helpers.mjs";

// US-2605: a watched file or folder is watched again when it comes back.

const WAIT = { timeout: 10000 };
const WAIT_WAITING = { ...WAIT, message: "Expected the watch subscription to wait for the share." };

const normalized = (value) => path.resolve(value).toLowerCase();
const inside = (folder, value) => normalized(value) === normalized(folder)
    || normalized(value).startsWith(normalized(folder) + path.sep);

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2605/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

const summary = (ctx) => ctx.call("main.watchers.summary");
const subscriptions = (ctx) => ctx.call("main.watchers.subscriptions");

/** The subscription of the path, once `predicate` accepts it. */
const waitSubscription = (ctx, target, predicate = () => true, options = WAIT) => ctx.waitFor(
    async () => (await subscriptions(ctx)).find((item) => normalized(item.path) === normalized(target) && predicate(item)),
    Boolean, { message: `Expected a watch subscription of ${path.basename(target)}.`, ...options },
);

/** Nothing of the test folder is watched or waiting any more. */
async function expectReleased(ctx, root, waitingBefore) {
    await ctx.waitFor(async () => {
        const counts = await summary(ctx);
        const watched = [
            ...(await subscriptions(ctx)).map((item) => item.path),
            ...(await ctx.call("main.watchers.watchers")).map((item) => item.root),
        ].filter((value) => inside(root, value));
        return counts.waitingCount === waitingBefore && watched.length === 0;
    }, Boolean, { ...WAIT, message: "Expected no watch or waiting entry below the test folder." });
}

const waitContent = (ctx, id, expected, options = WAIT) => ctx.waitFor(
    () => content(ctx, id), (value) => value === expected,
    { ...options, message: `Expected the page to show ${JSON.stringify(expected)}.` },
);

const waitDeleted = (ctx, id, expected) => ctx.waitFor(
    () => tabDeleted(ctx, id), (value) => value === expected,
    { ...WAIT, message: expected ? "Expected the deleted mark." : "Expected no deleted mark." },
);

async function openText(ctx, file, expected, opened) {
    const { id } = await ctx.app.pages.openFile(file);
    opened.push(id);
    await waitContent(ctx, id, expected);
    return id;
}

/** The new text is shown, the page is not marked deleted and not modified. */
async function expectReloaded(ctx, id, expected, options) {
    await waitContent(ctx, id, expected, options);
    await waitDeleted(ctx, id, false);
    ctx.expect(await ctx.call(member(id, "modified"))).toBe(false);
}

/** `case/dist/report.txt`, opened; `body` gets the page and the file. */
async function withReport(ctx, name, body) {
    const waitingBefore = (await summary(ctx)).waitingCount;
    const root = await folder(ctx, name);
    const dist = path.join(root, "dist");
    const file = path.join(dist, "report.txt");
    await mkdir(dist);
    await writeFile(file, "first text\n");
    const opened = [];
    try {
        const id = await openText(ctx, file, "first text\n", opened);
        await waitSubscription(ctx, file);
        await body({ id, dist, file });
        await closeOwnedPages(ctx, opened);
        await expectReleased(ctx, root, waitingBefore);
    } finally {
        await closeOwnedPages(ctx, opened);
    }
}

async function deleteAndMakeAgain(ctx, id, dist, file) {
    // Opening the file starts `git rev-parse` in this folder; Windows refuses to delete a running program's folder (EBUSY).
    await rm(dist, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    await waitDeleted(ctx, id, true);
    await mkdir(dist);
    await writeFile(file, "new text\n");
    await expectReloaded(ctx, id, "new text\n");
}

/** Rename a folder; Windows can refuse for a moment while the app reads it. */
const moveFolder = (ctx, from, to) => ctx.waitFor(async () => {
    try {
        await rename(from, to);
        return true;
    } catch (error) {
        if (error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY") return false;
        throw error;
    }
}, Boolean, { ...WAIT, message: "Expected the folder to be renamed." });

export default [
    test("watch recovery: a file whose folder is deleted and made again shows the new text", async (ctx) => {
        await withReport(ctx, "case1", async ({ id, dist, file }) => {
            await deleteAndMakeAgain(ctx, id, dist, file);
        });
    }),

    test("watch recovery: a file whose folder is deleted and made again after a change was seen", async (ctx) => {
        await withReport(ctx, "case2", async ({ id, dist, file }) => {
            await writeFile(file, "first change\n");
            await waitContent(ctx, id, "first change\n");
            await deleteAndMakeAgain(ctx, id, dist, file);
        });
    }),

    test("watch recovery: a folder above an open file is moved away and back", async (ctx) => {
        const waitingBefore = (await summary(ctx)).waitingCount;
        const root = await folder(ctx, "case3");
        const sub = path.join(root, "sub");
        const away = path.join(root, "sub-away");
        const file = path.join(sub, "notes.txt");
        await mkdir(sub);
        await writeFile(file, "first text\n");
        const previousPath = await ctx.app.settings.get("script-library.path");
        const opened = [];
        try {
            // The script library is watched recursively for the life of the window.
            await ctx.app.settings.set("script-library.path", root);
            const editor = await ctx.app.pages.addEmptyPage();
            opened.push(editor.id);
            await ctx.app.pages.showPage(editor.id);
            await waitSubscription(ctx, root, (item) => item.recursive);
            const id = await openText(ctx, file, "first text\n", opened);
            await waitSubscription(ctx, file, (item) => normalized(item.servedBy ?? "") === normalized(root));

            const waitPath = (expected) => ctx.waitFor(() => ctx.call(member(id, "filePath")),
                (value) => normalized(value ?? "") === normalized(expected), { ...WAIT, message: `Expected the page to be at ${expected}.` });
            await moveFolder(ctx, sub, away);
            // Linux also names the file inside the moved folder, so the page knows it again and follows it.
            if (isLinux) await waitPath(path.join(away, "notes.txt"));
            else await waitDeleted(ctx, id, true);
            await writeFile(path.join(away, "notes.txt"), "new text\n");
            await moveFolder(ctx, away, sub);
            await waitPath(file);
            await expectReloaded(ctx, id, "new text\n");

            await closeOwnedPages(ctx, opened);
            await ctx.app.settings.set("script-library.path", previousPath ?? "");
            await expectReleased(ctx, root, waitingBefore);
        } finally {
            await closeOwnedPages(ctx, opened);
            await ctx.app.settings.set("script-library.path", previousPath ?? "");
        }
    }),

    test("watch recovery: a themes folder that is made again is watched", async (ctx) => {
        const themes = path.join(await profileFolder(ctx), "data", "themes");
        const themeFile = (id) => path.join(themes, `${id}.theme.json`);
        const listed = () => ctx.script("return app.themes.list().map((theme) => theme.id);");
        const againId = "custom-us2605-again";
        let savedId;
        try {
            savedId = await ctx.script(`return (await app.themes.save(app.themes.fork("persephone"))).id;`);
            const stored = JSON.parse(await readFile(themeFile(savedId), "utf8"));
            // The watch has seen a change of the folder, so its end is not the first thing it reports.
            await ctx.waitFor(async () => (await subscriptions(ctx)).find((item) => item.label === "custom themes"),
                (item) => item && item.batchesSent >= 1 && item.pendingChanges === 0, WAIT);

            await rm(themes, { recursive: true, force: true });
            await ctx.waitFor(listed, (ids) => !ids.includes(savedId),
                { ...WAIT, message: "Expected the deleted theme to leave the list." });
            await mkdir(themes, { recursive: true });
            await writeFile(themeFile(againId), `${JSON.stringify({ ...stored, id: againId, name: "US-2605 again" }, null, 2)}\n`);
            await ctx.waitFor(listed, (ids) => ids.includes(againId),
                { ...WAIT, message: "Expected the theme of the new folder to be listed." });
        } finally {
            for (const id of [againId, savedId]) {
                if (id) await ctx.script(`await app.themes.delete(${JSON.stringify(id)}).catch(() => {}); return true;`);
            }
        }
    }),

    test("watch recovery: a share that goes away is watched again, without a check on the window's thread", async (ctx) => {
        const waitingBefore = (await summary(ctx)).waitingCount;
        const local = await folder(ctx, "share");
        const localFile = path.join(local, "notes.txt");
        await writeFile(localFile, "first text\n");
        const share = `\\\\${HOST}\\share`;
        const file = `${share}\\notes.txt`;
        const opened = [];
        await withShareStandIn(ctx, async (standIn) => {
            const id = await openText(ctx, file, "first text\n", opened);
            await waitSubscription(ctx, file);

            await standIn.setAway(true);
            await waitSubscription(ctx, file, (item) => item.waiting === true, WAIT_WAITING);
            ctx.expect(await tabDeleted(ctx, id)).toBe(false);
            ctx.expect(await ctx.call(member(id, "modified"))).toBe(false);

            await standIn.forget();
            await writeFile(localFile, "new text\n");
            await ctx.waitFor(() => standIn.calls(), (calls) => calls.some((call) => call.startsWith("main promises.stat ")),
                { timeout: 45000, message: "Expected main to check the share again." });
            const awayCalls = await standIn.calls();
            ctx.expect(awayCalls.filter((call) => /^(main|window) \S+Sync /.test(call))).toEqual([]);
            // Nothing starts a program on a share that does not answer (Git does, and the thread waits).
            ctx.expect(awayCalls.filter((call) => / child_process\./.test(call))).toEqual([]);

            await standIn.setAway(false);
            await expectReloaded(ctx, id, "new text\n", { timeout: 45000 });

            // A subscription that waits goes with its page.
            await standIn.setAway(true);
            await waitSubscription(ctx, file, (item) => item.waiting === true, WAIT_WAITING);
            await closeOwnedPages(ctx, opened);
            await expectReleased(ctx, share, waitingBefore);
        }, { mapped: { [share]: local }, cleanUp: () => closeOwnedPages(ctx, opened) });
    }, { requires: ["windows"] }),
];
