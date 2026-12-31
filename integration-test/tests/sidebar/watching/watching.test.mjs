import { cpSync, promises as nodeFs, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import JSZip from "jszip";
import { test } from "../../../lib/context.mjs";
import {
    closePages,
    elementShown,
    elementText,
    explorerRowRef,
    explorerTreeRows,
    openExplorerFixture,
    selectedExplorerRows,
} from "../../helpers/sidebar-helpers.mjs";
import { shellPagePath } from "../../helpers/shell-helpers.mjs";
import { TRY_AGAIN } from "../../helpers/ui-parts.mjs";

export default [
    test("Explorer refreshes an expanded folder after outside create, delete, and rename", async (ctx) => {
        const folder = "us-2042-watching/outside-changes";
        const folderPath = ctx.fixture(folder);
        const originalPath = ctx.fixture(`${folder}/watched/original.txt`);
        const createdPath = ctx.fixture(`${folder}/watched/created.txt`);
        const renamedPath = ctx.fixture(`${folder}/watched/renamed.txt`);
        await ctx.app.fs.removeDir(folderPath, true);

        const fixture = await openExplorerFixture(ctx, folder, {
            "watched/original.txt": "Present before the external changes.\n",
        });
        try {
            const watchedFolder = ctx.fixture(`${folder}/watched`);
            await fixture.pageRoot.panels.explorer.expand(watchedFolder);
            const initialTree = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "original.txt"'),
            );
            ctx.expect(initialTree).toContain('treeitem "original.txt"');
            ctx.expect(initialTree.includes('treeitem "created.txt"')).toBe(false);

            await ctx.app.fs.write(createdPath, "Created outside Persephone.\n");
            const afterCreate = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "created.txt"'),
            );
            ctx.expect(afterCreate).toContain('treeitem "created.txt"');

            await ctx.app.fs.delete(createdPath);
            const afterDelete = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => !snapshot.includes('treeitem "created.txt"'),
            );
            ctx.expect(afterDelete.includes('treeitem "created.txt"')).toBe(false);

            await ctx.app.fs.rename(originalPath, renamedPath);
            const afterRename = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }]),
                (snapshot) => snapshot.includes('treeitem "renamed.txt"')
                    && !snapshot.includes('treeitem "original.txt"'),
            );
            ctx.expect(afterRename).toContain('treeitem "renamed.txt"');
            ctx.expect(afterRename.includes('treeitem "original.txt"')).toBe(false);
            ctx.expect(await ctx.app.fs.exists(renamedPath)).toBe(true);
        } finally {
            await closePages(ctx, [fixture.pageId]);
        }
    }),

    test("a missing Explorer root shows an error and recovers", async (ctx) => {
        const folder = "us-2471/missing-root";
        const root = ctx.fixture(folder);
        const away = `${root}-away`;
        let pageId;
        const waitForError = async () => {
            await ctx.waitFor(() => elementShown(ctx, '[data-name="tree-provider-error"]'), Boolean,
                { timeout: 15000, message: "the tree shows the error panel" });
            ctx.expect(await elementText(ctx, '[data-name="tree-provider-error"]')).toContain("ENOENT");
        };
        const waitForRow = (name) => ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes(name),
            { timeout: 15000, message: `the tree shows ${name}` });
        // Windows reports no event when a watched root is renamed, only when it is deleted: keep a copy
        // aside, delete the root, and put the copy back with one rename.
        const takeRootAway = () => {
            cpSync(root, away, { recursive: true });
            rmSync(root, { recursive: true, force: true, maxRetries: 5 });
        };
        try {
            rmSync(away, { recursive: true, force: true });
            const fixture = await openExplorerFixture(ctx, folder, {
                "sub/inner.txt": "Inner.\n",
                "top.txt": "Top.\n",
            });
            pageId = fixture.pageId;
            await fixture.pageRoot.panels.explorer.expand(ctx.fixture(`${folder}/sub`));
            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "inner.txt") });
            await ctx.waitFor(() => selectedExplorerRows(ctx), (rows) => rows.join() === "inner.txt");

            takeRootAway();
            await waitForError();

            renameSync(away, root);
            await waitForRow("inner.txt");
            await ctx.waitFor(() => selectedExplorerRows(ctx), (rows) => rows.join() === "inner.txt");

            takeRootAway();
            await waitForError();
            await ctx.restartApp();
            await waitForError();

            renameSync(away, root);
            await ctx.app.window.screen.click('[data-name="tree-provider-retry"]');
            await waitForRow("inner.txt");

            writeFileSync(ctx.fixture(`${folder}/later.txt`), "Later.\n");
            await waitForRow("later.txt");
        } finally {
            await closePages(ctx, [pageId]);
            rmSync(away, { recursive: true, force: true });
            rmSync(root, { recursive: true, force: true });
        }
    }, { requires: ["launch"] }),

    test("a file that became a folder is shown as a folder", async (ctx) => {
        const folder = "us-2471/type-change";
        const swap = ctx.fixture(`${folder}/watched/swap`);
        let pageId;
        try {
            const fixture = await openExplorerFixture(ctx, folder, {
                "watched/swap": "A file first.\n",
                "watched/keep.txt": "Keep.\n",
            });
            pageId = fixture.pageId;
            const explorer = fixture.pageRoot.panels.explorer;
            await explorer.expand(ctx.fixture(`${folder}/watched`));
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("swap"));

            // One synchronous block: the next relist sees only the final state.
            rmSync(swap);
            mkdirSync(swap);
            writeFileSync(ctx.fixture(`${folder}/watched/added.txt`), "Added.\n");

            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("added.txt"),
                { timeout: 15000, message: "the watched folder lists added.txt" });
            writeFileSync(ctx.fixture(`${folder}/watched/swap/child.txt`), "Child.\n");
            await explorer.expand(swap);
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("child.txt"),
                { message: "swap is a folder row and opens" });
            ctx.expect(await elementShown(ctx, TRY_AGAIN)).toBe(false);
        } finally {
            await closePages(ctx, [pageId]);
            rmSync(ctx.fixture(folder), { recursive: true, force: true });
        }
    }),

    test("an .asar file created and deleted in an open folder shows in the Explorer", async (ctx) => {
        const folder = "us-2508/asar-watch";
        const archive = ctx.fixture(`${folder}/watched/made.asar`);
        let pageId;
        // The test process may run on Electron, whose patched fs refuses an `.asar` file that is not an archive.
        const removeArchive = () => {
            const noAsar = process.noAsar;
            process.noAsar = true;
            try { rmSync(archive, { force: true }); } finally { process.noAsar = noAsar; }
        };
        try {
            removeArchive();
            const fixture = await openExplorerFixture(ctx, folder, { "watched/keep.txt": "Keep.\n" });
            pageId = fixture.pageId;
            await fixture.pageRoot.panels.explorer.expand(ctx.fixture(`${folder}/watched`));
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("keep.txt"));

            // Plain text under the archive extension, and no other file: nothing else makes the tree relist.
            writeFileSync(archive, "Not an archive.\n");
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("made.asar"),
                { timeout: 15000, message: "the tree shows the new .asar file" });
            removeArchive();
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => !rows.includes("made.asar"),
                { timeout: 15000, message: "the deleted .asar file leaves the tree" });
        } finally {
            await closePages(ctx, [pageId]);
            removeArchive();
            rmSync(ctx.fixture(folder), { recursive: true, force: true });
        }
    }),

    test("ZIP archive opens as a browsable tree and an entry opens with its content", async (ctx) => {
        const folder = "us-2042-watching/archive-browse";
        const folderPath = ctx.fixture(folder);
        const archivePath = ctx.fixture(`${folder}/notes.zip`);
        const expectedContent = "Text from inside the ZIP archive.\n";
        await ctx.app.fs.removeDir(folderPath, true);
        await ctx.app.fs.mkdir(folderPath);

        const zip = new JSZip();
        zip.file("hello.txt", expectedContent);
        await nodeFs.writeFile(archivePath, await zip.generateAsync({ type: "nodebuffer" }));

        let archivePageId;
        try {
            const archivePage = await ctx.app.pages.openFile(archivePath);
            archivePageId = archivePage.id;
            const archiveRoot = ctx.app.pages[archivePageId];
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[archivePageId].editor.id, (id) => id === "archive-view")).toBe("archive-view");

            const entries = await archiveRoot.editor.listEntries();
            ctx.expect(entries.some((entry) => entry.path === "hello.txt" && !entry.isDirectory)).toBe(true);
            const archiveTree = await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{
                    root: '[data-name="archive-root"]',
                    interactive: true,
                }]),
                (snapshot) => snapshot.includes('treeitem "hello.txt"'),
            );
            ctx.expect(archiveTree).toContain('treeitem "hello.txt"');

            const entryLine = archiveTree.split("\n").find((line) => line.includes('treeitem "hello.txt"'));
            const entryRef = entryLine?.match(/\bref=(e\d+)\b/)?.[1] ?? entryLine?.match(/\b(e\d+)\s+treeitem\b/)?.[1];
            if (!entryRef) throw new Error("Could not find the ZIP entry's window-screen ref.");
            await ctx.app.window.screen.click({ ref: entryRef });
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[archivePageId].editor.id, (id) => id === "monaco")).toBe("monaco");
            ctx.expect(await ctx.callText(shellPagePath(archivePageId, "content"))).toBe(expectedContent);
        } finally {
            await closePages(ctx, [archivePageId]);
        }
    }),
];
