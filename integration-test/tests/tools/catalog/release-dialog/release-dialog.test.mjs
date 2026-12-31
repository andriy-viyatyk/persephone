import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { pushRemoteChange, writeRemoteFile } from "../../../helpers/board-publish.mjs";
import { addSourceThroughSettings, createRemote, git, readRefs, removeFixture, removeSourceThroughSettings, repoPathFor, repositoryMenuAction, togglePublishFile } from "../../../helpers/git-catalog.mjs";
import { DIALOG, inDialog, FILE_ROWS, screen, click, waitDialog, submit, closeDialog, openRelease, withPublishedToolset, withInstalledToolset, fileRows, changedRows, errorOf, tagRefs, releaseDone } from "../release-helpers.mjs";

export default [
    test("the Release dialog of a toolset has a notes field, no repository list, and writes the notes to the tag", async (ctx) => {
        await withInstalledToolset(ctx, async ({ id, root, remote, tag }) => {
            const notes = "Synthetic release notes.";
            await ctx.app.fs.write(path.join(root, "added.txt"), "A new file for the release.\n");
            await openRelease(ctx, id);
            ctx.expect(await screen(ctx, "() => Boolean(document.querySelector('[data-name=\"catalog-publish-toolset-source\"]'))")).toBe(false);
            const field = '[data-name="catalog-toolset-release-notes"]';
            ctx.expect(await screen(ctx, `() => document.querySelector('${field}')?.getAttribute('aria-placeholder') ?? ''`)).toBe("Release notes (optional)");
            ctx.expect(await screen(ctx, `() => document.querySelector('${DIALOG}').textContent`)).toContain("Review untracked files (");
            // Key by key, as a person types: the text must not move the cursor between characters.
            await ctx.call("window.screen.type", [field, notes, { slowly: true }], { dialog: true });
            ctx.expect(await screen(ctx, `() => document.querySelector('${field}').textContent`)).toBe(notes);
            const released = await submit(ctx, "release");
            ctx.expect(released.error).toBe("");
            ctx.expect(released.outcome).toContain("Completed successfully.");
            ctx.expect(git(["--git-dir", remote.bare, "for-each-ref", "--format=%(contents)", `refs/tags/${tag}`])).toBe(notes);
        });
    }, { requires: ["launch", "git"] }),

    test("Release again after a pushed release could not be linked finds its own tag", async (ctx) => {
        await withInstalledToolset(ctx, async ({ id, remote, source, readRecord, tag, rev }) => {
            // A held lock on the installed pin makes the link step fail after the push has landed.
            const repo = repoPathFor(ctx, source.key);
            const pin = (await readRefs(repo)).find((ref) => ref.startsWith("refs/persephone/installed/"));
            const lock = path.join(repo, `${pin}.lock`);
            await mkdir(path.dirname(lock), { recursive: true });
            // The app removes a lock that nobody holds. 0x10000000 is libuv's UV_FS_O_EXLOCK: on Windows the open file
            // cannot be renamed; on Linux any open handle counts. The old date skips the app's wait for a young ref lock.
            const holder = await open(lock, constants.O_RDWR | constants.O_CREAT | (process.platform === "win32" ? 0x10000000 : 0));
            try {
                await holder.utimes(new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
                await openRelease(ctx, id);
                const failed = await submit(ctx, "release");
                ctx.expect(failed.error).toContain("could not be linked");
                await closeDialog(ctx);
            } finally {
                await holder.close();
                await rm(lock, { force: true });
            }
            const releaseCommit = rev(`refs/tags/${tag}^{}`);
            ctx.expect(rev("refs/heads/main")).toBe(releaseCommit);

            // Somebody else pushes to the same branch before the retry.
            git(["-C", remote.work, "pull", "--ff-only", "origin", "main"]);
            await writeFile(path.join(remote.work, "catalog-note.txt"), "Synthetic unrelated commit.\n", "utf8");
            git(["-C", remote.work, "add", "catalog-note.txt"]);
            git(["-C", remote.work, "commit", "-m", "unrelated commit"]);
            git(["-C", remote.work, "push", "origin", "main"]);
            const tip = rev("refs/heads/main");

            await openRelease(ctx, id);
            const retried = await submit(ctx, "release");
            ctx.expect(retried.error).toBe("");
            ctx.expect(retried.outcome).toContain("Completed successfully.");
            ctx.expect(rev("refs/heads/main")).toBe(tip);
            ctx.expect(rev(`refs/tags/${tag}^{}`)).toBe(releaseCommit);
            const record = await readRecord();
            ctx.expect(record.ref).toEqual({ kind: "release", tag });
            ctx.expect(record.version).toBe("1.0.1");
            ctx.expect(record.commit).toBe(releaseCommit);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2616 Release lists changed tracked files without a checkbox and sends only the ticked untracked", async (ctx) => {
        await withInstalledToolset(ctx, async ({ id, root, remote, tag }) => {
            await ctx.app.fs.write(path.join(root, "config.json"), "{ \"value\": 2 }\n");
            await rm(path.join(root, "old.txt"));
            await ctx.app.fs.write(path.join(root, "added.txt"), "A new file.\n");
            await openRelease(ctx, id);
            ctx.expect(await fileRows(ctx)).toEqual(["added.txt"]);
            const rows = (await changedRows(ctx)).sort((left, right) => left.text.localeCompare(right.text));
            ctx.expect(rows.map((row) => row.change)).toEqual(["modified", "deleted"]);
            ctx.expect(rows[0].text).toContain("config.json");
            ctx.expect(rows[1].text).toContain("old.txt");
            await togglePublishFile(ctx, FILE_ROWS, "added.txt");
            await releaseDone(ctx);
            const files = git(["--git-dir", remote.bare, "ls-tree", "-r", "--name-only", `refs/tags/${tag}`, "--", `tools/${id}`]).split(/\r?\n/);
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:tools/${id}/config.json`])).toContain("2");
            ctx.expect(files).not.toContain(`tools/${id}/old.txt`);
            ctx.expect(files).not.toContain(`tools/${id}/added.txt`);
        }, { files: { "config.json": "{ \"value\": 1 }\n", "old.txt": "old\n" } });
    }, { requires: ["launch", "git"] }),

    test("US-2616 a file changed after the review is not sent until reviewed", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote, tag, rev }) => {
            await openRelease(ctx, id);
            const tip = await pushRemoteChange(remote, "disjoint item change",
                (work) => writeRemoteFile(work, `tools/${id}/remote.txt`, "from somebody else\n"));
            await writeFile(path.join(root, "fixture.js"), "process.stdout.write('changed');\n", "utf8");
            const refused = await submit(ctx, "release");
            ctx.expect(refused.error).toContain("The files changed after this list was made");
            ctx.expect(tagRefs(remote.bare)).toBe("");
            ctx.expect(rev("refs/heads/main")).toBe(tip);
            // No rebase ran: the remote's file is not in the folder.
            ctx.expect(await stat(path.join(root, "remote.txt")).then(() => true, () => false)).toBe(false);
            await waitDialog(ctx);
            ctx.expect((await changedRows(ctx)).some((row) => row.text.includes("fixture.js"))).toBe(true);
            await releaseDone(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:tools/${id}/fixture.js`])).toContain("changed");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2616 a ticked ignored folder row is released", async (ctx) => {
        await withInstalledToolset(ctx, async ({ id, root, remote, tag }) => {
            await mkdir(path.join(root, "data"), { recursive: true });
            await writeFile(path.join(root, "data", "x.txt"), "local data\n", "utf8");
            await openRelease(ctx, id);
            ctx.expect(await fileRows(ctx)).toContain("data/");
            await togglePublishFile(ctx, FILE_ROWS, "data/");
            await releaseDone(ctx);
            ctx.expect(git(["--git-dir", remote.bare, "show", `refs/tags/${tag}:tools/${id}/data/x.txt`])).toBe("local data");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a toolset removed from the catalog is not released", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, remote, rev }) => {
            const tip = await pushRemoteChange(remote, "remove the toolset",
                (work) => writeRemoteFile(work, "tools-catalog.json", JSON.stringify({ schemaVersion: 1, toolsets: [] })));
            await openRelease(ctx, id);
            await submit(ctx, "release");
            ctx.expect(rev("refs/heads/main")).toBe(tip);
            ctx.expect(tagRefs(remote.bare)).toBe("");
            ctx.expect(await errorOf(ctx)).toContain("no longer lists this item");
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 a toolset release that cannot write its manifest says it was pushed", async (ctx) => {
        await withPublishedToolset(ctx, async ({ id, root, remote, tag, rev, readRecord }) => {
            const file = path.join(root, "tools-manifest.json");
            const mode = (await stat(file)).mode;
            try {
                await chmod(file, 0o444);
                await openRelease(ctx, id);
                const failed = await submit(ctx, "release");
                ctx.expect(failed.error).toContain("could not be linked");
                await closeDialog(ctx);
            } finally {
                await chmod(file, mode);
            }
            const commit = rev(`refs/tags/${tag}^{}`);
            await openRelease(ctx, id);
            await releaseDone(ctx);
            ctx.expect(rev("refs/heads/main")).toBe(commit);
            ctx.expect(tagRefs(remote.bare)).toBe(`refs/tags/${tag}`);
            ctx.expect((await readRecord()).commit).toBe(commit);
        });
    }, { requires: ["launch", "git"] }),

    test("US-2617 an unreachable other repository does not hold the dialog or Repository Refresh", async (ctx) => {
        await withInstalledToolset(ctx, async ({ id, remote, source }) => {
            const slug = `us2617-silent-${randomUUID()}`;
            const sockets = new Set();
            const server = net.createServer((socket) => { sockets.add(socket); socket.on("error", () => undefined); });
            await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
            let second;
            try {
                await createRemote(slug, {
                    "catalog.json": JSON.stringify({ schemaVersion: 1, boards: [] }),
                    "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [] }),
                });
                second = await addSourceThroughSettings(ctx, slug, slug);
                await ctx.call("tools.catalog.refresh", []);
                git(["--git-dir", repoPathFor(ctx, second.key), "config", "remote.origin.url", `http://127.0.0.1:${server.address().port}/silent.git`]);

                await openRelease(ctx, id);
                await click(ctx, inDialog("catalog-release-toolset"));
                await ctx.waitFor((active) => screen(active, "() => document.querySelector('[data-name=\"catalog-publish-outcome\"]')?.textContent ?? ''"),
                    (text) => text.includes("Completed successfully."), { dialog: true, timeout: 30000 });
                await ctx.waitFor((active) => screen(active, `() => document.querySelector('${inDialog("catalog-publish-cancel")}')?.disabled !== true`), Boolean, { dialog: true, timeout: 30000 });
                await closeDialog(ctx);

                const added = `us2617-added-${randomUUID().slice(0, 8)}`;
                await pushRemoteChange(remote, "add a toolset", async (work) => {
                    const catalog = JSON.parse(await readFile(path.join(work, "tools-catalog.json"), "utf8"));
                    catalog.toolsets.push({ id: added, path: `tools/${added}` });
                    await writeRemoteFile(work, "tools-catalog.json", JSON.stringify(catalog));
                    await writeRemoteFile(work, `tools/${added}/tools-manifest.json`, JSON.stringify({ schemaVersion: 1, name: added, version: "1.0.0", tools: [] }));
                });
                git(["-C", remote.work, "tag", `tools/${added}/v1.0.0`]);
                git(["-C", remote.work, "push", "origin", `tools/${added}/v1.0.0`]);
                await ctx.app.pages.showToolsHubPage({ tab: "search" });
                const row = `[data-name="repositories-source-${source.key}"]`;
                await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => Boolean(document.querySelector('${row}'))`), Boolean);
                await ctx.app.window.screen.click(row);
                await repositoryMenuAction(ctx, source.key, "Refresh");
                await ctx.waitFor((active) => active.app.window.screen.evaluate("() => document.querySelector('[data-part=\"repository-details\"]')?.textContent ?? ''"),
                    (text) => text.includes("2 toolsets"), { timeout: 30000 });
            } finally {
                for (const socket of sockets) socket.destroy();
                await new Promise((resolve) => server.close(resolve));
                await closeDialog(ctx).catch(() => undefined);
                if (second) await removeSourceThroughSettings(ctx, second.key);
                await removeFixture(slug);
            }
        });
    }, { requires: ["launch", "git"] }),
];
