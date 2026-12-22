import { randomUUID } from "node:crypto";
import { cp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { addSourceThroughSettings, createRemote, git, readPublishReview, removeFixture, removeSourceThroughSettings, sourceKeyFor, sourceUrl, togglePublishFile } from "../../helpers/git-catalog.mjs";

const MANIFEST_PATH = "board-manifest.json";
const ROWS = '[data-name="board-publish-file-row"]';

async function openBoardInfo(ctx, root) {
    const page = await openBoardPage(ctx, root);
    await ctx.app.window.screen.click("[data-name=\"board-toolbar-more\"]");
    await ctx.app.window.screen.click('text="Board properties"');
    await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (id) => id === "board-info");
    return page;
}

async function openPublish(ctx, sourceSlug) {
    await ctx.call("window.screen.click", ['[data-name="board-info-publish"]'], { dialog: true });
    await waitForPublishReady(ctx);
    // Always publish to the test fixture source: the first registered source is the real
    // default GitHub catalog, and a publish test must never target it (incident 2026-12-12).
    await ctx.call("window.screen.click", ['[data-name="board-publish-source"]'], { dialog: true });
    await ctx.call("window.screen.click", [`[role="option"]:has-text(${JSON.stringify(sourceSlug)})`], { dialog: true });
    const selected = await ctx.waitFor(
        (active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\\\"board-publish-source\\\"] input')?.value ?? ''"], { dialog: true }),
        (text) => text.includes(sourceSlug),
        { timeout: 15000, dialog: true },
    );
    if (!selected.includes(sourceSlug)) throw new Error(`Publish source is not the fixture source: ${selected}`);
    await waitForPublishReady(ctx);
}

async function submitPublish(ctx) {
    return submitDialog(ctx, "board-info-publish");
}

async function submitDialog(ctx, button) {
    await ctx.call("window.screen.click", [`[data-name="board-publish-dialog"] [data-name="${button}"]`], { dialog: true });
    const result = await ctx.waitFor(
        (active) => active.call("window.screen.evaluate", ["() => ({ outcome: document.querySelector('[data-name=\\\"board-publish-outcome\\\"]')?.textContent ?? '', error: document.querySelector('[data-name=\\\"board-publish-error\\\"]')?.textContent ?? '' })"], { dialog: true }),
        (value) => Boolean(value.outcome.trim() || value.error.trim()),
        { timeout: 30000, dialog: true },
    ).catch(async (error) => {
        const text = await ctx.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\\\"board-publish-dialog\\\"]')?.innerText ?? 'NO DIALOG'"], { dialog: true }).catch(() => "unreadable");
        throw new Error(`${error.message}\nPublish dialog: ${text}`);
    });
    return result.outcome.trim() ? result.outcome : `ERROR: ${result.error}`;
}

async function configureTestIdentity(ctx) {
    const profile = path.dirname(ctx.fixture("."));
    const gitConfig = path.join(profile, "test-gitconfig");
    git(["config", "--file", gitConfig, "user.name", "Catalog Fixture"]);
    git(["config", "--file", gitConfig, "user.email", "catalog-fixture@example.invalid"]);
}

async function makeBoardReady(ctx, root) {
    const manifest = JSON.parse(await ctx.app.fs.read(path.join(root, MANIFEST_PATH)));
    manifest.version = "1.0.0";
    await resetBoardFile(ctx, root, MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    await resetBoardFile(ctx, root, "publish.txt", "publish fixture\n");
    await resetBoardFile(ctx, root, ".ENV", "secret=must-not-publish\n");
    // The only file of its folder: the folder row is selected, the secret inside is not published.
    await resetBoardFile(ctx, root, "config/.Env.local", "secret=must-not-publish\n");
    await resetBoardFile(ctx, root, "notes.LOG", "local log\n");
    await resetBoardFile(ctx, root, "Data/private.txt", "local data\n");
}

async function createOwnedBoard(ctx, slug) {
    const root = ctx.fixture(`boards/publish-release/${slug}`);
    await cp(fixtureBoard(ctx, "trees/tree-board"), root, { recursive: true });
    return root;
}

async function openRelease(ctx) {
    await ctx.call("window.screen.click", ['[data-name="board-info-release"]'], { dialog: true });
    await waitForPublishReady(ctx);
}

async function waitForPublishReady(ctx) {
    return ctx.waitFor(
        (active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\\\"board-publish-dialog\\\"]')?.textContent ?? ''"], { dialog: true }),
        (text) => Boolean(text) && !text.includes("Loading reviewed files"),
        { timeout: 30000, dialog: true },
    ).catch(async (error) => {
        const state = await ctx.call("window.screen.evaluate", ["() => JSON.stringify({ dialog: document.querySelector('[data-name=\\\"board-publish-dialog\\\"]')?.innerText ?? null, release: Array.from(document.querySelectorAll('[data-name=\\\"board-info-release\\\"]')).map((button) => ({ disabled: button.hasAttribute('disabled') || button.hasAttribute('data-disabled'), text: button.innerText })) })"], { dialog: true }).catch(() => "unreadable");
        throw new Error(`${error.message}\nDialog state: ${state}`);
    });
}

async function typeReleaseVersion(ctx, version) {
    await ctx.call("window.screen.type", ['[data-name="board-release-version"] input', version], { dialog: true });
    const typed = await ctx.waitFor(
        (active) => active.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\\\"board-release-version\\\"] input')?.value ?? ''"], { dialog: true }),
        (value) => value === version,
        { timeout: 5000, dialog: true },
    ).catch(async () => ctx.call("window.screen.evaluate", ["() => document.querySelector('[data-name=\\\"board-release-version\\\"] input')?.value ?? 'NO INPUT'"], { dialog: true }));
    if (typed !== version) throw new Error(`Release version input holds "${typed}", expected "${version}".`);
}

async function releaseAndWait(ctx) {
    return submitDialog(ctx, "board-info-release");
}

async function waitForPublishMessage(ctx, selector) {
    return ctx.waitFor(
        (active) => active.call("window.screen.evaluate", [`() => document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`], { dialog: true }),
        (value) => Boolean(value.trim()),
        { timeout: 30000, dialog: true },
    );
}

async function closePublishDialog(ctx) {
    await ctx.call("window.screen.click", ['[data-name="board-publish-cancel"]'], { dialog: true });
}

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
];
