import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    addSourceThroughSettings,
    createRemote,
    git,
    readRefs,
    readStoredResultText,
    removeFixture,
    removeSourceThroughSettings,
    repoPathFor,
    repositoryMenuAction,
    sourceUrl,
    waitForSourceRow,
} from "../../helpers/git-catalog.mjs";

const CATALOG_ID = "shared-catalog-entry";
const BOARD_CATALOG = JSON.stringify({ schemaVersion: 1, boards: [] });
const BOARD_MANIFEST = JSON.stringify({
    schemaVersion: 1, id: "fixture-board", name: "Fixture board", version: "1.0.0", minBridgeVersion: "1.30.0",
    permissions: { execute: false, service: false, fileSystem: false, openExternal: false, appScripting: false,
        network: false, clipboardRead: false, camera: false, microphone: false, computerAudio: false,
        geolocation: false, notifications: false, themes: false },
});
const TOOL_CATALOG = (id = CATALOG_ID) => JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] });
const EXTENSION_CATALOG = (id = CATALOG_ID) => JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id, path: `site-extensions/${id}` }] });

function baseFiles(overrides = {}) {
    return {
        "catalog.json": BOARD_CATALOG,
        "tools-catalog.json": TOOL_CATALOG(),
        "extensions-catalog.json": EXTENSION_CATALOG(),
        "README.md": "synthetic catalog fixture",
        ...overrides,
    };
}

function toolManifest(version, env = ["TOKEN"]) {
    return JSON.stringify({
        schemaVersion: 1,
        name: CATALOG_ID,
        version,
        description: "Echo input for the catalog test",
        tools: [{ name: "echo", description: "Echo input", command: "node echo.js", env }],
    });
}

function extensionManifest(version) {
    return JSON.stringify({
        name: "Shared Extension",
        version,
        description: "Synthetic extension summary",
        hosts: ["example.com"],
        fetchHosts: ["api.example.com"],
        requestRules: [{ match: "||ads.example.com^", action: "block" }],
        script: "extension.js",
    });
}

async function addSource(ctx, slug, files, tags = []) {
    const remote = await createRemote(slug, files, tags);
    let source;
    try {
        source = await addSourceThroughSettings(ctx, slug, slug);
        await waitForSourceRow(ctx, source.key);
        return { ...source, slug, remote };
    } catch (error) {
        if (source) await removeSourceThroughSettings(ctx, source.key);
        await removeFixture(slug);
        throw error;
    }
}

async function addRelease(remote, kind, version, manifest) {
    const id = CATALOG_ID;
    const folder = kind === "toolset" ? `tools/${id}` : `site-extensions/${id}`;
    const file = kind === "toolset" ? "tools-manifest.json" : "manifest.json";
    const namespace = kind === "toolset" ? "tools" : "extensions";
    const target = path.join(remote.work, folder, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, manifest, "utf8");
    git(["-C", remote.work, "add", "--all"]);
    git(["-C", remote.work, "commit", "-m", `${kind} ${version}`]);
    const tag = `${namespace}/${id}/v${version}`;
    const commit = git(["-C", remote.work, "rev-parse", "HEAD"]);
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main"]);
    git(["-C", remote.work, "push", "origin", tag]);
    return { tag, commit };
}

async function cleanupSources(ctx, sources) {
    for (const source of [...sources].reverse()) {
        if (source.key) await removeSourceThroughSettings(ctx, source.key);
        await removeFixture(source.slug);
    }
}

function sourceResult(results, key) {
    return results.find((source) => source.sourceKey === key);
}

export default [
    test("loads toolset and extension summaries on demand, caches searches, and refreshes explicitly", async (ctx) => {
        const slug = `us2417-releases-${randomUUID()}`;
        const sources = [];
        try {
            const source = await addSource(ctx, slug, baseFiles());
            sources.push(source);
            const remote = source.remote;
            const toolStable = await addRelease(remote, "toolset", "1.0.0", toolManifest("1.0.0", ["TOKEN", "TOKEN", "API_KEY"]));
            const toolPrerelease = await addRelease(remote, "toolset", "2.0.0-beta.1", toolManifest("2.0.0-beta.1"));
            const mismatchedVersion = await addRelease(remote, "toolset", "1.2.0", toolManifest("9.9.9"));
            const mismatchedName = await addRelease(remote, "toolset", "1.3.0", JSON.stringify({
                schemaVersion: 1, name: "another-toolset", version: "1.3.0", description: "wrong identity",
                tools: [{ name: "echo", description: "Echo input", command: "node echo.js" }],
            }));
            const extensionStable = await addRelease(remote, "siteExtension", "1.0.0", extensionManifest("1.0.0"));
            const extensionPrerelease = await addRelease(remote, "siteExtension", "2.0.0-rc.1", extensionManifest("2.0.0-rc.1"));
            const extensionMismatch = await addRelease(remote, "siteExtension", "1.2.0", extensionManifest("9.9.9"));

            const tools = await ctx.call("tools.catalog.search", []);
            const toolEntry = sourceResult(tools, source.key).entries.find((entry) => entry.id === CATALOG_ID);
            ctx.expect(sourceResult(tools, source.key).error).toBe(null);
            ctx.expect(toolEntry.stable).toMatchObject({ tag: toolStable.tag, version: "1.0.0", commit: toolStable.commit });
            ctx.expect(toolEntry.prerelease).toMatchObject({ tag: toolPrerelease.tag, version: "2.0.0-beta.1", commit: toolPrerelease.commit });
            ctx.expect(toolEntry.releases.map((release) => release.version)).toEqual(["2.0.0-beta.1", "1.0.0"]);
            ctx.expect(toolEntry.releaseErrors.map((release) => release.tag)).toEqual([mismatchedVersion.tag, mismatchedName.tag]);
            ctx.expect(Object.hasOwn(toolEntry.tagCommits, mismatchedVersion.tag)).toBe(false);
            ctx.expect(toolEntry.stable.summary).toEqual({
                kind: "toolset", name: CATALOG_ID, description: "Echo input for the catalog test",
                tools: [{ name: "echo", description: "Echo input" }], envNames: ["TOKEN", "API_KEY"],
            });
            ctx.expect(JSON.stringify(toolEntry)).not.toContain("node echo.js");
            ctx.expect(JSON.stringify(toolEntry)).not.toContain("TOKEN_VALUE");

            const extensions = await ctx.call("siteExtensions.catalog.search", []);
            const extensionEntry = sourceResult(extensions, source.key).entries.find((entry) => entry.id === CATALOG_ID);
            ctx.expect(extensionEntry.stable).toMatchObject({ tag: extensionStable.tag, version: "1.0.0", commit: extensionStable.commit });
            ctx.expect(extensionEntry.prerelease).toMatchObject({ tag: extensionPrerelease.tag, version: "2.0.0-rc.1", commit: extensionPrerelease.commit });
            ctx.expect(extensionEntry.releaseErrors.map((release) => release.tag)).toContain(extensionMismatch.tag);
            ctx.expect(Object.hasOwn(extensionEntry.tagCommits, extensionMismatch.tag)).toBe(false);
            ctx.expect(extensionEntry.stable.summary).toEqual({
                kind: "siteExtension", name: "Shared Extension", description: "Synthetic extension summary",
                hosts: ["example.com"], fetchHosts: ["api.example.com"], requestRules: [{ match: "||ads.example.com^", action: "block" }],
            });
            ctx.expect(extensionEntry.sourceCount).toBe(1);

            const filtered = await ctx.call("tools.catalog.search", ["echo input"]);
            ctx.expect(sourceResult(filtered, source.key).entries.map((entry) => entry.id)).toEqual([CATALOG_ID]);
            ctx.expect((await ctx.call("tools.catalog.search", ["no matching metadata"])).find((item) => item.sourceKey === source.key).entries).toEqual([]);

            const unrefreshed = await addRelease(remote, "toolset", "1.1.0", toolManifest("1.1.0"));
            ctx.expect(sourceResult(await ctx.call("tools.catalog.search", []), source.key).entries[0].stable.version).toBe("1.0.0");
            const refreshed = await ctx.call("tools.catalog.refresh", []);
            ctx.expect(sourceResult(refreshed, source.key).entries[0].stable).toMatchObject({ tag: unrefreshed.tag, version: "1.1.0", commit: unrefreshed.commit });
            ctx.expect(sourceResult(await ctx.call("siteExtensions.catalog.refresh", []), source.key).entries[0].stable.version).toBe("1.0.0");
        } finally {
            await cleanupSources(ctx, sources);
        }
    }, { requires: ["launch", "git"] }),

    test("keeps source errors with good results and recalculates duplicate ownership after reordering and disabling", async (ctx) => {
        const prefix = `us2417-order-${randomUUID()}`;
        const sources = [];
        try {
            const first = await addSource(ctx, `${prefix}-first`, baseFiles());
            sources.push(first);
            const second = await addSource(ctx, `${prefix}-second`, baseFiles());
            sources.push(second);
            const bad = await addSource(ctx, `${prefix}-bad`, baseFiles({
                "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [
                    { id: CATALOG_ID, path: `tools/${CATALOG_ID}` },
                    { id: CATALOG_ID, path: `tools/${CATALOG_ID}` },
                ] }),
                "extensions-catalog.json": "{ malformed",
            }));
            sources.push(bad);
            const badExtension = await addSource(ctx, `${prefix}-bad-extension`, baseFiles({
                "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }),
                "extensions-catalog.json": JSON.stringify({ schemaVersion: 1, siteExtensions: [
                    { id: CATALOG_ID, path: `site-extensions/${CATALOG_ID}` },
                    { id: CATALOG_ID, path: `site-extensions/${CATALOG_ID}` },
                ] }),
            }));
            sources.push(badExtension);
            const badShape = await addSource(ctx, `${prefix}-bad-shape`, baseFiles({
                "tools-catalog.json": "{ malformed",
                "extensions-catalog.json": "{ malformed",
            }));
            sources.push(badShape);
            const missingExtension = baseFiles();
            missingExtension["tools-catalog.json"] = JSON.stringify({ schemaVersion: 1, toolsets: [] });
            delete missingExtension["extensions-catalog.json"];
            const missingKind = await addSource(ctx, `${prefix}-missing-extension`, missingExtension);
            sources.push(missingKind);
            const firstRemote = first.remote;
            const secondRemote = second.remote;
            await addRelease(firstRemote, "toolset", "1.0.0", toolManifest("1.0.0"));
            await addRelease(secondRemote, "toolset", "1.1.0", toolManifest("1.1.0"));

            let results = await ctx.call("tools.catalog.refresh", []);
            ctx.expect(sourceResult(results, first.key).entries[0]).toMatchObject({ primarySourceKey: first.key, sourceCount: 2 });
            ctx.expect(sourceResult(results, second.key).entries[0]).toMatchObject({ primarySourceKey: first.key, sourceCount: 2 });
            ctx.expect(sourceResult(results, bad.key).error.code).toBe("invalid-catalog");
            ctx.expect(sourceResult(results, badShape.key).error.code).toBe("invalid-catalog");
            ctx.expect(sourceResult(results, first.key).entries[0].stable.version).toBe("1.0.0");

            await repositoryMenuAction(ctx, second.key, "Move up");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => [...document.querySelectorAll('[data-part="repository-row"]')].map((row) => row.dataset.sourceKey)`),
                (keys) => keys.includes(second.key) && keys.includes(first.key) && keys.indexOf(second.key) < keys.indexOf(first.key));
            results = await ctx.call("tools.catalog.search", []);
            ctx.expect(sourceResult(results, second.key).entries[0]).toMatchObject({ primarySourceKey: second.key, sourceCount: 2 });
            await repositoryMenuAction(ctx, second.key, "Disable");
            await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => document.querySelector('[data-name="repositories-source-${second.key}"]')?.dataset.disabled`), (value) => value === "true");
            results = await ctx.call("tools.catalog.search", []);
            ctx.expect(sourceResult(results, second.key)).toBe(undefined);
            ctx.expect(sourceResult(results, first.key).entries[0]).toMatchObject({ primarySourceKey: first.key, sourceCount: 1 });

            const extensionResults = await ctx.call("siteExtensions.catalog.refresh", []);
            ctx.expect(sourceResult(extensionResults, bad.key).error.code).toBe("invalid-catalog");
            ctx.expect(sourceResult(extensionResults, badExtension.key).error.code).toBe("invalid-catalog");
            ctx.expect(sourceResult(extensionResults, badShape.key).error.code).toBe("invalid-catalog");
            ctx.expect(sourceResult(extensionResults, missingKind.key)).toMatchObject({ error: null, entries: [] });
            ctx.expect(sourceResult(extensionResults, first.key).entries[0].sourceCount).toBe(1);
        } finally {
            await cleanupSources(ctx, sources);
        }
    }, { requires: ["launch", "git"] }),

    test("prunes only tool tags and advances its private branch while preserving board state and other refs", async (ctx) => {
        const slug = `us2417-prune-${randomUUID()}`;
        const sources = [];
        try {
            const files = baseFiles({
                "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [{ id: "fixture-board", path: "boards/fixture-board" }] }),
                "boards/fixture-board/board-manifest.json": BOARD_MANIFEST,
                "boards/fixture-board/index.html": "synthetic board",
            });
            const source = await addSource(ctx, slug, files, ["fixture-board-v1.0.0"]);
            sources.push(source);
            const remote = source.remote;
            const tool = await addRelease(remote, "toolset", "1.0.0", toolManifest("1.0.0"));
            const extension = await addRelease(remote, "siteExtension", "1.0.0", extensionManifest("1.0.0"));
            const repo = repoPathFor(ctx, source.key);
            git(["--git-dir", repo, "config", "fetch.pruneTags", "true"]);
            await ctx.call("siteExtensions.catalog.search", []);
            await ctx.call("tools.catalog.search", []);
            git(["--git-dir", repo, "update-ref", "refs/persephone/installed/preserve", tool.commit]);
            const beforeResult = await readStoredResultText(ctx, source.key);
            const beforeRefs = await readRefs(repo);
            const boardBranchBefore = git(["--git-dir", repo, "rev-parse", "refs/heads/main"]);
            ctx.expect(beforeRefs).toContain("refs/persephone/on-demand/tools");
            ctx.expect(beforeRefs).toContain("refs/tags/extensions/shared-catalog-entry/v1.0.0");
            ctx.expect(beforeRefs).toContain("refs/tags/fixture-board-v1.0.0");
            ctx.expect(Object.hasOwn(sourceResult(await ctx.call("tools.catalog.search", []), source.key).entries[0].tagCommits, extension.tag)).toBe(false);

            git(["--git-dir", remote.bare, "update-ref", "-d", `refs/tags/${tool.tag}`]);
            await writeFile(path.join(remote.work, "README.md"), "advanced branch after tool release removal\n", "utf8");
            git(["-C", remote.work, "add", "README.md"]);
            git(["-C", remote.work, "commit", "-m", "advance catalog branch"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const advancedCommit = git(["-C", remote.work, "rev-parse", "HEAD"]);

            const refreshed = await ctx.call("tools.catalog.refresh", []);
            const afterRefs = await readRefs(repo);
            ctx.expect(sourceResult(refreshed, source.key).entries[0].releases.map((release) => release.tag)).not.toContain(tool.tag);
            ctx.expect(afterRefs).not.toContain(`refs/tags/${tool.tag}`);
            ctx.expect(git(["--git-dir", repo, "rev-parse", "refs/persephone/on-demand/tools"])).toBe(advancedCommit);
            ctx.expect(git(["--git-dir", repo, "rev-parse", "refs/heads/main"])).toBe(boardBranchBefore);
            ctx.expect(afterRefs).toContain("refs/persephone/installed/preserve");
            ctx.expect(git(["--git-dir", repo, "rev-parse", "refs/persephone/installed/preserve"])).toBe(tool.commit);
            ctx.expect(afterRefs).toContain(`refs/tags/${extension.tag}`);
            ctx.expect(afterRefs).toContain("refs/tags/fixture-board-v1.0.0");
            ctx.expect(await readStoredResultText(ctx, source.key)).toBe(beforeResult);
        } finally {
            await cleanupSources(ctx, sources);
        }
    }, { requires: ["launch", "git"] }),
];
