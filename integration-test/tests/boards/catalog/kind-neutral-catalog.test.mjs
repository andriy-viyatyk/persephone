import { randomUUID } from "node:crypto";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    addSourceThroughSettings,
    createEmptyRemote,
    createRemote,
    git,
    readRefs,
    removeFixture,
    removeSourceThroughSettings,
    repoPathFor,
    withSource,
    refreshSourceThroughSettings,
} from "../../helpers/git-catalog.mjs";
const RELEASE_MANIFEST = JSON.stringify({
    schemaVersion: 1,
    id: "fixture-board",
    name: "Fixture board",
    version: "1.0.0",
    minBridgeVersion: "1.30.0",
    permissions: { execute: false, service: false, fileSystem: false, openExternal: false, appScripting: false,
        network: false, clipboardRead: false, camera: false, microphone: false, computerAudio: false,
        geolocation: false, notifications: false, themes: false },
}, null, 2);

const emptyToolCatalog = JSON.stringify({ schemaVersion: 1, toolsets: [{ id: "fixture-tool", path: "tools/fixture-tool" }] });
const emptyExtensionCatalog = JSON.stringify({ schemaVersion: 1, siteExtensions: [{ id: "fixture-extension", path: "site-extensions/fixture-extension" }] });

export default [
    test("Search filters boards by the selected repository and preserves the legacy tab alias", async (ctx) => {
        const firstSlug = `us2425-first-${randomUUID()}`;
        const secondSlug = `us2425-second-${randomUUID()}`;
        const files = (id) => ({
            "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [{ id, path: `boards/${id}` }] }),
            [`boards/${id}/board-manifest.json`]: RELEASE_MANIFEST.replaceAll("fixture-board", id).replace("Fixture board", id),
            [`boards/${id}/index.html`]: "fixture",
        });
        await createRemote(firstSlug, files("us2425-first"), ["us2425-first-v1.0.0"]);
        await createRemote(secondSlug, files("us2425-second"), ["us2425-second-v1.0.0"]);
        let first; let second;
        try {
            first = await addSourceThroughSettings(ctx, firstSlug, "First repository");
            second = await addSourceThroughSettings(ctx, secondSlug, "Second repository");
            await ctx.app.pages.showToolsHubPage({ tab: "repositories" });
            await ctx.app.pages["tools-hub-page"].editor.setTab("repositories");
            ctx.expect(await ctx.app.pages["tools-hub-page"].editor.activeTab).toBe("search");
            await ctx.app.window.screen.click(`[data-name="repositories-source-${first.key}"]`);
            const text = () => ctx.app.window.screen.evaluate("() => document.querySelector('[data-part=search-body]')?.textContent ?? ''");
            await ctx.waitFor(text, (value) => value.includes("us2425-first"));
            ctx.expect(await text()).not.toContain("us2425-second");
            await ctx.app.window.screen.click('[data-name="repositories-all"]');
            await ctx.waitFor(text, (value) => value.includes("us2425-first") && value.includes("us2425-second"));
        } finally {
            if (second) await removeSourceThroughSettings(ctx, second.key);
            if (first) await removeSourceThroughSettings(ctx, first.key);
            await removeFixture(firstSlug); await removeFixture(secondSlug);
        }
    }, { requires: ["launch", "git"] }),

    test("tools-only catalogs are accepted and their tags stay out of the initial clone and board refresh", async (ctx) => {
        const slug = `us2416-tools-${randomUUID()}`;
        const fixtureSlug = slug;
        const files = { "tools-catalog.json": emptyToolCatalog, "extensions-catalog.json": emptyExtensionCatalog, "README.md": "fixture" };
        await withSource(ctx, slug, slug, fixtureSlug, files, ["tools/fixture-tool/v1.0.0", "extensions/fixture-extension/v1.0.0"], async (source) => {
            const repo = repoPathFor(ctx, source.key);
            const initialRefs = await readRefs(repo);
            ctx.expect(initialRefs.filter((ref) => ref.includes("/tools/") || ref.includes("/extensions/")).sort()).toEqual([]);
            const result = await refreshSourceThroughSettings(ctx, source.key);
            const refs = await readRefs(repo);
            ctx.expect(result.result.boards).toEqual([]);
            ctx.expect(Object.keys(result.result.tagCommits).filter((tag) => tag.startsWith("tools/") || tag.startsWith("extensions/"))).toEqual([]);
            ctx.expect(refs.filter((ref) => ref.startsWith("refs/tags/tools/") || ref.startsWith("refs/tags/extensions/"))).toEqual([]);
            ctx.expect((await ctx.app.boards.searchPublished()).filter((entry) => entry.sourceKey === source.key)).toEqual([]);
        });
    }, { requires: ["launch", "git"] }),

    test("board tags are fetched and pruned when the upstream release tag is removed", async (ctx) => {
        const slug = `us2416-prune-${randomUUID()}`;
        const fixtureSlug = slug;
        const files = {
            "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [{ id: "fixture-board", path: "boards/fixture-board" }] }),
            "boards/fixture-board/board-manifest.json": RELEASE_MANIFEST,
            "boards/fixture-board/index.html": "fixture",
        };
        await withSource(ctx, slug, slug, fixtureSlug, files, ["fixture-board-v1.0.0"], async (source, remote) => {
            const repo = repoPathFor(ctx, source.key);
            ctx.expect(await readRefs(repo)).toContain("refs/tags/fixture-board-v1.0.0");
            git(["--git-dir", remote.bare, "update-ref", "-d", "refs/tags/fixture-board-v1.0.0"]);
            const result = await refreshSourceThroughSettings(ctx, source.key);
            ctx.expect(await readRefs(repo)).not.toContain("refs/tags/fixture-board-v1.0.0");
            ctx.expect(result.result.deletedTags.map((item) => item.tag)).toContain("fixture-board-v1.0.0");
        });
    }, { requires: ["launch", "git"] }),

    test("pre-existing tools and extensions refs survive board refresh and stay out of results", async (ctx) => {
        const slug = `us2416-preserve-${randomUUID()}`;
        const fixtureSlug = slug;
        await withSource(ctx, slug, slug, fixtureSlug,
            { "tools-catalog.json": emptyToolCatalog, "extensions-catalog.json": emptyExtensionCatalog, "README.md": "fixture" },
            ["tools/fixture-tool/v1.0.0", "extensions/fixture-extension/v1.0.0"], async (source, remote) => {
                const repo = repoPathFor(ctx, source.key);
                git(["--git-dir", repo, "update-ref", "refs/tags/tools/fixture-tool/v1.0.0", remote.commit]);
                git(["--git-dir", repo, "update-ref", "refs/tags/extensions/fixture-extension/v1.0.0", remote.commit]);
                const result = await refreshSourceThroughSettings(ctx, source.key);
                const refs = await readRefs(repo);
                ctx.expect(refs).toContain("refs/tags/tools/fixture-tool/v1.0.0");
                ctx.expect(refs).toContain("refs/tags/extensions/fixture-extension/v1.0.0");
                ctx.expect(Object.keys(result.result.tagCommits).filter((tag) => tag.startsWith("tools/") || tag.startsWith("extensions/"))).toEqual([]);
                ctx.expect(result.result.boards).toEqual([]);
            });
    }, { requires: ["launch", "git"] }),

    test("a source with no catalog file is added and lists nothing", async (ctx) => {
        const slug = `us2416-empty-${randomUUID()}`;
        const fixtureSlug = slug;
        await createRemote(fixtureSlug, { "README.md": "no catalog" });
        let source;
        try {
            source = await addSourceThroughSettings(ctx, slug, slug);
            const status = await ctx.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"repositories-status\\\"]')?.textContent ?? ''");
            ctx.expect(status).toContain("Added");
            ctx.expect(await ctx.app.window.screen.evaluate("() => Boolean(document.querySelector('[data-name=\"tools-hub-footer\"] [data-name=\"repositories-status\"]'))")).toBe(true);
            ctx.expect(await ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector('[data-name="repositories-source-${source.key}"]'))`)).toBe(true);
            for (const kind of ["tools", "siteExtensions"]) {
                const own = (await ctx.call(`${kind === "tools" ? "tools" : "siteExtensions"}.catalog.search`, [])).find((item) => item.sourceKey === source.key);
                ctx.expect(own).toMatchObject({ catalogPresent: false, entries: [], error: null });
            }
        } finally {
            if (source) await removeSourceThroughSettings(ctx, source.key);
            await removeFixture(fixtureSlug);
        }
    }, { requires: ["launch", "git"] }),

    test("a repository with no commits is rejected with the first-commit hint", async (ctx) => {
        const slug = `us2416-nocommits-${randomUUID()}`;
        await createEmptyRemote(slug);
        const source = await addSourceThroughSettings(ctx, slug, slug);
        try {
            const failure = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"repositories-status\\\"]')?.textContent ?? ''"),
                (text) => text.includes("The repository has no commits yet."),
                { timeout: 30000 },
            );
            ctx.expect(failure).not.toContain("Detail:");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-name="repositories-source-${source.key}"]')`)).toBe(true);
        } finally {
            await removeFixture(slug);
        }
    }, { requires: ["launch", "git"] }),

    test("malformed board catalog remains an error when another catalog is present", async (ctx) => {
        const slug = `us2416-malformed-${randomUUID()}`;
        const fixtureSlug = slug;
        await createRemote(fixtureSlug, { "catalog.json": "{ malformed", "tools-catalog.json": emptyToolCatalog });
        const source = await addSourceThroughSettings(ctx, slug, slug);
        try {
            const failure = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate("() => document.querySelector('[data-name=\\\"repositories-status\\\"]')?.textContent ?? ''"),
                (text) => text.toLowerCase().includes("catalog.json is invalid"),
                { timeout: 30000 },
            );
            ctx.expect(failure.toLowerCase()).toContain("invalid");
            ctx.expect(await ctx.app.window.screen.evaluate(`() => !document.querySelector('[data-name="repositories-source-${source.key}"]')`)).toBe(true);
            const profileDirectory = path.dirname(ctx.fixture("."));
            ctx.expect(await ctx.app.fs.exists(path.join(profileDirectory, "data", "board-sources", source.key))).toBe(false);
        } finally {
            await removeFixture(fixtureSlug);
        }
    }, { requires: ["launch", "git"] }),
];
