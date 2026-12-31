import { test } from "../../../lib/context.mjs";
import { dialogText } from "../../helpers/sidebar-helpers.mjs";
import { closePendingDialog, closeShellPage } from "../../helpers/shell-helpers.mjs";
import { withSaveDialogAnswer } from "../../helpers/save-dialog.mjs";
import { CLEAR_INPUT, FIELD_LIST, isFieldOpen } from "../../helpers/ui-parts.mjs";
import {
    activate, answerDialog, center, chooseMenuItem, cleanUp, clickElement, drag, dropOn, evaluate, expandTreeRow,
    focusTree, isModified, linkRow, linkTitles, markToasts, newToastText, openLinksPage, pressKey, readCollection,
    rightClick, sample, save, saveAndRead, screenSnapshot, startDrag, treeRow, waitForDialog, waitForElement,
} from "./helpers.mjs";

const link = (id, title, category = "", extra = {}) => ({
    id, title, href: `https://example.com/${title.toLowerCase()}`, category, tags: [], ...extra,
});

const collection = (links, state = {}) => JSON.stringify({ links, state }, null, 2) + "\n";

/** A collection of its own folder, so tests share no file. */
const openCollection = (ctx, folder, links, state) =>
    openLinksPage(ctx, `us-2470/${folder}`, "collection.link.json", collection(links, state));

const categoriesByTitle = (saved) => Object.fromEntries(saved.links.map((item) => [item.title, item.category]));

const pageIds = async (ctx) => new Set((await ctx.app.pages.all).map((page) => page.id));

/** A folder with the named files, rebuilt at every run. */
async function makeFolder(ctx, path, names) {
    const folder = ctx.fixture(path);
    await ctx.app.fs.removeDir(folder, true);
    await ctx.app.fs.mkdir(folder);
    for (const name of names) await ctx.app.fs.write(ctx.fixture(`${path}/${name}`), "x\n");
    return folder;
}

const folderLink = (folder, extra = {}) => ({
    id: "docs", title: "Docs", href: folder, category: "", tags: [], isDirectory: true, ...extra,
});

const linkCount = (ctx, page) => ctx.app.pages[page.id].editor.linksCount;

/** A collection of this module's own folder. */
const openOwnCollection = (ctx, folder, links) =>
    openLinksPage(ctx, `us-2580/${folder}`, "collection.link.json", collection(links));

async function cleanUpSince(ctx, existing) {
    await cleanUp(ctx);
    // Page by page: closing the last page opens a blank one, which is nobody's to close.
    const created = (await ctx.app.pages.all).filter((page) => !existing.has(page.id));
    for (const page of created) await closeShellPage(ctx, page.id);
}

export default [
    test("Link operations: Deleting one link of a file without ids keeps the others", async (ctx) => {
        let page;
        try {
            const bare = ["First", "Second", "Third"].map((title) => ({ title, href: `https://example.com/${title.toLowerCase()}` }));
            page = await openCollection(ctx, "no-ids", bare);
            const disk = await ctx.callText("fs.read", [page.filePath]);
            await waitForElement(ctx, linkRow("Second"));
            ctx.expect(await isModified(ctx, page)).toBe(false);

            await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
            await ctx.waitFor((active) => active.app.pages[page.id].editor.id, (id) => id === "monaco");
            await ctx.app.pages[page.id].editorSwitches.switchTo("link-view");
            await waitForElement(ctx, linkRow("Second"));
            ctx.expect(await isModified(ctx, page)).toBe(false);
            ctx.expect(await ctx.callText("fs.read", [page.filePath])).toBe(disk);

            await rightClick(ctx, linkRow("Second"));
            await chooseMenuItem(ctx, "link-delete");
            const question = await waitForDialog(ctx);
            await answerDialog(ctx, "Delete");
            const saved = await saveAndRead(ctx, page);
            ctx.expect(saved.links.map((item) => item.title)).toEqual(["First", "Third"]);
            ctx.expect(saved.links.every((item) => Boolean(item.id))).toBe(true);
            ctx.expect(question).toContain("Second");
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: Delete key and drag act on the chosen one of two links with one address", async (ctx) => {
        let page;
        try {
            const shared = { href: "https://example.com/same" };
            page = await openCollection(ctx, "same-href", [
                link("one", "One", "", shared), link("two", "Two", "", shared), link("other", "Other", "Archive"),
            ]);
            await rightClick(ctx, treeRow("Two"));
            await pressKey(ctx, "Escape");
            await focusTree(ctx);
            await pressKey(ctx, "Delete");
            ctx.expect(await waitForDialog(ctx)).toContain("Two");
            await answerDialog(ctx, "Cancel");

            await drag(ctx, treeRow("Two"), treeRow("Archive"));
            let saved = await saveAndRead(ctx, page);
            ctx.expect(categoriesByTitle(saved)).toEqual({ One: "", Two: "Archive", Other: "Archive" });

            await expandTreeRow(ctx, "Archive");
            await rightClick(ctx, treeRow("Two"));
            await chooseMenuItem(ctx, "delete");
            await waitForDialog(ctx);
            await answerDialog(ctx, "Delete");
            saved = await saveAndRead(ctx, page);
            ctx.expect(saved.links.map((item) => item.id).sort()).toEqual(["one", "other"]);
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: A category lists its own links and not those of a longer name", async (ctx) => {
        let page;
        try {
            page = await openCollection(ctx, "prefix", [
                link("a", "Alpha", "Work"), link("b", "Beta", "Workshop"), link("c", "Gamma"),
            ]);
            await clickElement(ctx, treeRow("Work"));
            const titles = await ctx.waitFor(linkTitles, (value) => !value.includes("Gamma"), { message: "The category filter was not applied" });
            ctx.expect(titles).toEqual(["Alpha"]);
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: Clearing the image of a link removes it from the file", async (ctx) => {
        let page;
        try {
            const imgSrc = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
            page = await openCollection(ctx, "clear-image", [link("a", "Alpha", "", { imgSrc, target: "monaco" })]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            const button = (name) => ({ selector: `[data-name="${name}"]`, find: `document.querySelector('[data-name="${name}"]')`, label: name });
            // The x that every input shows under the mouse.
            await ctx.call("window.screen.hover", ['[data-name="edit-link-img-src"] input'], { dialog: true });
            await ctx.call("window.screen.click", [CLEAR_INPUT], { dialog: true });
            await clickElement(ctx, button("edit-link-save"));
            await ctx.waitFor((active) => evaluate(active, "() => !document.querySelector('[data-name=\"edit-link-save\"]')"), Boolean);
            if (await sample(() => isModified(ctx, page))) await save(ctx, page);
            const [saved] = (await readCollection(ctx, page)).links;
            ctx.expect(saved.imgSrc ?? "").toBe("");
            ctx.expect(saved.target).toBe("monaco");
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: A link collection offers no delete or new file for a category", async (ctx) => {
        let page;
        try {
            page = await openCollection(ctx, "menus", [link("a", "Alpha", "Work"), link("b", "Beta")]);
            const categoryMenu = await rightClick(ctx, treeRow("Work"));
            // A category is not a folder on disk, so it has no file actions at all.
            const fileActions = ["delete", "new-file", "open-in-new-tab", "show-in-file-explorer"];
            ctx.expect(categoryMenu.filter((id) => fileActions.includes(id))).toEqual([]);
            await pressKey(ctx, "Escape");

            await clickElement(ctx, treeRow("Work"));
            await focusTree(ctx);
            await pressKey(ctx, "Delete");
            ctx.expect(await sample(() => dialogText(ctx)) ?? "").toBe("");

            await expandTreeRow(ctx, "Work");
            const linkMenu = await rightClick(ctx, treeRow("Alpha"));
            ctx.expect(linkMenu).toContain("delete");
            ctx.expect(linkMenu.includes("new-file")).toBe(false);
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: Moving a category asks first and keeps the selection and view mode", async (ctx) => {
        let page;
        try {
            page = await openCollection(ctx, "category-move", [
                link("a", "Alpha", "Work"), link("b", "Beta", "Work/Sub"), link("c", "Gamma", "Archive"),
            ], { categoryViewMode: { Work: "tiles-landscape" } });
            const listText = (active) => evaluate(active, `() => ${center.find}.innerText`);
            await clickElement(ctx, treeRow("Work"));
            await ctx.waitFor(listText, (text) => !text.includes("Gamma"));

            await drag(ctx, treeRow("Work"), treeRow("Archive"));
            ctx.expect(await waitForDialog(ctx, "No question before the category move")).toContain("Move 2 links");
            await answerDialog(ctx, "Cancel");
            ctx.expect(await isModified(ctx, page)).toBe(false);
            await waitForElement(ctx, treeRow("Work"));

            await drag(ctx, treeRow("Work"), treeRow("Archive"));
            await waitForDialog(ctx);
            await answerDialog(ctx, "Move");
            await ctx.waitFor((active) => isModified(active, page), Boolean);
            const shown = await ctx.waitFor(listText, (text) => text.includes("Alpha"), { message: "The moved links are not listed" });
            ctx.expect(shown).toContain("Beta");
            ctx.expect(shown.includes("Gamma")).toBe(false);
            ctx.expect(await screenSnapshot(ctx)).toContain('button "Landscape"');

            const saved = await saveAndRead(ctx, page);
            ctx.expect(categoriesByTitle(saved)).toEqual({ Alpha: "Archive/Work", Beta: "Archive/Work/Sub", Gamma: "Archive" });
            ctx.expect(saved.state.categoryViewMode).toEqual({ "Archive/Work": "tiles-landscape" });
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: A link dropped on All lands at the root", async (ctx) => {
        let target, source;
        try {
            target = await openCollection(ctx, "drop-all-target", [link("a", "Alpha", "Work")]);
            source = await openCollection(ctx, "drop-all-source", [link("n", "New", "Elsewhere")]);
            await activate(ctx, target);
            await clickElement(ctx, treeRow("Work"));
            await activate(ctx, source);
            await startDrag(ctx, linkRow("New"));
            await activate(ctx, target);
            await dropOn(ctx, treeRow("All"));
            const saved = await saveAndRead(ctx, target);
            ctx.expect(categoriesByTitle(saved)).toEqual({ New: "", Alpha: "Work" });
        } finally {
            await cleanUp(ctx, source, target);
        }
    }),

    test("Link operations: Cancelling a large folder import changes nothing", async (ctx) => {
        let target, source;
        try {
            const folder = ctx.fixture("us-2470/bulk-files");
            await ctx.app.fs.removeDir(folder, true);
            await ctx.app.fs.mkdir(folder);
            await Promise.all(Array.from({ length: 101 }, (_, index) =>
                ctx.app.fs.write(ctx.fixture(`us-2470/bulk-files/file-${index}.txt`), "x\n")));
            const existing = link("x", "Xray", "Work");
            target = await openCollection(ctx, "cancel-target", [existing]);
            source = await openCollection(ctx, "cancel-source", [link("r", "Rider")]);
            await startDrag(ctx, linkRow("Rider"), [
                { ...existing, isDirectory: false },
                { title: "bulk", href: folder, isDirectory: true, category: "", tags: [] },
            ]);
            await activate(ctx, target);
            await dropOn(ctx, treeRow("All"));
            ctx.expect(await waitForDialog(ctx)).toContain("Import Folder");
            await answerDialog(ctx, "Cancel");
            ctx.expect(await isModified(ctx, target)).toBe(false);
            const links = await ctx.app.pages[target.id].editor.links;
            ctx.expect(links.map(({ title, category }) => ({ title, category }))).toEqual([{ title: "Xray", category: "Work" }]);
        } finally {
            await cleanUp(ctx, source, target);
        }
    }),

    test("Link operations: Own items dropped on the list do nothing and an unreadable folder is named", async (ctx) => {
        let target, source;
        try {
            target = await openCollection(ctx, "own-target", [link("a", "Alpha", "Cat"), link("b", "Beta")]);
            const reaction = async () => (await newToastText(ctx)) || (await isModified(ctx, target) ? "modified" : "");
            await markToasts(ctx);
            await drag(ctx, linkRow("Beta"), center);
            ctx.expect(await sample(reaction)).toBe("");
            await drag(ctx, treeRow("Cat"), center);
            ctx.expect(await sample(reaction)).toBe("");

            source = await openCollection(ctx, "own-source", [link("z", "Zulu", "zz-no-such-folder")]);
            await startDrag(ctx, treeRow("zz-no-such-folder"));
            await activate(ctx, target);
            await markToasts(ctx);
            await dropOn(ctx, treeRow("All"));
            const toast = await ctx.waitFor(newToastText, Boolean, { message: "No notification after the folder drop" });
            ctx.expect(toast).toContain("Could not read these folders");
            ctx.expect(toast).toContain("zz-no-such-folder");
            ctx.expect(await ctx.app.pages[target.id].editor.linksCount).toBe(2);
        } finally {
            await cleanUp(ctx, source, target);
        }
    }),

    test("Link operations: A drop on the list keeps the target and takes the selected category", async (ctx) => {
        let target, source;
        try {
            target = await openCollection(ctx, "center-target", [link("a", "Alpha", "Work")]);
            source = await openCollection(ctx, "center-source", [link("v", "Viewer", "", { target: "monaco" })]);
            await activate(ctx, target);
            await clickElement(ctx, treeRow("Work"));
            const imported = (title) => ctx.waitFor(
                (active) => active.app.pages[target.id].editor.links,
                (links) => links.some((item) => item.title === title),
                { message: `${title} was not imported` },
            );

            await activate(ctx, source);
            await startDrag(ctx, linkRow("Viewer"));
            await activate(ctx, target);
            await dropOn(ctx, center);
            await imported("Viewer");

            await activate(ctx, source);
            await startDrag(ctx, linkRow("Viewer"), [{
                id: "f", title: "Filed", href: "https://example.com/filed",
                category: ctx.fixture("us-2470/some-folder"), tags: [], isDirectory: false,
            }]);
            await activate(ctx, target);
            await dropOn(ctx, center);
            await imported("Filed");

            const saved = await saveAndRead(ctx, target);
            const byTitle = Object.fromEntries(saved.links.map((item) => [item.title, item]));
            ctx.expect({
                viewerTarget: byTitle.Viewer.target ?? "(missing)",
                viewerCategory: byTitle.Viewer.category,
                filedCategory: byTitle.Filed.category,
            }).toEqual({ viewerTarget: "monaco", viewerCategory: "Work", filedCategory: "Work" });
        } finally {
            await cleanUp(ctx, source, target);
        }
    }),

    test("Link operations: A tag typed just before Save is saved", async (ctx) => {
        let page;
        const button = { selector: '[data-name="edit-link-save"]', find: `document.querySelector('[data-name="edit-link-save"]')`, label: "Save" };
        const input = '[data-name="edit-link-tags"] input';
        const type = (text) => ctx.call("window.screen.type", [input, text], { dialog: true });
        const closed = () => ctx.waitFor((active) => evaluate(active, `() => !${button.find}`), Boolean);
        try {
            page = await openCollection(ctx, "typed-tag", [link("a", "Alpha"), link("b", "Beta", "", { tags: ["by-keys-too"] })]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await waitForElement(ctx, button);
            await type("by-mouse");
            await clickElement(ctx, button);
            await closed();

            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await waitForElement(ctx, button);
            await type("by-keys");
            await ctx.waitFor((active) => evaluate(active, `() => ${isFieldOpen('[data-name="edit-link-tags"]')}`), Boolean);
            await pressKey(ctx, "Escape"); // closes the suggestion list only
            await pressKey(ctx, "Control+Enter");
            await closed();

            const [saved] = (await saveAndRead(ctx, page)).links;
            ctx.expect(saved.tags).toEqual(["by-mouse", "by-keys"]);
        } finally {
            await cleanUp(ctx, page);
        }
    }),

    test("Link operations: Tab closes the target list of the link dialog", async (ctx) => {
        let page;
        const isOpen = (active) => evaluate(active, `() => ${isFieldOpen('[data-name="edit-link-target"]')}`);
        try {
            page = await openCollection(ctx, "tab-closes", [link("a", "Alpha")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await ctx.call("window.screen.click", ['[data-name="edit-link-target"] input'], { dialog: true });
            await ctx.waitFor(isOpen, Boolean);
            await pressKey(ctx, "Tab");
            await ctx.waitFor(isOpen, (open) => !open, { message: "The list stayed open after Tab" });
        } finally {
            await closePendingDialog(ctx);
            await cleanUp(ctx, page);
        }
    }),


    test("Small faults: Ctrl+Enter saves from the title field", async (ctx) => {
        let page;
        const title = '[data-name="edit-link-title"]';
        try {
            page = await openCollection(ctx, "title-enter", [link("a", "Alpha")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await waitForElement(ctx, { selector: title, find: `document.querySelector('${title}')`, label: "title" });
            await ctx.call("window.screen.type", [title, "Renamed"], { dialog: true });
            await pressKey(ctx, "Control+Enter");
            await ctx.waitFor((active) => evaluate(active, `() => !document.querySelector('${title}')`), Boolean,
                { timeout: 5000, message: "The dialog stayed open after Ctrl+Enter" });
            const [saved] = (await saveAndRead(ctx, page)).links;
            ctx.expect(saved.title).toBe("Renamed");
        } finally {
            await closePendingDialog(ctx);
            await cleanUp(ctx, page);
        }
    }),

    test("Link categories: A link to a folder opens the folder", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const folder = await makeFolder(ctx, "us-2580/folder-link/target", ["inside.txt"]);
            const page = await openLinksPage(ctx, "us-2580/folder-link", "collection.link.json",
                collection([folderLink(folder, { tags: ["t1"] })]));
            await waitForElement(ctx, treeRow("Docs"));
            ctx.expect(await evaluate(ctx, `() => ${treeRow("Docs").find}.textContent.includes("\\u{1F4C1}")`)).toBe(true);
            const menu = await rightClick(ctx, treeRow("Docs"));
            await pressKey(ctx, "Escape");

            await ctx.app.pages[page.id].panels.expand("link-tags");
            const tag = {
                selector: '[data-name="link-tags-navigation-top"] *',
                find: `Array.from(document.querySelectorAll('[data-name="link-tags-navigation-top"] *')).find((element) => element.childElementCount === 0 && element.textContent.trim() === "t1" && element.checkVisibility({ checkVisibilityCSS: true }))`,
                label: "tag t1",
            };
            await clickElement(ctx, tag);
            const listed = await sample(() => evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-name="link-tags-navigation"] [data-name="link-row"]')).some((row) => row.innerText.includes("Docs"))`), 3000);

            await ctx.app.pages[page.id].panels.expand("link-category");
            const before = (await ctx.app.pages.all).length;
            await clickElement(ctx, treeRow("Docs"));
            const opened = await sample(async () => (await ctx.app.pages.all).length > before
                && await evaluate(ctx, `() => document.body.innerText.includes("inside.txt")`), 8000);

            ctx.expect({ canEdit: menu.includes("edit-link"), listedUnderTag: listed, opensFolder: opened })
                .toEqual({ canEdit: true, listedUnderTag: true, opensFolder: true });
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),

    test("Link categories: A dragged folder link stays one link", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const folder = await makeFolder(ctx, "us-2580/drag-folder/target", ["inside.txt"]);
            const a = await openOwnCollection(ctx, "drag-folder/a", [folderLink(folder), link("o", "Old", "Archive")]);
            const b = await openOwnCollection(ctx, "drag-folder/b", []);
            const c = await openOwnCollection(ctx, "drag-folder/c", []);
            const received = {};
            for (const [name, target, row] of [["fromList", b, linkRow("Docs")], ["fromTree", c, treeRow("Docs")]]) {
                await activate(ctx, a);
                await startDrag(ctx, row);
                await activate(ctx, target);
                await dropOn(ctx, treeRow("All"));
                const saved = await saveAndRead(ctx, target);
                received[name] = saved.links.map(({ title, href, isDirectory }) => ({ title, href, isDirectory }));
            }
            const one = [{ title: "Docs", href: folder, isDirectory: true }];
            ctx.expect(received).toEqual({ fromList: one, fromTree: one });

            await activate(ctx, a);
            await drag(ctx, linkRow("Docs"), treeRow("Archive"));
            const saved = await saveAndRead(ctx, a);
            const moved = saved.links.find((item) => item.id === "docs");
            ctx.expect({ count: saved.links.length, category: moved.category, isDirectory: moved.isDirectory })
                .toEqual({ count: 2, category: "Archive", isDirectory: true });
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),

    test("Link categories: A category has one form", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const page = await openOwnCollection(ctx, "category-form", [link("a", "Alpha"), link("b", "Beta", "Work/Old")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            const input = '[data-name="edit-link-category"]';
            const save = { find: `document.querySelector('[data-name="edit-link-save"]')`, label: "Save" };
            await waitForElement(ctx, save);
            await ctx.call("window.screen.type", [input, "W"], { dialog: true });
            await clickElement(ctx, {
                selector: `${FIELD_LIST} [role="option"]`,
                find: `Array.from(document.querySelectorAll('${FIELD_LIST} [role="option"]')).find((row) => row.textContent.trim() === "Work")`,
                label: "suggestion Work",
            });
            await ctx.waitFor((active) => evaluate(active, `() => document.querySelector('${input}').value`), (value) => value === "Work/");
            await evaluate(ctx, `() => ${save.find}.click()`);
            await ctx.waitFor((active) => evaluate(active, `() => !${save.find}`), Boolean);
            await ctx.app.pages[page.id].editor.addLink("https://example.com/gamma", "Gamma", " Work // Sub/ ");

            const saved = await saveAndRead(ctx, page);
            await expandTreeRow(ctx, "Work");
            await sample(() => evaluate(ctx, `() => Boolean(${treeRow("Sub").find})`), 2000);
            const unnamed = await evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-name="link-category-panel"] [role="treeitem"]'))
                .filter((row) => row.checkVisibility({ checkVisibilityCSS: true }) && !row.innerText.replace(/[\\u{1F4C1}\\d\\s]/gu, "")).length`);
            ctx.expect({ categories: categoriesByTitle(saved), unnamed })
                .toEqual({ categories: { Alpha: "Work", Beta: "Work/Old", Gamma: "Work/Sub" }, unnamed: 0 });
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),

    test("Link categories: A dropped folder keeps its order", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const folder = await makeFolder(ctx, "us-2580/order/files", ["a.txt", "b.txt", "c.txt"]);
            const target = await openOwnCollection(ctx, "order/target", [link("o", "Old")]);
            const source = await openOwnCollection(ctx, "order/source", [link("r", "Rider")]);
            await startDrag(ctx, linkRow("Rider"), [{ title: "files", href: folder, isDirectory: true, category: "", tags: [] }]);
            await activate(ctx, target);
            await dropOn(ctx, treeRow("All"));
            const saved = await saveAndRead(ctx, target);
            ctx.expect(saved.links.map((item) => item.title)).toEqual(["a.txt", "b.txt", "c.txt", "Old"]);
            ctx.expect(await linkCount(ctx, source)).toBe(1);
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),

    test("Link categories: Unsaved collections can be dragged", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const make = async (title, links) => {
                const page = await ctx.app.pages.addEditorPage("link-view", "json", title, collection(links));
                await activate(ctx, page);
                return page;
            };
            const a = await make("a-2580.link.json", [link("a", "Alpha"), link("x", "Xray", "One"), link("y", "Yankee", "Two")]);
            const b = await make("b-2580.link.json", []);
            const linksOf = (page) => ctx.app.pages[page.id].editor.links;
            const categoryOfAlpha = async () => (await linksOf(a)).find((item) => item.title === "Alpha").category;
            const moveOnto = async (category) => {
                try {
                    await drag(ctx, linkRow("Alpha"), treeRow(category));
                } catch (error) {
                    return { category: error.message, count: await linkCount(ctx, a) };
                }
                await sample(async () => (await categoryOfAlpha()) === category);
                return { category: await categoryOfAlpha(), count: await linkCount(ctx, a) };
            };

            await activate(ctx, a);
            await startDrag(ctx, treeRow("Alpha"));
            await activate(ctx, b);
            await dropOn(ctx, treeRow("All"));
            await sample(async () => (await linkCount(ctx, b)) > 0);
            const imported = (await linksOf(b)).map((item) => item.title);

            await activate(ctx, a);
            const listMove = await moveOnto("One");

            let afterSave = "not reached";
            if (await isModified(ctx, a)) {
                const target = ctx.fixture("us-2580/unsaved/saved.link.json");
                await ctx.app.fs.delete(target).catch(() => undefined);
                await ctx.app.fs.write(ctx.fixture("us-2580/unsaved/folder.txt"), "x\n");
                await withSaveDialogAnswer(ctx, target, async () => {
                    await save(ctx, a);
                    await ctx.waitFor((active) => active.app.fs.exists(target), Boolean, { message: "The collection was not saved" });
                });
                afterSave = await moveOnto("Two");
            }

            ctx.expect({ imported, listMove, afterSave }).toEqual({
                imported: ["Alpha"], listMove: { category: "One", count: 3 }, afterSave: { category: "Two", count: 3 },
            });
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),

    test("Link categories: Extra keys of the file survive a change", async (ctx) => {
        const existing = await pageIds(ctx);
        try {
            const version = 3;
            const meta = { owner: "synthetic", list: [1, 2] };
            const page = await openLinksPage(ctx, "us-2580/extra-keys", "collection.link.json",
                JSON.stringify({ version, links: [link("a", "Alpha")], meta, state: {} }, null, 2) + "\n");
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-pin");
            const saved = await saveAndRead(ctx, page);
            ctx.expect({ keys: Object.keys(saved), version: saved.version, meta: saved.meta, pinned: saved.state.pinnedLinks })
                .toEqual({ keys: ["type", "version", "links", "meta", "state"], version, meta, pinned: ["a"] });
        } finally {
            await cleanUpSince(ctx, existing);
        }
    }),
];
