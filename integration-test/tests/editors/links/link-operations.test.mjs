import { test } from "../../../lib/context.mjs";
import { dialogText } from "../../helpers/sidebar-helpers.mjs";
import { closePendingDialog } from "../../helpers/shell-helpers.mjs";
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
            await clickElement(ctx, button("edit-link-img-clear"));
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
            page = await openCollection(ctx, "typed-tag", [link("a", "Alpha")]);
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
        const state = `() => document.querySelector('[data-name="edit-link-target"]')?.dataset.state`;
        try {
            page = await openCollection(ctx, "tab-closes", [link("a", "Alpha")]);
            await rightClick(ctx, linkRow("Alpha"));
            await chooseMenuItem(ctx, "link-edit");
            await ctx.call("window.screen.click", ['[data-name="edit-link-target"] input'], { dialog: true });
            await ctx.waitFor((active) => evaluate(active, state), (value) => value === "open");
            await pressKey(ctx, "Tab");
            await ctx.waitFor((active) => evaluate(active, state), (value) => value === "closed",
                { message: "The list stayed open after Tab" });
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
];
