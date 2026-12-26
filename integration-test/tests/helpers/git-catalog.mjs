import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PROFILE_ROOT } from "../../lib/config.mjs";
import { git as runGit, gitAsync } from "./git.mjs";

const FIXTURE_ROOT = path.join(PROFILE_ROOT, "git-catalogs");

export function git(args, options = {}) {
    return runGit(args, options).trim();
}

export function sourceKeyFor(url, branch = "main") {
    return createHash("sha256").update(JSON.stringify([url, branch]), "utf8").digest("hex").slice(0, 16);
}

export function sourceUrl(slug) {
    return `https://catalog.test/${slug}.git`;
}

export function repoPathFor(ctx, sourceKey) {
    const profileDirectory = path.dirname(ctx.fixture("."));
    return path.join(profileDirectory, "data", "board-sources", sourceKey, "catalog.git");
}

/** The publish review rows of a publish, push or release dialog, as { path, checked }. */
export async function readPublishReview(ctx, rowSelector) {
    return ctx.call("window.screen.evaluate", [`() => Array.from(document.querySelectorAll(${JSON.stringify(rowSelector)}))
        .map((row) => ({ path: row.lastElementChild.textContent, checked: row.querySelector('[data-type="checkbox"]').dataset.checked === 'true' }))`], { dialog: true });
}

/** Click the checkbox of the review row for exactly `file`; a text selector would also match longer paths. */
export async function togglePublishFile(ctx, rowSelector, file) {
    const before = (await readPublishReview(ctx, rowSelector)).find((row) => row.path === file);
    if (!before) throw new Error(`No publish review row for "${file}".`);
    await ctx.call("window.screen.evaluate", [`() => Array.from(document.querySelectorAll(${JSON.stringify(rowSelector)}))
        .find((row) => row.lastElementChild.textContent === ${JSON.stringify(file)}).querySelector('[data-type="checkbox"]').click()`], { dialog: true });
    await ctx.waitFor(
        async () => (await readPublishReview(ctx, rowSelector)).find((row) => row.path === file)?.checked,
        (checked) => checked === !before.checked,
        { dialog: true },
    );
}

export async function removeFixture(slug) {
    for (const target of [`${slug}.git`, `${slug}-work`]) {
        const resolved = path.resolve(FIXTURE_ROOT, target);
        if (path.dirname(resolved) !== path.resolve(FIXTURE_ROOT)) throw new Error("Catalog fixture escaped its root.");
        await rm(resolved, { recursive: true, force: true });
    }
}

/** A bare remote with no commits, like a repository just created on GitHub. */
export async function createEmptyRemote(slug) {
    await mkdir(FIXTURE_ROOT, { recursive: true });
    await removeFixture(slug);
    git(["init", "--bare", path.join(FIXTURE_ROOT, `${slug}.git`)]);
}

export async function createRemote(slug, files, tags = []) {
    await mkdir(FIXTURE_ROOT, { recursive: true });
    await removeFixture(slug);
    const bare = path.join(FIXTURE_ROOT, `${slug}.git`);
    const work = path.join(FIXTURE_ROOT, `${slug}-work`);
    await mkdir(work, { recursive: true });
    await gitAsync(["init", "--bare", bare]);
    await gitAsync(["init", work]);
    await gitAsync(["-C", work, "checkout", "-b", "main"]);
    await gitAsync(["-C", work, "config", "user.name", "Catalog Fixture"]);
    await gitAsync(["-C", work, "config", "user.email", "catalog-fixture@example.invalid"]);
    for (const [relativePath, content] of Object.entries(files)) {
        const target = path.join(work, relativePath);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
    }
    await gitAsync(["-C", work, "add", "--all"]);
    await gitAsync(["-C", work, "commit", "-m", "catalog fixture"]);
    for (const tag of tags) await gitAsync(["-C", work, "tag", tag]);
    await gitAsync(["-C", work, "remote", "add", "origin", bare]);
    await gitAsync(["-C", work, "push", "--all", "origin"]);
    if (tags.length) await gitAsync(["-C", work, "push", "origin", "--tags"]);
    await gitAsync(["--git-dir", bare, "config", "uploadpack.allowFilter", "true"]);
    await gitAsync(["--git-dir", bare, "config", "uploadpack.allowAnySHA1InWant", "true"]);
    return { bare, work, commit: (await gitAsync(["-C", work, "rev-parse", "HEAD"])).trim() };
}

async function openRepositories(ctx) {
    await ctx.app.pages.showToolsHubPage({ tab: "search" });
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-part=\\\"repositories-view\\\"]'))"),
        Boolean,
    );
}

export async function addSourceThroughSettings(ctx, slug, name) {
    const url = sourceUrl(slug);
    const key = sourceKeyFor(url);
    await openRepositories(ctx);
    await ctx.call("window.screen.click", ['[data-part="repositories-view"] [data-name="repositories-add-open"]'], { dialog: true });
    await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => Boolean(document.querySelector('[data-name=\"board-catalog-url\"] input'))"], { dialog: true }), Boolean, { dialog: true });
    await ctx.call("window.screen.type", ['[data-name="board-catalog-url"] input', url], { dialog: true });
    await ctx.call("window.screen.type", ['[data-name="board-catalog-name"] input', name], { dialog: true });
    await ctx.call("window.screen.click", ['[data-name="board-catalog-add"]'], { dialog: true });
    await ctx.waitFor((active) => active.callText("dialogs[1].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Add Repository", { dialog: true });
    await ctx.call("dialogs[1].click", ["Add"], { dialog: true });
    const failed = await ctx.waitFor((active) => active.call("window.screen.evaluate", ["() => { const dialog = document.querySelector('[data-name=\"add-repository-dialog\"]'); return dialog ? (dialog.querySelector('[data-name=\"board-catalog-error\"]')?.textContent || null) : false; }"], { dialog: true }), (value) => value !== null, { dialog: true, timeout: 60000 }); // Git clones the repository
    if (failed) await ctx.call("window.screen.click", ['[data-name="repositories-add-cancel"]'], { dialog: true });
    const hasRow = await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="repositories-source-${key}"]'))`);
    if (hasRow) await waitForSourceRow(ctx, key);
    return { key, url, error: failed || undefined };
}

export async function waitForSourceRow(ctx, key) {
    return ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="repositories-source-${key}"]'))`),
        Boolean,
    );
}

export async function refreshSourceThroughSettings(ctx, key) {
    await openRepositories(ctx);
    const previous = await readStoredResult(ctx, key).catch(() => undefined);
    await ctx.call("boards.checkPublishedUpdates", [true]);
    return ctx.waitFor(() => readStoredResult(ctx, key).catch(() => null),
        (state) => !!state?.result && !state.lastError && state.result.refreshedAt !== previous?.result?.refreshedAt,
        { timeout: 30000 });
}

/** Invoke an action from a repository's Search-panel context menu. */
export async function repositoryMenuAction(ctx, key, action) {
    // Repository actions are disabled while an earlier one (for example a refresh of every catalog kind) still runs;
    // reopen the menu until the item is enabled instead of guessing when the operation ends.
    await ctx.waitFor(async (active) => {
        await active.call("window.screen.click", [`[data-name="repositories-source-${key}"]`, { button: "right" }], { dialog: true });
        try {
            await active.call("menus[0].click", [action], { dialog: true });
            return true;
        } catch (error) {
            if (!/is disabled/.test(error?.message ?? "")) throw error;
            await active.call("menus[0].close", [], { dialog: true });
            return false;
        }
    }, Boolean, { dialog: true, timeout: 60000 });
}

export async function removeSourceThroughSettings(ctx, key) {
    try {
        await openRepositories(ctx);
        const selector = `[data-name="repositories-source-${key}"]`;
        const exists = await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(selector)}))`);
        if (!exists) return;
        await repositoryMenuAction(ctx, key, "Remove");
        await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title.startsWith("Remove "), { dialog: true });
        await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
        await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => !document.querySelector('[data-name="repositories-source-${key}"]')`), Boolean);
    } catch { /* profile reset is the final cleanup boundary if the Settings flow already closed */ }
}

export async function readRefs(repo) {
    return git(["--git-dir", repo, "for-each-ref", "--format=%(refname)"]).split(/\r?\n/).filter(Boolean);
}

export async function readStoredResult(ctx, key) {
    const resultPath = path.join(path.dirname(repoPathFor(ctx, key)), "refresh.json");
    return JSON.parse(await readFile(resultPath, "utf8"));
}

export async function readStoredResultText(ctx, key) {
    const resultPath = path.join(path.dirname(repoPathFor(ctx, key)), "refresh.json");
    return readFile(resultPath, "utf8");
}

export async function withSource(ctx, slug, name, fixtureSlug, files, tags, callback) {
    const remote = await createRemote(fixtureSlug, files, tags);
    let source;
    try {
        source = await addSourceThroughSettings(ctx, slug, name);
        await waitForSourceRow(ctx, source.key);
        await callback(source, remote);
    } finally {
        if (source) await removeSourceThroughSettings(ctx, source.key);
        await removeFixture(fixtureSlug);
    }
}
