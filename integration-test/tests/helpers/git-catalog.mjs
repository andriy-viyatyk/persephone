import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_ROOT = fileURLToPath(new URL("../../.profile/git-catalogs/", import.meta.url));

export function git(args, options = {}) {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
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
    git(["init", "--bare", bare]);
    git(["init", work]);
    git(["-C", work, "checkout", "-b", "main"]);
    git(["-C", work, "config", "user.name", "Catalog Fixture"]);
    git(["-C", work, "config", "user.email", "catalog-fixture@example.invalid"]);
    for (const [relativePath, content] of Object.entries(files)) {
        const target = path.join(work, relativePath);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
    }
    git(["-C", work, "add", "--all"]);
    git(["-C", work, "commit", "-m", "catalog fixture"]);
    for (const tag of tags) git(["-C", work, "tag", tag]);
    git(["-C", work, "remote", "add", "origin", bare]);
    git(["-C", work, "push", "--all", "origin"]);
    if (tags.length) git(["-C", work, "push", "origin", "--tags"]);
    git(["--git-dir", bare, "config", "uploadpack.allowFilter", "true"]);
    git(["--git-dir", bare, "config", "uploadpack.allowAnySHA1InWant", "true"]);
    return { bare, work, commit: git(["-C", work, "rev-parse", "HEAD"]) };
}

async function openRepositories(ctx) {
    await ctx.app.pages.showToolsHubPage({ tab: "repositories" });
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-part=\\\"repositories-view\\\"]'))"),
        Boolean,
    );
}

export async function addSourceThroughSettings(ctx, slug, name) {
    const url = sourceUrl(slug);
    const key = sourceKeyFor(url);
    await openRepositories(ctx);
    await ctx.call("window.screen.click", ['[data-name="repositories-add-open"]']);
    await ctx.waitFor((active) => active.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\\\"board-catalog-url\\\"] input'))"), Boolean);
    await ctx.app.window.screen.type('[data-name="board-catalog-url"] input', url);
    await ctx.app.window.screen.type('[data-name="board-catalog-name"] input', name);
    await ctx.call("window.screen.click", ['[data-name="board-catalog-add"]'], { dialog: true });
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Add Repository", { dialog: true });
    await ctx.call("dialogs[0].click", ["Add"], { dialog: true });
    await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"repositories-status\\\"]')?.textContent ?? ''"), (status) => Boolean(status.trim()) && !status.includes("Adding"));
    const hasRow = await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="board-catalog-${key}-refresh"]'))`);
    if (hasRow) await waitForSourceRow(ctx, key);
    return { key, url };
}

export async function waitForSourceRow(ctx, key) {
    return ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="board-catalog-${key}-refresh"]'))`),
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

export async function removeSourceThroughSettings(ctx, key) {
    try {
        await openRepositories(ctx);
        const selector = `[data-name="board-catalog-${key}-remove"]`;
        const exists = await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(selector)}))`);
        if (!exists) return;
        await ctx.call("window.screen.click", [selector], { dialog: true });
        await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title.startsWith("Remove "), { dialog: true });
        await ctx.call("dialogs[0].click", ["Remove"], { dialog: true });
        await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => !document.querySelector('[data-name="board-catalog-${key}-refresh"]')`), Boolean);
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
