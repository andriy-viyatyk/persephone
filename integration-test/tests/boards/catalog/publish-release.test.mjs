import { randomUUID } from "node:crypto";
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closePublishDialog, configureTestIdentity, createOwnedBoard, makeBoardReady, openBoardInfo, openPublish, openRelease, openPush, pushAndWait, readChangedRows, releaseAndWait, ROWS, submitPublish, typeReleaseVersion, waitForPublishMessage, waitForPublishReady, withPublishedBoard } from "../../helpers/board-publish.mjs";
import { closeBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { addSourceThroughSettings, createRemote, git, readPublishReview, removeFixture, removeSourceThroughSettings, sourceKeyFor, sourceUrl, togglePublishFile } from "../../helpers/git-catalog.mjs";

export default [
    test("Board Info publish and release preserve catalog behavior", async (ctx) => {
        const slug = `us2421-board-${randomUUID()}`;
        const fixtureSlug = slug;
        const root = await createOwnedBoard(ctx, slug);
        const boardId = path.basename(root);
        const boardPath = `boards/${boardId}`;
        const releaseTag = `${boardId}-v1.0.0`;
        const remote = await createRemote(fixtureSlug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }) });
        let source;
        let page;
        try {
            await configureTestIdentity(ctx);
            await makeBoardReady(ctx, root);
            await trustFixtureBoard(ctx, root);
            source = await addSourceThroughSettings(ctx, slug, slug);
            page = await openBoardInfo(ctx, root);

            await openPublish(ctx, slug);
            const review = await readPublishReview(ctx, ROWS);
            ctx.expect(review.some((file) => file.path === "board-manifest.json" && file.checked)).toBe(true);
            ctx.expect(review.some((file) => file.path === ".ENV" && !file.checked)).toBe(true);
            const untouched = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
            await togglePublishFile(ctx, ROWS, ".ENV");
            ctx.expect(await submitPublish(ctx)).toContain("never published");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(untouched);
            await closePublishDialog(ctx);
            await openPublish(ctx, slug);
            const published = await submitPublish(ctx);
            ctx.expect(published).toContain("Completed successfully.");
            const refsAfterPublish = git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)"]).split(/\r?\n/).filter(Boolean);
            ctx.expect(refsAfterPublish).toContain("refs/heads/main");
            ctx.expect(refsAfterPublish.some((ref) => ref.startsWith("refs/tags/"))).toBe(false);
            const publishedTree = git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", "refs/heads/main"]);
            ctx.expect(publishedTree).toContain(`${boardPath}/board-manifest.json`);
            ctx.expect(publishedTree).toContain(`${boardPath}/publish.txt`);
            ctx.expect(publishedTree).not.toMatch(/\/\.env/i);
            ctx.expect(publishedTree).not.toContain("notes.LOG");
            ctx.expect(publishedTree).not.toContain("Data/private.txt");
            // The board is now catalog-installed: Board Info offers Push and Release, no second Publish.
            await closePublishDialog(ctx);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "publish.txt"))).toBe(true);
            ctx.expect(await ctx.app.fs.exists(path.join(root, ".ENV"))).toBe(true);
            const afterPublish = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
            ctx.expect(git(["--git-dir", remote.bare, "rev-list", "--count", "refs/heads/main"])).toBe("2");

            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, "README.md"), "disjoint remote edit\n", "utf8");
            git(["-C", remote.work, "add", "README.md"]);
            git(["-C", remote.work, "commit", "-m", "disjoint remote edit"]);
            git(["-C", remote.work, "push", "origin", "main"]);

            await openRelease(ctx);
            await togglePublishFile(ctx, ROWS, ".ENV");
            await typeReleaseVersion(ctx, "1.0.0");
            ctx.expect(await releaseAndWait(ctx)).toContain("never published");
            ctx.expect(git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)", "refs/tags"])).toBe("");
            await closePublishDialog(ctx);
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.0");
            const released = await releaseAndWait(ctx);
            ctx.expect(released).toContain("Completed successfully.");
            const releaseRefs = git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)"]).split(/\r?\n/).filter(Boolean);
            ctx.expect(releaseRefs).toContain(`refs/tags/${releaseTag}`);
            ctx.expect(git(["--git-dir", remote.bare, "cat-file", "-t", `refs/tags/${releaseTag}`])).toBe("tag");
            const releaseCommit = git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${releaseTag}^{}`]).trim();
            ctx.expect(releaseCommit).not.toBe(afterPublish);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(releaseCommit);
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${releaseTag}:${boardPath}/board-manifest.json`])).toContain('"version": "1.0.0"');
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${releaseTag}:README.md`])).toContain("disjoint remote edit");
            ctx.expect(git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", `refs/tags/${releaseTag}`])).not.toMatch(/\/\.env/i);
            await closePublishDialog(ctx);
            ctx.expect(await ctx.app.fs.exists(path.join(root, "publish.txt"))).toBe(true);

            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.0");
            const retried = await releaseAndWait(ctx);
            ctx.expect(retried).toContain("Completed successfully.");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${releaseTag}^{}`]).trim()).toBe(releaseCommit);

            await closePublishDialog(ctx);
            await resetBoardFile(ctx, root, "publish.txt", "changed after release\n");
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.0");
            await ctx.call("window.screen.click", ['[data-name="board-publish-dialog"] [data-name="board-info-release"]'], { dialog: true });
            const refused = await waitForPublishMessage(ctx, '[data-name="board-publish-error"]');
            ctx.expect(refused).toContain("already has a tag pointing to different content");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(releaseCommit);
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", `refs/tags/${releaseTag}^{}`]).trim()).toBe(releaseCommit);
            ctx.expect(source.key).toBe(sourceKeyFor(sourceUrl(slug)));
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => undefined);
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(fixtureSlug);
            await rm(root, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("Board Info refuses a catalog that already lists the board id at another path", async (ctx) => {
        const slug = `us2421-id-conflict-${randomUUID()}`;
        const root = await createOwnedBoard(ctx, slug);
        const boardId = path.basename(root);
        const catalog = JSON.stringify({ schemaVersion: 1, boards: [{ id: boardId, path: `boards/other/${boardId}` }] });
        const remote = await createRemote(slug, { "catalog.json": catalog });
        let source;
        let page;
        try {
            await configureTestIdentity(ctx);
            await makeBoardReady(ctx, root);
            await trustFixtureBoard(ctx, root);
            source = await addSourceThroughSettings(ctx, slug, slug);
            page = await openBoardInfo(ctx, root);
            const before = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
            await openPublish(ctx, slug);
            await ctx.call("window.screen.click", ['[data-name="board-publish-dialog"] [data-name="board-info-publish"]'], { dialog: true });
            const failure = await waitForPublishMessage(ctx, '[data-name="board-publish-error"]');
            ctx.expect(failure).toContain("This board id is already used in the catalog.");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(before);
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => undefined);
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(root, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("Board Info refuses an overlapping remote folder edit before release", async (ctx) => {
        const slug = `us2421-overlap-${randomUUID()}`;
        const root = await createOwnedBoard(ctx, slug);
        const boardId = path.basename(root);
        const boardPath = `boards/${boardId}`;
        const releaseTag = `${boardId}-v1.0.0`;
        const remote = await createRemote(slug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }) });
        let source;
        let page;
        try {
            await configureTestIdentity(ctx);
            await makeBoardReady(ctx, root);
            await trustFixtureBoard(ctx, root);
            source = await addSourceThroughSettings(ctx, slug, slug);
            page = await openBoardInfo(ctx, root);
            await openPublish(ctx, slug);
            const published = await submitPublish(ctx);
            ctx.expect(published).toContain("Completed successfully.");
            const original = git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"]);
            await closePublishDialog(ctx);
            await resetBoardFile(ctx, root, "publish.txt", "local overlapping edit\n");
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, boardPath, "publish.txt"), "remote overlapping edit\n", "utf8");
            git(["-C", remote.work, "add", `${boardPath}/publish.txt`]);
            git(["-C", remote.work, "commit", "-m", "overlapping remote edit"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            await openRelease(ctx);
            await typeReleaseVersion(ctx, "1.0.0");
            await ctx.call("window.screen.click", ['[data-name="board-publish-dialog"] [data-name="board-info-release"]'], { dialog: true });
            const conflict = await waitForPublishMessage(ctx, '[data-name="board-publish-outcome"]');
            ctx.expect(conflict).toContain("Conflict.");
            ctx.expect(conflict).toContain("publish.txt");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).not.toBe(original);
            const refs = git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname)"]).split(/\r?\n/).filter(Boolean);
            ctx.expect(refs).not.toContain(`refs/tags/${releaseTag}`);
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => undefined);
            await closeBoardPage(ctx, page?.id);
            await untrustBoard(ctx, root);
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(slug);
            await rm(root, { recursive: true, force: true });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2616 Push shows changed, deleted and kept files", async (ctx) => {
        const files = { "obsolete.txt": "old fixture\n", "versions-manifest.json": "{ \"versions\": [] }\n" };
        await withPublishedBoard(ctx, "us2616-changed", { files }, async ({ root, repo, tree, show }) => {
            ctx.expect(tree()).toContain(`boards/${path.basename(root)}/versions-manifest.json`);
            // The state a ZIP adoption leaves: the file is absent and its index entry is marked skip-worktree.
            const indexFolder = path.join(repo, "board-index");
            const [index] = (await readdir(indexFolder)).filter((name) => /^[0-9a-f]{64}$/.test(name));
            await rm(path.join(root, "versions-manifest.json"));
            git(["--git-dir", repo, "--work-tree", root, "update-index", "--skip-worktree", "versions-manifest.json"],
                { cwd: root, env: { ...process.env, GIT_INDEX_FILE: path.join(indexFolder, index) } });
            await rm(path.join(root, "obsolete.txt"));
            await resetBoardFile(ctx, root, "publish.txt", "edited fixture\n");

            await openPush(ctx);
            const rows = (await readChangedRows(ctx)).sort((left, right) => left.text.localeCompare(right.text));
            ctx.expect(rows.map((row) => row.change)).toEqual(["deleted", "modified", "kept"]);
            for (const [position, file] of ["obsolete.txt", "publish.txt", "versions-manifest.json"].entries()) {
                ctx.expect(rows[position].text).toContain(file);
            }
            const review = await readPublishReview(ctx, ROWS);
            ctx.expect(review.some((row) => row.path === "publish.txt" || row.path === "obsolete.txt")).toBe(false);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            const pushed = tree();
            ctx.expect(pushed.some((file) => file.endsWith("/versions-manifest.json"))).toBe(true);
            ctx.expect(pushed.some((file) => file.endsWith("/obsolete.txt"))).toBe(false);
            ctx.expect(show("refs/heads/main", "publish.txt")).toBe("edited fixture");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2616 Push refuses a change made after the review", async (ctx) => {
        await withPublishedBoard(ctx, "us2616-stale", {}, async ({ root, rev, show }) => {
            const before = rev();
            await openPush(ctx);
            // Node writes: the test app refuses its own calls while a dialog is open.
            await writeFile(path.join(root, "publish.txt"), "changed after the review\n", "utf8");
            const refused = await pushAndWait(ctx);
            ctx.expect(refused).toContain("The files changed after this list was made");
            ctx.expect(rev()).toBe(before);
            await waitForPublishReady(ctx);
            const rows = await readChangedRows(ctx);
            ctx.expect(rows.some((row) => row.text.includes("publish.txt"))).toBe(true);
            ctx.expect(await pushAndWait(ctx)).toContain("Completed successfully.");
            ctx.expect(show("refs/heads/main", "publish.txt")).toBe("changed after the review");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2616 listPushFiles returns untracked rows only and listPushChanges the tracked changes", async (ctx) => {
        await withPublishedBoard(ctx, "us2616-facade", {}, async ({ root, page, show }) => {
            await resetBoardFile(ctx, root, "publish.txt", "edited for the facade\n");
            const editor = ctx.app.withOptions({ timeout: 60000 }).pages[page.id].editor;
            const files = await editor.listPushFiles();
            ctx.expect(Array.isArray(files)).toBe(true);
            ctx.expect(files.some((file) => file.path === ".ENV")).toBe(true);
            ctx.expect(files.some((file) => file.path === "publish.txt")).toBe(false);
            const changes = await editor.listPushChanges();
            ctx.expect(changes).toEqual([{ path: "publish.txt", change: "modified" }]);
            // Without a dialog no list was reviewed: tracked changes go.
            const result = await editor.push({ include: [] });
            ctx.expect(result.kind).toBe("done");
            ctx.expect(show("refs/heads/main", "publish.txt")).toBe("edited for the facade");
        });
    }, { requires: ["launch", "git"] }),
];
