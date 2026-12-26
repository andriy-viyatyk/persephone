import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { closePublishDialog, dismissPublishDialog, openPublish, openPush, openRelease, pushAndWait, pushRemoteChange, releaseAndWait, submitPublish, typeReleaseVersion, withLocalBoard, withPublishedBoard, writeRemoteFile } from "../../../helpers/board-publish.mjs";
import { resetBoardFile } from "../../../helpers/boards.mjs";
import { dataPath } from "../../../helpers/catalog-items.mjs";
import { git, readRefs, readStoredResult, repositoryMenuAction } from "../../../helpers/git-catalog.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });
/** Every way of saying that the link step failed; the message must say it once. */
const NOT_LINKED = /could not be (?:linked|completed)/g;

const submitDisabled = async (ctx, button) => {
    // Cancel is disabled while the dialog still works.
    await ctx.waitFor((active) => evaluate(active, "() => document.querySelector('[data-name=\"board-publish-cancel\"]')?.disabled !== true"), Boolean, { dialog: true, timeout: 30000 });
    return evaluate(ctx, `() => document.querySelector('[data-name="board-publish-dialog"] [data-name="${button}"]').disabled`);
};

/**
 * A new tag on the remote whose local ref is locked: the next catalog refresh (which fetches tags) fails,
 * while the fetches before a push (no tags) work. Returns the release function.
 */
async function lockNewTag(board) {
    const tag = `probe-${randomUUID().slice(0, 8)}`;
    git(["--git-dir", board.remote.bare, "tag", tag, "refs/heads/main"]);
    const lock = path.join(board.repo, "refs", "tags", `${tag}.lock`);
    await mkdir(path.dirname(lock), { recursive: true });
    await writeFile(lock, "");
    return () => rm(lock, { force: true });
}

export default [
    test("US-2617 Push works after a failed refresh", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-refresh", {}, async ({ root, remote, source, show }) => {
            const away = `${remote.bare}.away`;
            await rename(remote.bare, away);
            try {
                await ctx.call("boards.checkPublishedUpdates", [true]);
                await ctx.waitFor(() => readStoredResult(ctx, source.key).catch(() => null), (state) => Boolean(state?.lastError), { timeout: 30000 });
            } finally {
                await rename(away, remote.bare);
            }
            await resetBoardFile(ctx, root, "publish.txt", "after a failed refresh\n");
            await openPush(ctx);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(show("refs/heads/main", "publish.txt")).toBe("after a failed refresh");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 Release works with no catalog result", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-noresult", {}, async ({ root, source, repo, show, boardId, reopenBoardInfo, closeBoard }) => {
            await resetBoardFile(ctx, root, "publish.txt", "released without a result\n");
            await closeBoard();
            await ctx.restartApp(() => rm(path.join(path.dirname(repo), "refresh.json"), { force: true }));
            await reopenBoardInfo();
            const stored = await readStoredResult(ctx, source.key).catch(() => undefined);
            ctx.log(`Catalog result before Release: ${stored ? `present, lastError ${stored.lastError ?? "none"}` : "absent"}`);
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.1");
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(show(`refs/tags/${boardId}-v1.0.1`, "publish.txt")).toBe("released without a result");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a push that could not be linked says so once and Push finishes it", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-relink", {}, async (board) => {
            const { root, rev, count, readRecord } = board;
            const before = count();
            const recorded = (await readRecord()).commit;
            await resetBoardFile(ctx, root, "publish.txt", "pushed, not linked\n");
            const unlock = await lockNewTag(board);
            try {
                await openPush(ctx);
                const failed = await pushAndWait(ctx);
                ctx.expect(failed.match(NOT_LINKED)?.length ?? `no "could not be linked" in: ${failed}`).toBe(1);
                ctx.expect(count()).toBe(before + 1);
                ctx.expect((await readRecord()).commit).toBe(recorded);
                await dismissPublishDialog(ctx);
            } finally {
                await unlock();
            }
            const pushed = rev();
            await openPush(ctx);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(rev()).toBe(pushed);
            ctx.expect((await readRecord()).commit).toBe(pushed);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 Publish says once that it could not be linked", async (ctx) => {
        await withLocalBoard(ctx, "us2617-publish", {}, async (board) => {
            const { slug, rev, count, readRecord } = board;
            const unlock = await lockNewTag(board);
            try {
                await openPublish(ctx, slug);
                const failed = await submitPublish(ctx);
                ctx.expect(failed.match(NOT_LINKED)?.length ?? `no "could not be linked" in: ${failed}`).toBe(1);
                await dismissPublishDialog(ctx);
            } finally {
                await unlock();
            }
            await openPublish(ctx, slug);
            ctx.expect(await submitPublish(ctx)).toContain("Completed successfully.");
            ctx.expect(count()).toBe(2);
            ctx.expect((await readRecord()).commit).toBe(rev());
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a retried release on another branch links the tag commit", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-branch", {}, async ({ root, remote, repo, boardId, boardPath, rev, show, tree, readRecord }) => {
            git(["--git-dir", remote.bare, "branch", "next", "main"]);
            await ctx.call("window.screen.click", ['[data-name="board-info-source-branches"]'], { dialog: true });
            const nextRow = "Array.from(document.querySelectorAll('[data-name=\"board-info-source-branch-row\"]')).find((row) => row.firstElementChild.textContent === 'next')";
            await ctx.waitFor((active) => evaluate(active, `() => Boolean(${nextRow})`), Boolean, { dialog: true, timeout: 30000 });
            await evaluate(ctx, `() => ${nextRow}.querySelector('[data-name="board-info-source-branch-switch"]').click()`);
            await ctx.waitFor((active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => ""), (title) => Boolean(title), { dialog: true });
            await ctx.call("dialogs[0].click", ["Yes"], { dialog: true });
            await ctx.waitFor(readRecord, (record) => record?.branch === "next", { timeout: 30000 });

            const tag = `${boardId}-v1.0.1`;
            await resetBoardFile(ctx, root, "publish.txt", "released on next\n");
            const pin = (await readRefs(repo)).find((ref) => ref.startsWith("refs/persephone/installed/"));
            const lock = path.join(repo, `${pin}.lock`);
            await mkdir(path.dirname(lock), { recursive: true });
            // The app removes a lock that nobody holds, so this one is held, and old enough to skip the app's wait for a young
            // ref lock. 0x10000000 is libuv's UV_FS_O_EXLOCK: on Windows the open file cannot be renamed.
            const holder = await open(lock, constants.O_RDWR | constants.O_CREAT | (process.platform === "win32" ? 0x10000000 : 0));
            try {
                await holder.utimes(new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
                await openRelease(ctx);
                await typeReleaseVersion(ctx, "1.0.1");
                ctx.expect(await releaseAndWait(ctx)).toContain("ERROR: ");
                await dismissPublishDialog(ctx);
            } finally {
                await holder.close();
                await rm(lock, { force: true });
            }
            const released = rev(`refs/tags/${tag}^{}`);
            ctx.expect(rev("refs/heads/next")).toBe(released);
            await pushRemoteChange(remote, "somebody else on next",
                (work) => writeRemoteFile(work, `${boardPath}/remote-next.txt`, "from next\n"), "next");

            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.1");
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            const record = await readRecord();
            ctx.expect(record.commit).toBe(released);
            ctx.expect(record.branch).toBe("next");
            await closePublishDialog(ctx);

            await openPush(ctx);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(await readFile(path.join(root, "remote-next.txt"), "utf8")).toContain("from next");
            ctx.expect(await readFile(path.join(root, "publish.txt"), "utf8")).toContain("released on next");
            ctx.expect(show("refs/heads/next", "publish.txt")).toBe("released on next");
            ctx.expect(tree("refs/heads/next")).toContain(`${boardPath}/remote-next.txt`);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 Push and Release finish from a disabled repository", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-disabled", {}, async ({ root, source, page, boardId, rev, show, readRecord }) => {
            const row = `[data-name="repositories-source-${source.key}"]`;
            await ctx.app.pages.showToolsHubPage({ tab: "search" });
            await repositoryMenuAction(ctx, source.key, "Disable");
            const disabled = (active) => active.app.window.screen.evaluate(`() => document.querySelector('${row}')?.dataset.disabled`);
            await ctx.waitFor(disabled, (value) => value === "true");
            await ctx.app.pages.showPage(page.id);

            await resetBoardFile(ctx, root, "publish.txt", "pushed while disabled\n");
            await openPush(ctx);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect((await readRecord()).commit).toBe(rev());
            await closePublishDialog(ctx);

            await resetBoardFile(ctx, root, "publish.txt", "released while disabled\n");
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.1");
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect((await readRecord()).commit).toBe(rev(`refs/tags/${boardId}-v1.0.1^{}`));
            ctx.expect(show("refs/heads/main", "publish.txt")).toBe("released while disabled");
            await closePublishDialog(ctx);

            await ctx.app.pages.showToolsHubPage({ tab: "search" });
            // The relink stored a result of the disabled repository; no card of the board (its manifest name) may come from it.
            const names = () => ctx.app.window.screen.evaluate("() => Array.from(document.querySelectorAll('[data-type=\"board-card\"] [data-part=\"title\"]'), (title) => title.textContent)");
            await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-part=\"search-body\"]'))"), Boolean);
            ctx.expect(await ctx.waitFor(disabled, Boolean)).toBe("true");
            ctx.expect(await names()).not.toContain("Foreign Tree Test Board");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a board removed from the catalog is not pushed", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-removed", {}, async ({ root, remote, rev }) => {
            const tip = await pushRemoteChange(remote, "remove the board",
                (work) => writeRemoteFile(work, "catalog.json", JSON.stringify({ schemaVersion: 1, boards: [] })));
            await resetBoardFile(ctx, root, "publish.txt", "must not be pushed\n");
            await openPush(ctx);
            const failed = await pushAndWait(ctx);
            ctx.expect(rev()).toBe(tip);
            ctx.expect(failed).toContain("no longer lists this board");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a board that its repository moved is not pushed or released", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-moved", {}, async ({ root, remote, boardId, boardPath, rev, tags }) => {
            const moved = `moved/${boardId}`;
            const tip = await pushRemoteChange(remote, "move the board", async (work) => {
                await mkdir(path.join(work, "moved"), { recursive: true });
                await rename(path.join(work, boardPath), path.join(work, moved));
                await writeRemoteFile(work, "catalog.json", JSON.stringify({ schemaVersion: 1, boards: [{ id: boardId, path: moved }] }));
            });
            await resetBoardFile(ctx, root, "publish.txt", "must not be pushed\n");
            for (const open of [openPush, openRelease]) {
                await open(ctx);
                const shown = await evaluate(ctx, "() => document.querySelector('[data-name=\"board-publish-error\"]')?.textContent ?? ''");
                ctx.expect(shown).toContain(`now keeps this item in ${moved}`);
                await dismissPublishDialog(ctx);
            }
            ctx.expect(rev()).toBe(tip);
            ctx.expect(tags()).toEqual([]);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a release whose record cannot be written finishes on Release again", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-record", {}, async ({ root, boardId, rev, count, tags, readRecord }) => {
            const tag = `${boardId}-v1.0.1`;
            const before = count();
            await resetBoardFile(ctx, root, "publish.txt", "released, not recorded\n");
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.1");
            const unlock = await lockFile(path.join(dataPath(ctx), "installedBoards.json"), "Read");
            try {
                const failed = await releaseAndWait(ctx);
                ctx.expect(failed).toContain("installed board list could not be updated");
                await dismissPublishDialog(ctx);
            } finally {
                await unlock();
            }
            const released = rev(`refs/tags/${tag}^{}`);
            await openRelease(ctx);
            // Nothing is typed: the dialog suggests the version that finishes the release.
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(tags()).toEqual([tag]);
            ctx.expect(count()).toBe(before + 1);
            const record = await readRecord();
            ctx.expect(record.commit).toBe(released);
            ctx.expect(record.version).toBe("1.0.1");
        });
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2617 a release whose manifest cannot be written finishes on Release again", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-manifest", {}, async ({ root, boardId, rev, count, tags, readRecord }) => {
            const tag = `${boardId}-v1.0.1`;
            const before = count();
            const file = path.join(root, "board-manifest.json");
            const mode = (await stat(file)).mode;
            await resetBoardFile(ctx, root, "publish.txt", "released, manifest locked\n");
            try {
                await chmod(file, 0o444);
                await openRelease(ctx);
                await typeReleaseVersion(ctx, "1.0.1");
                const failed = await releaseAndWait(ctx);
                ctx.expect(failed).toContain("could not be linked");
                await dismissPublishDialog(ctx);
            } finally {
                await chmod(file, mode);
            }
            const released = rev(`refs/tags/${tag}^{}`);
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.1");
            ctx.expect(await releaseAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(tags()).toEqual([tag]);
            ctx.expect(count()).toBe(before + 1);
            ctx.expect((await readRecord()).commit).toBe(released);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a pull-request release whose manifest cannot be written pushes one branch", async (ctx) => {
        await withPublishedBoard(ctx, "us2617-pr", {}, async ({ root, remote, rev }) => {
            const tip = rev();
            const file = path.join(root, "board-manifest.json");
            const mode = (await stat(file)).mode;
            try {
                await openRelease(ctx);
                await ctx.call("window.screen.click", ['[data-name="board-publish-pull-request"]'], { dialog: true });
                await ctx.waitFor((active) => evaluate(active, "() => { const box = document.querySelector('[data-name=\"board-publish-pull-request\"]'); return (box.matches('[data-checked]') ? box : box.querySelector('[data-checked]'))?.dataset.checked; }"), (value) => value === "true", { dialog: true, timeout: 5000 });
                await typeReleaseVersion(ctx, "1.0.1");
                await chmod(file, 0o444);
                const result = await releaseAndWait(ctx);
                ctx.expect(result.startsWith("ERROR: ") ? result : "outcome").toBe("outcome");
                const dialog = await evaluate(ctx, "() => document.querySelector('[data-name=\"board-publish-dialog\"]').textContent");
                ctx.expect(dialog).toContain("manifest version was not updated");
                ctx.expect(await submitDisabled(ctx, "board-info-release")).toBe(true);
                const branches = git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)", "refs/heads/persephone"]).split(/\r?\n/).filter(Boolean);
                ctx.expect(branches.length).toBe(1);
                ctx.expect(rev()).toBe(tip);
            } finally {
                await chmod(file, mode);
            }
        });
    }, { requires: ["launch", "git"] }),
];
