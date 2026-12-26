import { randomUUID } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { setTestGitIdentity } from "../../../helpers/catalog-items.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor } from "../../../helpers/git-catalog.mjs";
import { inDialog, screen, submit, closeDialog, openRelease, openPublishDialog, withPublishedToolset, versionValue, modeIn, tagRefs, makeExecutableRemotely, typeVersion, releaseDone } from "../release-helpers.mjs";

export default [
    test("US-2616 a new file with a shebang is executable, another is not", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, remote }) => {
            ctx.expect(modeIn(remote.bare, "refs/heads/main", `tools/${id}/run.sh`)).toBe("100755");
            ctx.expect(modeIn(remote.bare, "refs/heads/main", `tools/${id}/plain.txt`)).toBe("100644");
        }, { files: { "run.sh": "#!/bin/sh\necho fixture\n", "plain.txt": "plain\n" } });
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2616 a release keeps the mode of the repository, also after a rebase", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote, tag }) => {
            await makeExecutableRemotely(remote, `tools/${id}/tool.bin`);
            await writeFile(path.join(root, "fixture.js"), "process.stdout.write('changed');\n", "utf8");
            await openRelease(ctx, id);
            await releaseDone(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:tools/${id}/fixture.js`])).toContain("changed");
            ctx.expect(modeIn(remote.bare, `refs/tags/${tag}`, `tools/${id}/tool.bin`)).toBe("100755");
        }, { files: { "tool.bin": "binary fixture\n" } });
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2616 a release without local changes makes only a tag", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, remote, rev }) => {
            const tip = await makeExecutableRemotely(remote, `tools/${id}/tool.bin`);
            await openRelease(ctx, id);
            await typeVersion(ctx, "1.0.0");
            await releaseDone(ctx);
            ctx.expect(rev("refs/heads/main")).toBe(tip);
            ctx.expect(rev(`refs/tags/tools/${id}/v1.0.0^{}`)).toBe(tip);
            ctx.expect(modeIn(remote.bare, "refs/heads/main", `tools/${id}/tool.bin`)).toBe("100755");
        }, { files: { "tool.bin": "binary fixture\n" } });
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2616 publishing a folder that equals the repository links it", async (ctx) => {
        const slug = `us2616-equal-${randomUUID()}`;
        const id = `fixture-${randomUUID().slice(0, 8)}`;
        const parent = ctx.fixture(`us2616/${slug}`);
        const root = path.join(parent, id);
        const files = {
            "tools-manifest.json": JSON.stringify({ schemaVersion: 1, name: id, version: "1.0.0", tools: [{ name: "fixture", description: "Synthetic release fixture", command: "node fixture.js" }] }, null, 2),
            "fixture.js": "process.stdout.write('fixture');\n",
            "tool.bin": "binary fixture\n",
        };
        let source;
        try {
            const remote = await createRemote(slug, {
                "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] }),
                ...Object.fromEntries(Object.entries(files).map(([name, text]) => [`tools/${id}/${name}`, text])),
            });
            const tip = await makeExecutableRemotely(remote, `tools/${id}/tool.bin`);
            setTestGitIdentity(ctx);
            await ctx.app.fs.mkdir(parent);
            await ctx.app.fs.mkdir(root);
            for (const [name, text] of Object.entries(files)) await ctx.app.fs.write(path.join(root, name), text);
            await ctx.call("tools.createToolset", [id, parent], { dialog: true });
            await ctx.waitFor((active) => active.call("dialogs[0].title", [], { dialog: true }).catch(() => ""), (title) => title === "Register this toolset?");
            await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
            source = await addSourceThroughSettings(ctx, slug, slug);

            await openPublishDialog(ctx, id, slug);
            const published = await submit(ctx, "publish");
            ctx.expect(published.error).toBe("");
            ctx.expect(published.outcome).toContain("Completed successfully.");
            ctx.expect(git(["--git-dir", remote.bare, "rev-parse", "refs/heads/main"])).toBe(tip);
            const data = path.dirname(path.dirname(path.dirname(repoPathFor(ctx, source.key))));
            const records = JSON.parse(await readFile(path.join(data, "installedToolsets.json"), "utf8"));
            ctx.expect(records.find((record) => record.id === id)?.commit).toBe(tip);
        } finally {
            await closeDialog(ctx).catch(() => undefined);
            if (source) await removeSourceThroughSettings(ctx, source.key).catch(() => undefined);
            await removeFixture(slug).catch(() => undefined);
            try { await ctx.call("tools.unregisterToolset", [root]); } catch { /* The fixture may not have registered. */ }
            try { await ctx.app.fs.removeDir(parent, true); } catch { /* Fixture cleanup. */ }
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2616 on Linux the disk mode is sent", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote, tag }) => {
            await chmod(path.join(root, "gains.bin"), 0o755);
            await chmod(path.join(root, "loses.bin"), 0o644);
            await openRelease(ctx, id);
            await releaseDone(ctx);
            ctx.expect(modeIn(remote.bare, `refs/tags/${tag}`, `tools/${id}/gains.bin`)).toBe("100755");
            ctx.expect(modeIn(remote.bare, `refs/tags/${tag}`, `tools/${id}/loses.bin`)).toBe("100644");
        }, { files: { "gains.bin": "a\n", "loses.bin": "b\n" }, beforePublish: (root) => chmod(path.join(root, "loses.bin"), 0o755) });
    }, { requires: ["launch", "git", "linux"] }),

    test("US-2617 the dialog suggests the raised manifest version and is finished after done", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote }) => {
            const file = path.join(root, "tools-manifest.json");
            const manifest = JSON.parse(await readFile(file, "utf8"));
            manifest.version = "1.1.0";
            await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
            await openRelease(ctx, id);
            ctx.expect(await versionValue(ctx)).toBe("1.1.0");
            await releaseDone(ctx);
            ctx.expect(tagRefs(remote.bare)).toBe(`refs/tags/tools/${id}/v1.1.0`);
            // Cancel is disabled while the dialog still works.
            await ctx.waitFor((active) => screen(active, `() => document.querySelector('${inDialog("catalog-publish-cancel")}')?.disabled !== true`), Boolean, { dialog: true, timeout: 30000 });
            ctx.expect(await screen(ctx, `() => document.querySelector('${inDialog("catalog-release-toolset")}').disabled`)).toBe(true);
        });
    }, { requires: ["launch", "git"] }),
];
