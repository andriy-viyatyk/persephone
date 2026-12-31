import { execFile } from "node:child_process";
import { promises as nodeFs, symlinkSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import { isLinux, isWindows } from "../../../../src/shared/platform.ts";
import { test } from "../../../lib/context.mjs";
import {
    answerInputDialog,
    deniedReadCode,
    denyRead,
    dialogText,
    elementShown,
    elementText,
    explorerRowRef,
    explorerTreeRows,
    focusedButton,
    moveToTrashLabel,
    rowLine,
    waitForExplorerEntry,
} from "../../helpers/sidebar-helpers.mjs";
import { closePage } from "../helpers.mjs";
import { withUserClipboard } from "../../helpers/clipboard.mjs";
import { BREADCRUMB_PART, closeToasts, TRY_AGAIN } from "../../helpers/ui-parts.mjs";
import { removeFixtureDirectory } from "../../helpers/cleanup.mjs";
import { makeJunction, removeJunction } from "../../helpers/linked-items.mjs";

export { restoreClipboard as afterEach } from "../../helpers/clipboard.mjs";

export const alone = "clipboard";

/** The root and the folders below it; the button for parts that have no room is there too, hidden. */
const FOLDER_PATH_PART = `[data-name="category-breadcrumb"] ${BREADCRUMB_PART}`;

function rowRef(snapshot, name) {
    const ref = rowLine(snapshot, name)?.match(/\bref=(e\d+)\b/u)?.[1];
    if (!ref) throw new Error(`Could not find the Folder View row for ${name}.`);
    return ref;
}

async function snapshotRowRef(ctx, root, name) {
    const snapshot = await ctx.waitFor(
        (activeContext) => activeContext.app.window.screen.snapshot({ interactive: true, root }),
        (value) => Boolean(rowLine(value, name)),
    );
    return rowRef(snapshot, name);
}

async function openFolderView(ctx, workspaceParent, folderName) {
    const page = await ctx.app.pages.openFile(workspaceParent);
    const pageId = page.id;
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[pageId].panels.explorer,
        Boolean,
    );
    const ref = await snapshotRowRef(ctx, '[data-type="tree-provider-view"]', folderName);
    await ctx.app.window.screen.click({ ref }, { clickCount: 2 });
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[pageId].editor.id,
        (id) => id === "category-view",
    );
    return pageId;
}

async function openContextMenu(ctx, root, name) {
    const ref = await snapshotRowRef(ctx, root, name);
    await ctx.call("window.screen.click", [{ ref }, { button: "right" }], { dialog: true });
    await ctx.waitFor(
        (activeContext) => activeContext.call("menus[0].items", undefined, { dialog: true }),
        (items) => Array.isArray(items),
    );
}

async function chooseMenuAction(ctx, actionId) {
    return ctx.call("menus[0].click", [actionId], { dialog: true });
}

async function chooseViewMode(ctx, pageId, mode) {
    await ctx.call("window.screen.click", ['[data-name="folder-view-mode"]'], { dialog: true });
    await ctx.waitFor(
        (activeContext) => activeContext.call("menus[0].items", undefined, { dialog: true }),
        (items) => items.some((item) => item.id === mode),
    );
    await ctx.call("menus[0].click", [mode], { dialog: true });
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[pageId].editor.viewMode,
        (viewMode) => viewMode === mode,
    );
}

async function closeOpenMenu(ctx) {
    try {
        await ctx.call("menus[0].close", [], { dialog: true });
    } catch {
        // No menu is open.
    }
}

export default [
    test("Folder View keeps case-distinct filenames separate through rename", async (ctx) => {
        const folder = ctx.fixture("us-2205/folder-case-identity");
        const workspaceParent = path.join(folder, "workspace");
        const projectPath = path.join(workspaceParent, "project");
        const useCaseOnlyNames = isLinux && !isWindows;
        const firstName = useCaseOnlyNames ? "Case.txt" : "first.txt";
        const secondName = useCaseOnlyNames ? "case.txt" : "second.txt";
        const renamedName = useCaseOnlyNames ? "Renamed.txt" : "renamed-first.txt";
        const filePath = (name) => path.join(projectPath, name);
        const openedPageIds = [];
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(projectPath, { recursive: true });
            await nodeFs.writeFile(filePath(firstName), "First file contents.\n");
            await nodeFs.writeFile(filePath(secondName), "Second file contents.\n");
            pageId = await openFolderView(ctx, workspaceParent, "project");

            const items = await ctx.app.pages[pageId].editor.items;
            ctx.expect(items.some((item) => item.title === firstName)).toBe(true);
            ctx.expect(items.some((item) => item.title === secondName)).toBe(true);

            await openContextMenu(ctx, '[data-type="category-view"]', firstName);
            await chooseMenuAction(ctx, "rename");
            await answerInputDialog(ctx, renamedName, "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath(renamedName)), Boolean);
            ctx.expect(await nodeFs.readFile(filePath(renamedName), "utf8")).toBe("First file contents.\n");
            ctx.expect(await nodeFs.readFile(filePath(secondName), "utf8")).toBe("Second file contents.\n");
            ctx.expect(await ctx.app.fs.exists(filePath(firstName))).toBe(false);
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (currentItems) => currentItems.some((item) => item.title === renamedName)
                    && currentItems.some((item) => item.title === secondName)
                    && !currentItems.some((item) => item.title === firstName),
            );

            const firstPage = await ctx.app.pages.openFile(filePath(renamedName));
            openedPageIds.push(firstPage.id);
            const secondPage = await ctx.app.pages.openFile(filePath(secondName));
            openedPageIds.push(secondPage.id);
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.app.pages[firstPage.id].content,
                (content) => content === "First file contents.\n",
            )).toBe("First file contents.\n");
            ctx.expect(await ctx.waitFor(
                (activeContext) => activeContext.app.pages[secondPage.id].content,
                (content) => content === "Second file contents.\n",
            )).toBe("Second file contents.\n");
        } finally {
            await closeOpenMenu(ctx);
            for (const openedPageId of openedPageIds) await closePage(ctx, openedPageId);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("pages.openFolder opens a plain folder as an Explorer page and editorless pages cannot be saved", async (ctx) => {
        const fixture = ctx.fixture("us-2124/open-folder");
        const projectPath = path.join(fixture, "project");
        const filePath = path.join(projectPath, "notes.txt");
        let folderPageId;
        let workspacePageId;
        try {
            await removeFixtureDirectory(ctx, fixture);
            await ctx.app.fs.mkdir(projectPath);
            await ctx.app.fs.write(filePath, "Folder open fixture.\n");

            const page = await ctx.app.pages.openFolder(projectPath);
            folderPageId = page?.id;
            ctx.expect(Boolean(folderPageId)).toBe(true);
            // US-2266: a folder no editor claims opens as an editorless workspace page with an Explorer panel.
            const folderPage = await ctx.app.pages[folderPageId];
            ctx.expect(folderPage.editor).toBe(null);
            ctx.expect(path.normalize(folderPage.workspaceFolder)).toBe(path.normalize(projectPath));

            let fileError = "";
            try {
                await ctx.app.pages.openFolder(filePath);
            } catch (error) {
                fileError = String(error);
            }
            ctx.expect(fileError).toContain("pages.openFile");

            workspacePageId = (await ctx.app.pages.openFile(projectPath)).id;
            let saveError = "";
            try {
                await ctx.app.pages[workspacePageId].save();
            } catch (error) {
                saveError = String(error);
            }
            ctx.expect(saveError).toContain("no file content to save");
        } finally {
            await closePage(ctx, workspacePageId);
            await closePage(ctx, folderPageId);
            await removeFixtureDirectory(ctx, fixture);
        }
    }),

    test("Folder View lists a fixture folder and supports breadcrumb, Back, and Forward", async (ctx) => {
        const folder = ctx.fixture("us-2072/folder-navigation");
        const workspaceParent = ctx.fixture("us-2072/folder-navigation/workspace");
        const projectPath = ctx.fixture("us-2072/folder-navigation/workspace/project");
        const nestedPath = ctx.fixture("us-2072/folder-navigation/workspace/project/nested");
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await ctx.app.fs.mkdir(projectPath);
            await ctx.app.fs.mkdir(path.join(nestedPath, "deeper"));
            await ctx.app.fs.write(path.join(projectPath, "top.txt"), "Top level fixture.\n");
            await ctx.app.fs.write(path.join(nestedPath, "inside.txt"), "Nested fixture.\n");
            await ctx.app.fs.write(path.join(nestedPath, "deeper", "leaf.txt"), "Deep fixture.\n");

            pageId = await openFolderView(ctx, workspaceParent, "project");
            const editor = ctx.app.pages[pageId].editor;
            ctx.expect(await editor.providerType).toBe("file");
            ctx.expect(await editor.rootPath).toBe(workspaceParent);
            ctx.expect(await editor.categoryPath).toBe(projectPath);
            const rootItems = await editor.items;
            ctx.expect(rootItems.map((item) => [item.title, item.isDirectory])).toEqual([
                ["..", true], // FileTreeProvider adds a parent row below the provider root
                ["nested", true],
                ["top.txt", false],
            ]);
            ctx.expect(await editor.viewMode).toBe("list");

            const breadcrumb = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot({ root: '[data-name="category-breadcrumb"]' }),
                (snapshot) => snapshot.includes("project"),
            );
            ctx.expect(breadcrumb).toContain("project");
            const breadcrumbParts = await ctx.app.window.screen.evaluate(
                `() => Array.from(document.querySelectorAll('${FOLDER_PATH_PART}')).map((part) => ({ text: part.textContent, current: part.getAttribute("aria-current") === "location" }))`,
            );
            ctx.expect(breadcrumbParts.length).toBe(2);
            ctx.expect(breadcrumbParts[0].current).toBe(false);
            ctx.expect(breadcrumbParts[1]).toEqual({ text: "project", current: true });
            await ctx.app.window.screen.click(FOLDER_PATH_PART, { nth: 0 });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === workspaceParent);

            const projectRef = await snapshotRowRef(ctx, '[data-type="category-view"]', "project");
            await ctx.app.window.screen.click({ ref: projectRef }, { clickCount: 2 });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === projectPath);
            const nestedRef = await snapshotRowRef(ctx, '[data-type="category-view"]', "nested");
            await ctx.app.window.screen.click({ ref: nestedRef }, { clickCount: 2 });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === nestedPath);
            ctx.expect((await editor.items).map((item) => [item.title, item.isDirectory])).toEqual([
                ["..", true], // FileTreeProvider adds a parent row below the provider root
                ["deeper", true],
                ["inside.txt", false],
            ]);
            await ctx.app.pages[pageId].history.back();
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === projectPath);
            await ctx.app.pages[pageId].history.forward();
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === nestedPath);
        } finally {
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("Folder View switches list and tile layouts and remembers each folder mode", async (ctx) => {
        const folder = ctx.fixture("us-2072/folder-view-modes");
        const workspaceParent = ctx.fixture("us-2072/folder-view-modes/workspace");
        const projectPath = ctx.fixture("us-2072/folder-view-modes/workspace/project");
        const nestedPath = ctx.fixture("us-2072/folder-view-modes/workspace/project/nested");
        let pageId;
        let projectMode;
        let nestedMode;
        try {
            await removeFixtureDirectory(ctx, folder);
            await ctx.app.fs.mkdir(nestedPath);
            await ctx.app.fs.write(path.join(projectPath, "first.txt"), "First fixture.\n");
            await ctx.app.fs.write(path.join(nestedPath, "second.txt"), "Second fixture.\n");
            pageId = await openFolderView(ctx, workspaceParent, "project");
            projectMode = await ctx.app.pages[pageId].editor.viewMode;

            await chooseViewMode(ctx, pageId, "tiles-landscape");
            const nestedRef = await snapshotRowRef(ctx, '[data-type="category-view"]', "nested");
            await ctx.app.window.screen.click({ ref: nestedRef }, { clickCount: 2 });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === nestedPath);
            nestedMode = await ctx.app.pages[pageId].editor.viewMode;
            // A subfolder without its own choice inherits the nearest parent folder's mode (FolderViewModeService).
            ctx.expect(nestedMode).toBe("tiles-landscape");

            await chooseViewMode(ctx, pageId, "list");
            await ctx.app.pages[pageId].history.back();
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === projectPath);
            ctx.expect(await ctx.app.pages[pageId].editor.viewMode).toBe("tiles-landscape");
            await ctx.app.pages[pageId].history.forward();
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === nestedPath);
            ctx.expect(await ctx.app.pages[pageId].editor.viewMode).toBe("list");
        } finally {
            if (pageId) {
                try {
                    const currentPath = await ctx.app.pages[pageId].editor.categoryPath;
                    if (currentPath === nestedPath && nestedMode) await chooseViewMode(ctx, pageId, nestedMode);
                    if (currentPath !== projectPath) {
                        await ctx.app.pages[pageId].history.back();
                        await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (path) => path === projectPath);
                    }
                    if (projectMode) await chooseViewMode(ctx, pageId, projectMode);
                } catch {
                    // Keep cleanup from replacing the test's original assertion or error.
                }
            }
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("Folder View creates, renames, and deletes local fixture items", async (ctx) => {
        const folder = ctx.fixture("us-2072/folder-operations");
        const workspaceParent = ctx.fixture("us-2072/folder-operations/workspace");
        const projectPath = ctx.fixture("us-2072/folder-operations/workspace/project");
        const filePath = (name) => path.join(projectPath, name);
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await ctx.app.fs.write(filePath("source.txt"), "Copy this fixture.\n");
            pageId = await openFolderView(ctx, workspaceParent, "project");

            await openContextMenu(ctx, '[data-type="category-view"]', "source.txt");
            await chooseMenuAction(ctx, "new-file");
            await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
                (snapshot) => snapshot.includes("textbox"),
            );
            await answerInputDialog(ctx, "created.txt", "Create");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("created.txt")), Boolean);
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.items, (items) => items.some((item) => item.title === "created.txt"));

            await openContextMenu(ctx, '[data-type="category-view"]', "source.txt");
            await chooseMenuAction(ctx, "new-folder");
            await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
                (snapshot) => snapshot.includes("textbox"),
            );
            await answerInputDialog(ctx, "created-folder", "Create");
            await ctx.waitFor((activeContext) => activeContext.app.fs.stat(filePath("created-folder")), (stat) => stat.exists && stat.isDirectory);
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (items) => items.some((item) => item.title === "created-folder" && item.isDirectory),
            );

            await openContextMenu(ctx, '[data-type="category-view"]', "created-folder");
            await chooseMenuAction(ctx, "rename");
            await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
                (snapshot) => snapshot.includes("textbox"),
            );
            await answerInputDialog(ctx, "renamed-folder", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.stat(filePath("renamed-folder")), (stat) => stat.exists && stat.isDirectory);
            ctx.expect((await ctx.app.fs.stat(filePath("created-folder"))).exists).toBe(false);
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (items) => items.some((item) => item.title === "renamed-folder" && item.isDirectory)
                    && !items.some((item) => item.title === "created-folder"),
            );

            await openContextMenu(ctx, '[data-type="category-view"]', "created.txt");
            await chooseMenuAction(ctx, "rename");
            await ctx.waitFor(
                (activeContext) => activeContext.callText("window.screen.snapshot", [{ interactive: true }], { dialog: true }),
                (snapshot) => snapshot.includes("textbox"),
            );
            await answerInputDialog(ctx, "renamed.txt", "Rename");
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("renamed.txt")), Boolean);
            ctx.expect(await ctx.app.fs.exists(filePath("created.txt"))).toBe(false);
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (items) => items.some((item) => item.title === "renamed.txt" && !item.isDirectory)
                    && !items.some((item) => item.title === "created.txt"),
            );

            await openContextMenu(ctx, '[data-type="category-view"]', "renamed.txt");
            await chooseMenuAction(ctx, "delete");
            await ctx.waitFor(
                (activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""),
                (title) => title.length > 0,
            );
            const deleteButtons = await ctx.call("dialogs[0].buttons", undefined, { dialog: true });
            ctx.expect(deleteButtons).toContain(moveToTrashLabel);
            await ctx.call("dialogs[0].click", [moveToTrashLabel], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("renamed.txt")), (exists) => exists === false);
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (items) => !items.some((item) => item.title === "renamed.txt"),
            );

        } finally {
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("Folder View copies and moves local fixture items with the OS file clipboard", async (ctx) => {
        await withUserClipboard(ctx, async () => {
            const folder = ctx.fixture("us-2072/folder-clipboard-operations");
            const workspaceParent = ctx.fixture("us-2072/folder-clipboard-operations/workspace");
            const projectPath = ctx.fixture("us-2072/folder-clipboard-operations/workspace/project");
            const destinationPath = path.join(projectPath, "destination");
            const filePath = (name) => path.join(projectPath, name);
            let pageId;
            try {
                await removeFixtureDirectory(ctx, folder);
                await ctx.app.fs.mkdir(destinationPath);
                await ctx.app.fs.write(filePath("source.txt"), "Copy this fixture.\n");
                await ctx.app.fs.write(filePath("move.txt"), "Move this fixture.\n");
                pageId = await openFolderView(ctx, workspaceParent, "project");

                await openContextMenu(ctx, '[data-type="category-view"]', "source.txt");
                await chooseMenuAction(ctx, "copy");
                await openContextMenu(ctx, '[data-type="category-view"]', "destination");
                await chooseMenuAction(ctx, "paste");
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(path.join(destinationPath, "source.txt")), Boolean);
                ctx.expect(await ctx.app.fs.exists(filePath("source.txt"))).toBe(true);

                await openContextMenu(ctx, '[data-type="category-view"]', "move.txt");
                await chooseMenuAction(ctx, "cut");
                await openContextMenu(ctx, '[data-type="category-view"]', "destination");
                await chooseMenuAction(ctx, "paste");
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(path.join(destinationPath, "move.txt")), Boolean);
                await ctx.waitFor((activeContext) => activeContext.app.fs.exists(filePath("move.txt")), (exists) => exists === false);
            } finally {
                await closeOpenMenu(ctx);
                await closePage(ctx, pageId);
                await removeFixtureDirectory(ctx, folder);
            }
        });
    }, { requires: ["desktop", "windows"] }),

    test("Archive Folder View lists a nested category and exposes no write actions", async (ctx) => {
        const folder = ctx.fixture("us-2072/archive-folder-view");
        const archivePath = ctx.fixture("us-2072/archive-folder-view/sample.zip");
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await ctx.app.fs.mkdir(folder);
            const zip = new JSZip();
            zip.file("nested/inside.txt", "Archive fixture.\n");
            await nodeFs.writeFile(archivePath, await zip.generateAsync({ type: "nodebuffer" }));

            const page = await ctx.app.pages.openFile(archivePath);
            pageId = page.id;
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.id, (id) => id === "archive-view");
            const nestedRef = await snapshotRowRef(ctx, '[data-name="archive-root"]', "nested");
            await ctx.app.window.screen.click({ ref: nestedRef });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.id, (id) => id === "category-view");
            const editor = ctx.app.pages[pageId].editor;
            ctx.expect(await editor.providerType).toBe("archive");
            ctx.expect(await editor.categoryPath).toContain("nested");
            const items = await editor.items;
            ctx.expect(items.map((item) => [item.title, item.isDirectory])).toEqual([["..", true], ["inside.txt", false]]);

            await openContextMenu(ctx, '[data-type="category-view"]', "inside.txt");
            const menuItems = await ctx.call("menus[0].items", undefined, { dialog: true });
            const mutatingActions = ["rename", "delete", "new-file", "new-folder", "cut", "copy", "paste"];
            ctx.expect(menuItems.some((item) => mutatingActions.includes(item.id))).toBe(false);
            await ctx.call("menus[0].close", [], { dialog: true });

            await editor.openItem(items[0]);
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.categoryPath, (current) => current === "");
            const rootItems = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (current) => current.some((item) => item.title === "nested"),
            );
            ctx.expect(rootItems.some((item) => item.title === "..")).toBe(false);
        } finally {
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("a folder that cannot be read says so in the tree and on its page", async (ctx) => {
        const folder = "us-2471/denied-folder";
        const target = ctx.fixture("us-2471/denied-target");   // outside the root, so no event reaches the watcher
        const link = ctx.fixture(`${folder}/locked`);
        let fixture;
        let restore;
        try {
            removeJunction(link);
            await removeFixtureDirectory(ctx, target);
            await nodeFs.mkdir(target, { recursive: true });
            await nodeFs.writeFile(path.join(target, "secret.txt"), "Secret.\n");
            // The junction is made before the page opens: a tree that is still reading a new entry can drop an expand.
            await removeFixtureDirectory(ctx, ctx.fixture(folder));
            await nodeFs.mkdir(ctx.fixture(folder), { recursive: true });
            await nodeFs.writeFile(ctx.fixture(`${folder}/open.txt`), "Open.\n");
            makeJunction(ctx, target, link);
            const pageId = (await ctx.app.pages.openFile(ctx.fixture(folder))).id;
            fixture = { pageId, pageRoot: ctx.handle(ctx.app.pages[pageId]) };
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].panels.explorer, Boolean);
            await waitForExplorerEntry(ctx, pageId, "locked");
            restore = await denyRead(target);

            await fixture.pageRoot.panels.explorer.expand(link);
            await ctx.waitFor(() => elementShown(ctx, TRY_AGAIN), Boolean,
                { timeout: 10000, message: "the tree row of the denied folder offers Retry" });

            await ctx.app.window.screen.click({ ref: await explorerRowRef(ctx, "locked") });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.id, (id) => id === "category-view");
            const message = await ctx.waitFor(() => elementText(ctx, '[data-type="category-view"] .cv-error'), Boolean,
                { message: "the folder page shows the error" });
            ctx.expect(message).toContain(deniedReadCode);
            ctx.expect(await elementShown(ctx, '[data-name="folder-view-retry"]')).toBe(true);

            await restore();
            restore = undefined;
            // The folder is a junction to outside the watched root: no file event, so only Retry brings the listing.
            await ctx.app.window.screen.click('[data-name="folder-view-retry"]');
            // The page itself, not `editor.items`, which lists the folder anew on every read.
            await ctx.waitFor(() => elementText(ctx, '[data-type="category-view"]'), (text) => text?.includes("secret.txt"),
                { message: "the folder page lists the folder after Retry" });
            await ctx.app.window.screen.click(TRY_AGAIN);
            await ctx.waitFor(() => explorerTreeRows(ctx), (rows) => rows.includes("secret.txt"));
            await ctx.waitFor(() => elementShown(ctx, TRY_AGAIN), (shown) => !shown);
        } finally {
            if (restore) await restore();
            await closePage(ctx, fixture?.pageId);
            removeJunction(link);   // before any recursive delete
            await removeFixtureDirectory(ctx, ctx.fixture(folder));
            await removeFixtureDirectory(ctx, target);
        }
    }),

    test("Folder View never treats the parent row as an item", async (ctx) => {
        const folder = ctx.fixture("us-2445/parent-row");
        const workspaceParent = ctx.fixture("us-2445/parent-row/workspace");
        const projectPath = ctx.fixture("us-2445/parent-row/workspace/project");
        const sourcePath = path.join(projectPath, "src");
        const keepPath = path.join(projectPath, "keep.txt");
        const firstName = "persephone-ui-test-a.txt";
        const secondName = "persephone-ui-test-b.txt";
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(sourcePath, { recursive: true });
            await nodeFs.mkdir(path.join(projectPath, "empty"), { recursive: true });
            await nodeFs.writeFile(keepPath, "Keep.\n");
            await nodeFs.writeFile(path.join(sourcePath, firstName), "a\n");
            await nodeFs.writeFile(path.join(sourcePath, secondName), "b\n");
            pageId = await openFolderView(ctx, workspaceParent, "project");
            const openSubfolder = async (name) => {
                const ref = await snapshotRowRef(ctx, '[data-type="category-view"]', name);
                await ctx.app.window.screen.click({ ref }, { clickCount: 2 });
                await ctx.waitFor(
                    (activeContext) => activeContext.app.pages[pageId].editor.categoryPath,
                    (current) => current === path.join(projectPath, name),
                );
            };
            // Keys go to whatever has the focus: no `target`, as a user presses them.
            const press = (key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
            const evaluate = (body) => ctx.call("window.screen.evaluate", [body], { dialog: true });
            const footerText = () => evaluate("() => document.querySelector('[data-name=category-footer]')?.textContent ?? ''");
            const dialogText = () => evaluate("() => document.querySelector('[data-type=dialog]')?.textContent ?? ''");

            await openSubfolder("src");
            await openContextMenu(ctx, '[data-type="category-view"]', "..");
            const menuItems = await ctx.call("menus[0].items", undefined, { dialog: true });
            const menuIds = menuItems.map((item) => item.id);
            ctx.expect(menuIds.includes("new-file")).toBe(true);
            ctx.expect(menuIds.filter((id) => ["delete", "rename", "cut", "copy"].includes(id))).toEqual([]);
            await closeOpenMenu(ctx);

            ctx.expect(await evaluate("() => ['link-row-delete', 'link-row-edit'].map((name) => document.querySelectorAll(`[data-type=category-view] [data-name=${name}]`).length)")).toEqual([2, 2]);

            const firstRef = await snapshotRowRef(ctx, '[data-type="category-view"]', firstName);
            await ctx.app.window.screen.click({ ref: firstRef });
            ctx.expect(await evaluate("() => Boolean(document.activeElement?.closest('[data-type=category-view]'))")).toBe(true);
            await press("Control+a");
            await ctx.waitFor(footerText, (text) => text.includes("selected"));
            ctx.expect(await footerText()).toContain("2 selected");
            await press("Delete");
            await ctx.waitFor(dialogText, (text) => text.length > 0);
            ctx.expect(await dialogText()).toContain("2 items");
            await ctx.call("dialogs[0].click", [moveToTrashLabel], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (items) => items.length === 1,
            );
            ctx.expect(await ctx.app.fs.exists(path.join(sourcePath, firstName))).toBe(false);
            ctx.expect(await ctx.app.fs.exists(path.join(sourcePath, secondName))).toBe(false);
            ctx.expect(await nodeFs.readFile(keepPath, "utf8")).toBe("Keep.\n");
            ctx.expect((await nodeFs.stat(sourcePath)).isDirectory()).toBe(true);

            await ctx.app.pages[pageId].history.back();
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.categoryPath,
                (current) => current === projectPath,
            );
            await openSubfolder("empty");
            const parentRef = await snapshotRowRef(ctx, '[data-type="category-view"]', "..");
            await ctx.app.window.screen.click({ ref: parentRef });
            await press("Control+a");
            await press("Delete");
            ctx.expect(await dialogText()).toBe("");
            ctx.expect((await footerText()).includes("selected")).toBe(false);
            ctx.expect(await nodeFs.readFile(keepPath, "utf8")).toBe("Keep.\n");
        } finally {
            try {
                await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            } catch {
                // No dialog is open.
            }
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("Folder View asks once for items that cannot go to the bin", async (ctx) => {
        const folder = ctx.fixture("us-2447/folder-view");
        const workspaceParent = ctx.fixture("us-2447/folder-view/workspace");
        const projectPath = ctx.fixture("us-2447/folder-view/workspace/project");
        const smallFiles = ["persephone-ui-test-e.txt", "persephone-ui-test-f.txt"].map((name) => path.join(projectPath, name));
        const hugeName = "persephone-ui-test-bin-huge.bin";
        const hugePath = path.join(projectPath, hugeName);
        const press = (key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(projectPath, { recursive: true });
            for (const file of smallFiles) await nodeFs.writeFile(file, "small\n");
            // 4 TiB that takes no disk space: larger than any Recycle Bin.
            await nodeFs.writeFile(hugePath, "");
            await promisify(execFile)("fsutil", ["sparse", "setflag", hugePath]);
            await nodeFs.truncate(hugePath, 4 * 1024 ** 4);
            pageId = await openFolderView(ctx, workspaceParent, "project");

            const ref = await snapshotRowRef(ctx, '[data-type="category-view"]', path.basename(smallFiles[0]));
            await ctx.app.window.screen.click({ ref });
            await press("Control+a");
            await press("Delete");
            await ctx.waitFor(() => dialogText(ctx), (text) => text.includes("3 items"));
            ctx.expect(await dialogText(ctx)).toContain(isWindows ? "to the Recycle Bin?" : "to Trash?");
            await ctx.call("dialogs[0].click", [moveToTrashLabel], { dialog: true });

            await ctx.waitFor(() => dialogText(ctx), (text) => text.includes("permanently"));
            const text = await dialogText(ctx);
            ctx.expect(text).toContain("cannot be undone");
            ctx.expect(text).toContain(hugeName);
            // The name stands on its own line.
            const shown = await ctx.call("window.screen.evaluate", ["() => document.querySelector('[data-type=dialog]').innerText"], { dialog: true });
            ctx.expect(shown.split(/\r?\n/).includes(hugeName)).toBe(true);
            ctx.expect(text.includes(path.basename(smallFiles[0]))).toBe(false);
            ctx.expect(text.includes(path.basename(smallFiles[1]))).toBe(false);
            await ctx.waitFor(() => focusedButton(ctx), (label) => label === "Cancel");
            await press("Enter");
            await ctx.waitFor(() => dialogText(ctx), (value) => value === "");

            for (const file of smallFiles) ctx.expect(await ctx.app.fs.exists(file)).toBe(false);
            ctx.expect((await nodeFs.stat(hugePath)).size).toBe(4 * 1024 ** 4);
        } finally {
            try {
                await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            } catch {
                // No dialog is open.
            }
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await nodeFs.rm(hugePath, { force: true });
            await removeFixtureDirectory(ctx, folder);
        }
    }, { requires: ["windows"] }),

    test("Folder View refuses to delete outside the tree root", async (ctx) => {
        const folder = ctx.fixture("us-2445/outside-root");
        const workspaceParent = ctx.fixture("us-2445/outside-root/workspace");
        const outsidePath = ctx.fixture("us-2445/outside-root/outside");
        const files = ["persephone-ui-test-c.txt", "persephone-ui-test-d.txt"]
            .map((name) => path.join(outsidePath, name));
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(path.join(workspaceParent, "project"), { recursive: true });
            await nodeFs.mkdir(outsidePath, { recursive: true });
            for (const file of files) await nodeFs.writeFile(file, "outside\n");
            pageId = await openFolderView(ctx, workspaceParent, "project");
            const url = await ctx.app.pages[pageId].editor.sourceUrl;
            const link = JSON.stringify({ type: "file", url, category: outsidePath });
            await ctx.app.pages.navigatePageTo(pageId, "tree-category://v1." + Buffer.from(link).toString("base64"));
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.categoryPath,
                (current) => current === outsidePath,
            );
            const fileRef = await snapshotRowRef(ctx, '[data-type="category-view"]', path.basename(files[0]));
            await ctx.app.window.screen.click({ ref: fileRef });
            await ctx.call("window.screen.pressKey", ["Control+a"], { dialog: true });
            await ctx.call("window.screen.pressKey", ["Delete"], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.call("dialogs[0].buttons", undefined, { dialog: true }),
                (buttons) => buttons.includes(moveToTrashLabel),
            );
            // Everything a failing run could delete must be inside the isolated work copy.
            ctx.expect(path.resolve(outsidePath).startsWith(path.resolve(ctx.fixture("us-2445")) + path.sep)).toBe(true);
            await ctx.call("dialogs[0].click", [moveToTrashLabel], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.call("window.screen.evaluate", ["() => document.body.textContent"], { dialog: true }),
                (text) => text.includes("could not be deleted"),
            );
            for (const file of files) ctx.expect(await nodeFs.readFile(file, "utf8")).toBe("outside\n");
        } finally {
            await closeToasts(ctx); // it lies over the rows and the toolbar of the next page
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),

    test("a filtered folder page counts and names only the shown items", async (ctx) => {
        const folder = ctx.fixture("us-2577/folder-view");
        const workspaceParent = ctx.fixture("us-2577/folder-view/workspace");
        const projectPath = ctx.fixture("us-2577/folder-view/workspace/project");
        const names = ["hidden-note.txt", "shown-one.txt", "shown-two.txt"];
        const press = (key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
        const footerText = () => ctx.call("window.screen.evaluate",
            ["() => document.querySelector('[data-name=category-footer]')?.textContent ?? ''"], { dialog: true });
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(projectPath, { recursive: true });
            for (const name of names) await nodeFs.writeFile(path.join(projectPath, name), name);
            pageId = await openFolderView(ctx, workspaceParent, "project");

            const ref = await snapshotRowRef(ctx, '[data-type="category-view"]', names[0]);
            await ctx.app.window.screen.click({ ref });
            await press("Control+a");
            await ctx.waitFor(footerText, (text) => text.includes("3 selected"));
            await ctx.app.window.screen.type('[data-name="category-search-host"] input', "shown");
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot({ interactive: true, root: '[data-type="category-view"]' }),
                (snapshot) => !rowLine(snapshot, names[0]),
            );
            ctx.expect(await footerText()).toContain("2 selected");

            await openContextMenu(ctx, '[data-type="category-view"]', names[1]);
            await chooseMenuAction(ctx, "delete");
            await ctx.waitFor(() => dialogText(ctx), (text) => text.includes("2 items"));
            const question = await dialogText(ctx);
            ctx.expect(question).toContain(names[1]);
            ctx.expect(question).toContain(names[2]);
            ctx.expect(question).not.toContain(names[0]);
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            for (const name of names) ctx.expect(await nodeFs.readFile(path.join(projectPath, name), "utf8")).toBe(name);
        } finally {
            try {
                await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            } catch {
                // No dialog is open.
            }
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            await removeFixtureDirectory(ctx, folder);
        }
    }),
    test("Folder View opens a junction as a folder", async (ctx) => {
        const folder = ctx.fixture("us-2578/folder-link");
        const workspaceParent = ctx.fixture("us-2578/folder-link/workspace");
        const projectPath = ctx.fixture("us-2578/folder-link/workspace/project");
        const outsidePath = ctx.fixture("us-2578/folder-link/outside");
        const linkPath = path.join(projectPath, "linked");
        let pageId;
        try {
            await removeFixtureDirectory(ctx, folder);
            await nodeFs.mkdir(projectPath, { recursive: true });
            await nodeFs.mkdir(outsidePath, { recursive: true });
            await nodeFs.writeFile(path.join(outsidePath, "inner.txt"), "inner");
            await nodeFs.writeFile(path.join(projectPath, "a.txt"), "a");
            symlinkSync(outsidePath, linkPath, "junction");
            pageId = await openFolderView(ctx, workspaceParent, "project");
            await chooseViewMode(ctx, pageId, "list");
            const items = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.items,
                (value) => value.length === 3);
            ctx.expect(items.slice(1).map((item) => item.title)).toEqual(["linked", "a.txt"]);
            await ctx.waitFor(() => elementShown(ctx, '[data-type="category-view"] [data-link-mark]'), Boolean,
                { timeout: 5000, message: "the list row of the link has the mark" });

            await chooseViewMode(ctx, pageId, "tiles-landscape");
            await ctx.waitFor(() => ctx.call("window.screen.evaluate",
                [`() => [...document.querySelectorAll('[data-type="category-view"] [data-name="link-tile"]')]
                    .filter((tile) => tile.parentElement.title.endsWith("linked (link)") && tile.children[2].querySelector("svg"))
                    .length`], { dialog: true }), (count) => count > 0,
                { timeout: 5000, message: "the tile of the link has the badge and says that it is a link" });

            // A tile is named by its tooltip.
            const ref = await snapshotRowRef(ctx, '[data-type="category-view"]', "linked (link)");
            await ctx.app.window.screen.click({ ref }, { clickCount: 2 });
            await ctx.waitFor((activeContext) => activeContext.app.pages[pageId].editor.items,
                (value) => value.some((item) => item.title === "inner.txt"));
        } finally {
            await closeOpenMenu(ctx);
            await closePage(ctx, pageId);
            // The junction itself, never through it.
            await nodeFs.unlink(linkPath).catch((error) => { if (error.code !== "ENOENT") throw error; });
            await removeFixtureDirectory(ctx, folder);
        }
    }, { requires: ["windows"] }),

];
