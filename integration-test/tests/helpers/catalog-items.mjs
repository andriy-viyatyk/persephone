import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { git, repoPathFor } from "./git-catalog.mjs";

/** Shared steps for tests of installed, published and released toolsets and site extensions. */

const DIALOG = '[data-name="catalog-publish-dialog"]';
const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });

export function dataPath(ctx) {
    return path.join(path.dirname(ctx.fixture(".")), "data");
}

export async function readRecords(ctx, file) {
    return JSON.parse(await readFile(path.join(dataPath(ctx), file), "utf8"));
}

export async function waitRecord(ctx, file, id, predicate) {
    return ctx.waitFor(async () => (await readRecords(ctx, file)).find((record) => record.id === id) ?? null, predicate, { timeout: 60000 });
}

export async function installedPins(ctx, sourceKey) {
    return git(["--git-dir", repoPathFor(ctx, sourceKey), "for-each-ref", "--format=%(refname)", "refs/persephone/installed/"]);
}

export function setTestGitIdentity(ctx) {
    const config = path.join(path.dirname(ctx.fixture(".")), "test-gitconfig");
    git(["config", "--file", config, "user.name", "Catalog Fixture"]);
    git(["config", "--file", config, "user.email", "catalog-fixture@example.invalid"]);
}

export async function answerDialog(ctx, title, answer) {
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (value) => value === title, { dialog: true });
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
}

export async function confirmedCall(ctx, member, args, title, answer) {
    const pending = await ctx.call(member, args, { dialog: true });
    ctx.expect(pending?.pending).toBe(true);
    await answerDialog(ctx, title, answer);
}

export async function waitPublishDialog(ctx) {
    await ctx.waitFor((active) => evaluate(active, `() => document.querySelector('${DIALOG}')?.textContent ?? ''`),
        (text) => Boolean(text) && !text.includes("Loading reviewed files"), { dialog: true, timeout: 60000 });
}

async function submit(ctx, action, kind) {
    await ctx.call("window.screen.click", [`${DIALOG} [data-name="catalog-${action}-${kind}"]`], { dialog: true });
    return ctx.waitFor((active) => evaluate(active, `() => ({ outcome: document.querySelector('[data-name="catalog-publish-outcome"]')?.textContent ?? '', error: document.querySelector('[data-name="catalog-publish-error"]')?.textContent ?? '' })`),
        (value) => Boolean(value.outcome.trim() || value.error.trim()), { timeout: 60000, dialog: true });
}

export async function closePublishDialog(ctx) {
    if (!await evaluate(ctx, `() => Boolean(document.querySelector('${DIALOG}'))`)) return;
    await ctx.waitFor((active) => evaluate(active, `() => {
        const button = document.querySelector('${DIALOG} [data-name="catalog-publish-cancel"]');
        return !button || (!button.hasAttribute('disabled') && button.getAttribute('data-disabled') !== 'true');
    }`), Boolean, { dialog: true, timeout: 60000 });
    await ctx.call("window.screen.click", ['[data-name="catalog-publish-cancel"]'], { dialog: true });
}

async function openTab(ctx, tab, button) {
    await ctx.app.pages.showToolsHubPage({ tab });
    await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="${button}"]'))`), Boolean, { message: `the ${tab} tab shows ${button}` });
    await ctx.call("window.screen.click", [`[data-name="${button}"]`], { dialog: true });
    await waitPublishDialog(ctx);
}

const tabOf = (kind) => kind === "toolset" ? "tools" : "site-extensions";

/** Publish a local item in place to the fixture source named `slug`, through the hub button and dialog. */
export async function publishItem(ctx, kind, id, slug) {
    const button = kind === "toolset" ? `catalog-publish-toolset-${id}` : `catalog-publish-site-extension-${id}`;
    await openTab(ctx, tabOf(kind), button);
    const source = `[data-name="catalog-publish-${kind}-source"]`;
    await ctx.call("window.screen.click", [source], { dialog: true });
    await ctx.call("window.screen.click", [`[role="option"]:has-text(${JSON.stringify(slug)})`], { dialog: true });
    await ctx.waitFor((active) => evaluate(active, `() => document.querySelector('${source} input')?.value ?? ''`), (value) => value.includes(slug), { dialog: true });
    await waitPublishDialog(ctx);
    const result = await submit(ctx, "publish", kind);
    await closePublishDialog(ctx);
    return result;
}

/** Release an installed item. No step depends on a repository list in the Release dialog. */
export async function releaseItem(ctx, kind, id, version) {
    await openTab(ctx, tabOf(kind), `catalog-${kind}-release-${id}`);
    await ctx.call("window.screen.type", [`[data-name="catalog-release-${kind}-version"] input`, version], { dialog: true });
    const result = await submit(ctx, "release", kind);
    await closePublishDialog(ctx);
    return result;
}

/** Write files into the fixture working copy, commit, optionally tag, and push. */
export async function pushToRemote(remote, files, tag) {
    git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
    for (const [relative, content] of Object.entries(files)) {
        const target = path.join(remote.work, relative);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
    }
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", tag ?? "catalog change"]);
    if (tag) git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main", ...(tag ? [tag] : [])]);
    return git(["-C", remote.work, "rev-parse", "HEAD"]);
}

export const toolsetManifest = (id, version) => JSON.stringify({ schemaVersion: 1, name: id, version, description: "Synthetic fixture",
    tools: [{ name: "fixture", description: "Synthetic fixture tool", command: "node fixture.js" }] }, null, 2);

export const toolsetFiles = (id, version) => ({
    [`tools/${id}/tools-manifest.json`]: toolsetManifest(id, version),
    [`tools/${id}/fixture.js`]: `process.stdout.write('fixture ${version}');\n`,
});

export const toolsetCatalog = (...ids) => JSON.stringify({ schemaVersion: 1, toolsets: ids.map((id) => ({ id, path: `tools/${id}` })) });

/** Register a complete toolset folder. The app reads the manifest when it registers, so the files are written before. */
export async function registerToolset(ctx, id, parent) {
    await confirmedCall(ctx, "tools.createToolset", [id, parent], "Register this toolset?", "Register toolset");
    await ctx.waitFor(async (active) => { try { return await active.call(`tools.toolsets[${JSON.stringify(id)}].valid`); } catch { return false; } }, (valid) => valid === true, { message: `the toolset ${id} is registered and valid` });
    return path.join(parent, id);
}

/** Create and register a toolset in `parent`, outside the app's tools folder. */
export async function createLocalToolset(ctx, id, parent) {
    const root = path.join(parent, id);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "tools-manifest.json"), toolsetManifest(id, "1.0.0"));
    await writeFile(path.join(root, "fixture.js"), "process.stdout.write('fixture 1.0.0');\n");
    return registerToolset(ctx, id, parent);
}
