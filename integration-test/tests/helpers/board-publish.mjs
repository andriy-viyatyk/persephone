import { randomUUID } from "node:crypto";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { closeBoardPage, fixtureBoard, openBoardPage, resetBoardFile, trustFixtureBoard, untrustBoard } from "./boards.mjs";
import { readRecords } from "./catalog-items.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor } from "./git-catalog.mjs";

/** Shared Board Info steps of the Publish, Push and Release tests. */

export const MANIFEST_PATH = "board-manifest.json";
export const ROWS = '[data-name="board-publish-file-row"]';
export const CHANGED_ROWS = '[data-name="board-publish-changed-row"]';

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });

export async function openBoardInfo(ctx, root) {
    const page = await openBoardPage(ctx, root);
    await ctx.app.window.screen.click("[data-name=\"board-toolbar-more\"]");
    await ctx.app.window.screen.click('text="Board properties"');
    await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (id) => id === "board-info");
    return page;
}

export async function openPublish(ctx, sourceSlug) {
    await ctx.call("window.screen.click", ['[data-name="board-info-publish"]'], { dialog: true });
    await waitForPublishReady(ctx);
    // Always publish to the test fixture source: the first registered source is the real
    // default GitHub catalog, and a publish test must never target it (incident 2026-12-12).
    await ctx.call("window.screen.click", ['[data-name="board-publish-source"]'], { dialog: true });
    await ctx.call("window.screen.click", [`[role="option"]:has-text(${JSON.stringify(sourceSlug)})`], { dialog: true });
    const selected = await ctx.waitFor(
        (active) => evaluate(active, "() => document.querySelector('[data-name=\"board-publish-source\"] input')?.value ?? ''"),
        (text) => text.includes(sourceSlug),
        { timeout: 30000, dialog: true },
    );
    if (!selected.includes(sourceSlug)) throw new Error(`Publish source is not the fixture source: ${selected}`);
    await waitForPublishReady(ctx);
}

export async function submitPublish(ctx) {
    return submitDialog(ctx, "board-info-publish");
}

/** Click the dialog's submit button and return the outcome text, or "ERROR: <text>". */
export async function submitDialog(ctx, button) {
    await ctx.call("window.screen.click", [`[data-name="board-publish-dialog"] [data-name="${button}"]`], { dialog: true });
    const result = await ctx.waitFor(
        (active) => evaluate(active, "() => ({ outcome: document.querySelector('[data-name=\"board-publish-outcome\"]')?.textContent ?? '', error: document.querySelector('[data-name=\"board-publish-error\"]')?.textContent ?? '' })"),
        (value) => Boolean(value.outcome.trim() || value.error.trim()),
        { timeout: 60000, dialog: true },
    ).catch(async (error) => {
        const text = await evaluate(ctx, "() => document.querySelector('[data-name=\"board-publish-dialog\"]')?.innerText ?? 'NO DIALOG'").catch(() => "unreadable");
        throw new Error(`${error.message}\nPublish dialog: ${text}`);
    });
    return result.outcome.trim() ? result.outcome : `ERROR: ${result.error}`;
}

export async function configureTestIdentity(ctx) {
    const profile = path.dirname(ctx.fixture("."));
    const gitConfig = path.join(profile, "test-gitconfig");
    git(["config", "--file", gitConfig, "user.name", "Catalog Fixture"]);
    git(["config", "--file", gitConfig, "user.email", "catalog-fixture@example.invalid"]);
}

export async function makeBoardReady(ctx, root) {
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

export async function createOwnedBoard(ctx, slug) {
    const root = ctx.fixture(`boards/publish-release/${slug}`);
    await cp(fixtureBoard(ctx, "trees/tree-board"), root, { recursive: true });
    return root;
}

export async function openRelease(ctx) {
    await ctx.call("window.screen.click", ['[data-name="board-info-release"]'], { dialog: true });
    await waitForPublishReady(ctx);
}

export async function openPush(ctx) {
    await ctx.call("window.screen.click", ['[data-name="board-info-push"]'], { dialog: true });
    await waitForPublishReady(ctx);
}

export async function waitForPublishReady(ctx) {
    return ctx.waitFor(
        (active) => evaluate(active, "() => document.querySelector('[data-name=\"board-publish-dialog\"]')?.textContent ?? ''"),
        (text) => Boolean(text) && !text.includes("Loading reviewed files"),
        { timeout: 60000, dialog: true },
    ).catch(async (error) => {
        const state = await evaluate(ctx, "() => JSON.stringify({ dialog: document.querySelector('[data-name=\"board-publish-dialog\"]')?.innerText ?? null, release: Array.from(document.querySelectorAll('[data-name=\"board-info-release\"]')).map((button) => ({ disabled: button.hasAttribute('disabled') || button.hasAttribute('data-disabled'), text: button.innerText })) })").catch(() => "unreadable");
        throw new Error(`${error.message}\nDialog state: ${state}`);
    });
}

export async function typeReleaseVersion(ctx, version) {
    await ctx.call("window.screen.type", ['[data-name="board-release-version"] input', version], { dialog: true });
    const typed = await ctx.waitFor(
        (active) => evaluate(active, "() => document.querySelector('[data-name=\"board-release-version\"] input')?.value ?? ''"),
        (value) => value === version,
        { timeout: 5000, dialog: true },
    ).catch(async () => evaluate(ctx, "() => document.querySelector('[data-name=\"board-release-version\"] input')?.value ?? 'NO INPUT'"));
    if (typed !== version) throw new Error(`Release version input holds "${typed}", expected "${version}".`);
}

export async function releaseAndWait(ctx) {
    return submitDialog(ctx, "board-info-release");
}

export async function pushAndWait(ctx) {
    return submitDialog(ctx, "board-info-push");
}

export async function waitForPublishMessage(ctx, selector) {
    return ctx.waitFor(
        (active) => evaluate(active, `() => document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`),
        (value) => Boolean(value.trim()),
        { timeout: 60000, dialog: true },
    );
}

export async function closePublishDialog(ctx) {
    await ctx.call("window.screen.click", ['[data-name="board-publish-cancel"]'], { dialog: true });
}

/** Close the publish dialog when one is open; used where a test cannot know, and in cleanup. */
export async function dismissPublishDialog(ctx) {
    if (!await evaluate(ctx, "() => Boolean(document.querySelector('[data-name=\"board-publish-dialog\"]'))")) return;
    await ctx.waitFor((active) => evaluate(active, "() => document.querySelector('[data-name=\"board-publish-cancel\"]')?.disabled !== true"), Boolean, { dialog: true, timeout: 60000 });
    await closePublishDialog(ctx);
}

/** The "changed files" rows of a Push or Release dialog, sorted by path, as { change, path }. */
export async function readChangedRows(ctx, selector = CHANGED_ROWS) {
    return evaluate(ctx, `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
        .map((row) => ({ change: row.dataset.change, text: row.textContent }))`);
}

/**
 * A trusted local board, its own fixture repository (registered) and an open Board Info page.
 * `files` are written into the board first. `run` gets `reopenBoardInfo()` for use after a restart.
 */
export async function withLocalBoard(ctx, prefix, options, run) {
    const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
    const root = await createOwnedBoard(ctx, slug);
    const boardPath = `boards/${slug}`;
    let source;
    let page;
    try {
        const remote = await createRemote(slug, { "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }) });
        await configureTestIdentity(ctx);
        await makeBoardReady(ctx, root);
        for (const [relative, content] of Object.entries(options.files ?? {})) await resetBoardFile(ctx, root, relative, content);
        await trustFixtureBoard(ctx, root);
        source = await addSourceThroughSettings(ctx, slug, slug);
        page = await openBoardInfo(ctx, root);
        const rev = (ref = "refs/heads/main") => git(["--git-dir", remote.bare, "rev-parse", ref]);
        const count = (ref = "refs/heads/main") => Number(git(["--git-dir", remote.bare, "rev-list", "--count", ref]));
        const show = (ref, file) => git(["--git-dir", remote.bare, "show", `${ref}:${boardPath}/${file}`]);
        const tree = (ref = "refs/heads/main") => git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", ref, "--", boardPath]).split(/\r?\n/);
        const tags = () => git(["--git-dir", remote.bare, "for-each-ref", "--format=%(refname:short)", "refs/tags"]).split(/\r?\n/).filter(Boolean);
        const readRecord = async () => (await readRecords(ctx, "installedBoards.json")).find((record) => record.id === slug);
        const reopenBoardInfo = async () => { page = await openBoardInfo(ctx, root); return page; };
        const closeBoard = () => closeBoardPage(ctx, page?.id);
        await run({ slug, boardId: slug, boardPath, root, remote, source, get page() { return page; }, rev, count, show, tree, tags,
            readRecord, reopenBoardInfo, closeBoard, repo: repoPathFor(ctx, source.key) });
    } finally {
        await dismissPublishDialog(ctx).catch(() => undefined);
        await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => undefined);
        await closeBoardPage(ctx, page?.id);
        await untrustBoard(ctx, root);
        if (source) await removeSourceThroughSettings(ctx, source.key);
        await removeFixture(slug);
        await rm(root, { recursive: true, force: true });
    }
}

/** `withLocalBoard`, after the board was published to its repository through Board Info. */
export async function withPublishedBoard(ctx, prefix, options, run) {
    await withLocalBoard(ctx, prefix, options, async (board) => {
        await openPublish(ctx, board.slug);
        ctx.expect(await submitPublish(ctx)).toContain("Completed successfully.");
        await closePublishDialog(ctx);
        await run(board);
    });
}

/** Commit the fixture work repo's change on top of the remote branch and push it. */
export async function pushRemoteChange(remote, message, change, branch = "main") {
    git(["-C", remote.work, "fetch", "origin", branch]);
    git(["-C", remote.work, "checkout", "-B", branch, `origin/${branch}`]);
    await change(remote.work);
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", message]);
    git(["-C", remote.work, "push", "origin", branch]);
    return git(["-C", remote.work, "rev-parse", "HEAD"]);
}

export async function writeRemoteFile(work, relative, content) {
    const target = path.join(work, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
}
