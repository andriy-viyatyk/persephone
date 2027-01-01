import path from "node:path";
import { test } from "../../../lib/context.mjs";
import {
    clickTabMenuItem,
    closeOwnedPages,
    closeTabMenu,
    openTabMenu,
    openTextPage,
    pagePath,
    readTabOrder,
    replacePageContent,
} from "../../helpers/shell-helpers.mjs";
import { fixtureBoard, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { MENU } from "../../helpers/ui-parts.mjs";

const folder = "us-2033-tabs";

export default [
    test("opening, closing, and showing pages keeps the active tab on a neighbor", async (ctx) => {
        const owned = new Set();
        try {
            const first = await openTextPage(ctx, `${folder}/active`, "first.txt", "first page\n");
            owned.add(first.id);
            const second = await openTextPage(ctx, `${folder}/active`, "second.txt", "second page\n");
            owned.add(second.id);
            const third = await openTextPage(ctx, `${folder}/active`, "third.txt", "third page\n");
            owned.add(third.id);

            const pages = await ctx.app.pages.all;
            ctx.expect(pages.some((page) => page.id === first.id)).toBe(true);
            ctx.expect(pages.some((page) => page.id === second.id)).toBe(true);
            ctx.expect(pages.some((page) => page.id === third.id)).toBe(true);
            ctx.expect((await readTabOrder(ctx)).includes(second.id)).toBe(true);

            await ctx.app.pages.showPage(second.id);
            ctx.expect(await ctx.app.pages.activePage.id).toBe(second.id);
            const beforeClose = await ctx.app.pages.all;
            const index = beforeClose.findIndex((page) => page.id === second.id);
            const neighbors = new Set([beforeClose[index - 1]?.id, beforeClose[index + 1]?.id].filter(Boolean));
            await ctx.app.pages.closePage(second.id);
            owned.delete(second.id);
            const active = await ctx.waitFor((activeContext) => activeContext.app.pages.activePage.id, (id) => neighbors.has(id));
            ctx.expect(neighbors.has(active)).toBe(true);
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === second.id)).toBe(false);
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("tab menu closes tabs to the right and closes other unpinned tabs", async (ctx) => {
        const owned = new Set();
        try {
            const anchor = await openTextPage(ctx, `${folder}/close-menu`, "anchor.txt", "preserved anchor\n");
            owned.add(anchor.id);
            const rightOne = await openTextPage(ctx, `${folder}/close-menu`, "right-one.txt", "right one\n");
            owned.add(rightOne.id);
            const rightTwo = await openTextPage(ctx, `${folder}/close-menu`, "right-two.txt", "right two\n");
            owned.add(rightTwo.id);
            const left = await openTextPage(ctx, `${folder}/close-menu`, "left.txt", "left\n");
            owned.add(left.id);

            let order = await ctx.app.pages.all;
            const desired = [anchor.id, rightOne.id, rightTwo.id, left.id];
            for (const pageId of [...desired].reverse()) {
                order = await ctx.app.pages.all;
                if (order[0].id !== pageId) await ctx.app.pages.moveTab(pageId, order[0].id);
            }
            order = await ctx.app.pages.all;
            ctx.expect(order.slice(0, desired.length).map((page) => page.id)).toEqual(desired);

            await openTabMenu(ctx, rightOne.id, "page-tab-close-to-right");
            await clickTabMenuItem(ctx, "page-tab-close-to-right");
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === rightTwo.id || page.id === left.id));
            owned.delete(rightTwo.id);
            owned.delete(left.id);
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === rightOne.id)).toBe(true);

            await openTabMenu(ctx, anchor.id, "page-tab-close-other");
            await clickTabMenuItem(ctx, "page-tab-close-other");
            const remaining = await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => pages.length === 1 && pages[0].id === anchor.id);
            ctx.expect(remaining[0].id).toBe(anchor.id);
            owned.delete(rightOne.id);
        } finally {
            await closeTabMenu(ctx);
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("moving a tab updates pages.all and the rendered tab strip order", async (ctx) => {
        const owned = new Set();
        try {
            const first = await openTextPage(ctx, `${folder}/order`, "order-first.txt", "one\n");
            owned.add(first.id);
            const second = await openTextPage(ctx, `${folder}/order`, "order-second.txt", "two\n");
            owned.add(second.id);
            const third = await openTextPage(ctx, `${folder}/order`, "order-third.txt", "three\n");
            owned.add(third.id);

            let before = await ctx.app.pages.all;
            const expected = before.map((page) => page.id);
            const fromIndex = expected.indexOf(first.id);
            const toIndex = expected.indexOf(third.id);
            expected.splice(toIndex, 0, expected.splice(fromIndex, 1)[0]);
            await ctx.app.pages.moveTab(first.id, third.id);

            const modelOrder = await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => pages.map((page) => page.id).join(",") === expected.join(","));
            ctx.expect(modelOrder.map((page) => page.id)).toEqual(expected);
            ctx.expect(await ctx.waitFor(readTabOrder, (ids) => ids.join(",") === expected.filter((id) => modelOrder.find((page) => page.id === id)?.pinSide !== "right").join(","))).toEqual(expected.filter((id) => modelOrder.find((page) => page.id === id)?.pinSide !== "right"));
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("left and right pins stay in their strips and the right page opens in a popover", async (ctx) => {
        const owned = new Set();
        const originalPins = new Map((await ctx.app.pages.all).map((page) => [page.id, page.pinSide]));
        try {
            const left = await openTextPage(ctx, `${folder}/pins`, "left-pin.txt", "left pinned\n");
            owned.add(left.id);
            const right = await openTextPage(ctx, `${folder}/pins`, "right-pin.txt", "right pinned\n");
            owned.add(right.id);

            await openTabMenu(ctx, left.id, "page-tab-pin-to-left");
            await clickTabMenuItem(ctx, "page-tab-pin-to-left");
            await openTabMenu(ctx, right.id, "page-tab-pin-to-right");
            await clickTabMenuItem(ctx, "page-tab-pin-to-right");
            ctx.expect(await ctx.app.pages[left.id].pinSide).toBe("left");
            ctx.expect(await ctx.app.pages[right.id].pinSide).toBe("right");
            const strips = await ctx.app.window.screen.evaluate('() => ({ left: Array.from(document.querySelectorAll("[data-name=page-tabs-wrapper] [data-name=page-tab][data-pinned]" )).map(tab => tab.dataset.pageId), right: Array.from(document.querySelectorAll("[data-name=right-page-tabs] [data-name=page-tab]")).map(tab => tab.dataset.pageId) })');
            ctx.expect(strips.left.includes(left.id)).toBe(true);
            ctx.expect(strips.right.includes(right.id)).toBe(true);

            await openTabMenu(ctx, left.id, "page-tab-unpin");
            await clickTabMenuItem(ctx, "page-tab-unpin");
            ctx.expect(await ctx.app.pages[left.id].pinSide).toBe(null);
            await openTabMenu(ctx, left.id, "page-tab-pin-to-left");
            await clickTabMenuItem(ctx, "page-tab-pin-to-left");
            ctx.expect(await ctx.app.pages[left.id].pinSide).toBe("left");

            await openTabMenu(ctx, right.id, "page-tab-unpin");
            await clickTabMenuItem(ctx, "page-tab-unpin");
            ctx.expect(await ctx.app.pages[right.id].pinSide).toBe(null);
            await openTabMenu(ctx, right.id, "page-tab-pin-to-right");
            await clickTabMenuItem(ctx, "page-tab-pin-to-right");
            ctx.expect(await ctx.app.pages[right.id].pinSide).toBe("right");

            const activeBeforePopover = await ctx.app.pages.activePage.id;
            const rightSelector = `[data-page-id=${JSON.stringify(right.id)}][data-name="page-tab"]`;
            await ctx.call("window.screen.click", [rightSelector], { dialog: true });
            ctx.expect(await ctx.app.pages.activePage.id).toBe(activeBeforePopover);
            const openPopover = await ctx.waitFor((activeContext) => activeContext.app.pages.popoverPage, (page) => page?.id === right.id);
            ctx.expect(openPopover.id).toBe(right.id);
            await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.pages.popoverPage, (page) => page == null);

        } finally {
            await closeTabMenu(ctx);
            const all = await ctx.app.pages.all;
            if (await ctx.app.pages.popoverPage) await ctx.app.pages.closePopover();
            for (const page of all) {
                if (owned.has(page.id)) {
                    if (page.pinSide) await ctx.app.pages.unpinTab(page.id);
                } else if (page.pinSide !== originalPins.get(page.id) && (page.pinSide || originalPins.get(page.id))) {
                    if (page.pinSide) await ctx.app.pages.unpinTab(page.id);
                    if (originalPins.get(page.id)) await ctx.app.pages.pinTab(page.id, originalPins.get(page.id));
                }
            }
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("duplicating a page keeps its editor and content with a fresh id", async (ctx) => {
        const owned = new Set();
        const initialIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        try {
            const original = await openTextPage(ctx, `${folder}/duplicate`, "duplicate.txt", "duplicate me\n");
            owned.add(original.id);
            await openTabMenu(ctx, original.id, "page-tab-duplicate");
            await clickTabMenuItem(ctx, "page-tab-duplicate");

            const pages = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (current) => current.some((page) => page.id !== original.id && !initialIds.has(page.id)),
            );
            const duplicate = pages.find((page) => page.id !== original.id && !initialIds.has(page.id));
            ctx.expect(Boolean(duplicate)).toBe(true);
            owned.add(duplicate.id);
            ctx.expect(duplicate.id === original.id).toBe(false);
            ctx.expect({
                title: duplicate.title,
                editor: duplicate.editor,
                content: await ctx.callText(pagePath(duplicate.id, "content")),
            }).toEqual({ title: "duplicate.txt", editor: "monaco", content: "duplicate me\n" });
            ctx.expect(await ctx.app.pages.getGroupedPage(original.id).then((page) => page?.id)).toBe(duplicate.id);
        } finally {
            await closeTabMenu(ctx);
            for (const page of await ctx.app.pages.all) {
                if (!initialIds.has(page.id)) owned.add(page.id);
            }
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("renaming from the tab dialog changes the file and page title", async (ctx) => {
        const owned = new Set();
        const oldName = "before-rename.txt";
        const newName = "after-rename.txt";
        try {
            const page = await openTextPage(ctx, `${folder}/rename`, oldName, "rename this file\n");
            owned.add(page.id);
            const newPath = path.join(path.dirname(page.filePath), newName);
            if (await ctx.app.fs.exists(newPath)) await ctx.app.fs.delete(newPath);
            await openTabMenu(ctx, page.id, "rename");
            await clickTabMenuItem(ctx, "rename");
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Rename File");
            ctx.expect(await ctx.callText("dialogs[0].value", undefined, { dialog: true })).toBe(oldName);
            await ctx.call("window.screen.type", ['[data-name="input-dialog-input"] input', newName], { dialog: true });
            await ctx.call("dialogs[0].click", ["Rename"], { dialog: true });

            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => pages.some((candidate) => candidate.id === page.id && candidate.title === newName));
            ctx.expect(await ctx.app.fs.exists(page.filePath)).toBe(false);
            ctx.expect(await ctx.app.fs.exists(newPath)).toBe(true);
            ctx.expect(await ctx.callText("fs.read", [newPath])).toBe("rename this file\n");
        } finally {
            await closeTabMenu(ctx);
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("editing marks the tab modified and saving clears the marker", async (ctx) => {
        const owned = new Set();
        try {
            const page = await openTextPage(ctx, `${folder}/dirty`, "dirty.txt", "original\n");
            owned.add(page.id);
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);

            await replacePageContent(ctx, page.id, "edited\n");
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].modified, (modified) => modified)).toBe(true);
            ctx.expect(await ctx.app.pages[page.id].tab.modified).toBe(true);
            await ctx.app.pages[page.id].editor.saveFile();
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].modified, (modified) => modified === false)).toBe(false);
            ctx.expect(await ctx.callText("fs.read", [page.filePath])).toBe("edited\n");
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("modified pages honor Save, Don't Save, and Cancel when closing", async (ctx) => {
        const owned = new Set();
        const files = [];
        try {
            for (const [name, content] of [["save.txt", "saved original\n"], ["discard.txt", "discard original\n"], ["cancel.txt", "cancel original\n"]]) {
                const page = await openTextPage(ctx, `${folder}/close-prompt`, name, content);
                owned.add(page.id);
                files.push({ ...page, original: content, changed: `${name} changed\n` });
                await replacePageContent(ctx, page.id, `${name} changed\n`);
                await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].modified, (modified) => modified);
            }

            const [savePage, discardPage, cancelPage] = files;
            ctx.expect(await ctx.call("pages.closePage", [savePage.id], { dialog: true })).toEqual({ pending: true });
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Unsaved Changes");
            await ctx.call("dialogs[0].click", ["Save"], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === savePage.id));
            owned.delete(savePage.id);
            ctx.expect(await ctx.callText("fs.read", [savePage.filePath])).toBe(savePage.changed);

            ctx.expect(await ctx.call("pages.closePage", [discardPage.id], { dialog: true })).toEqual({ pending: true });
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Unsaved Changes");
            await ctx.call("dialogs[0].click", ["Don't Save"], { dialog: true });
            await ctx.waitFor((activeContext) => activeContext.app.pages.all, (pages) => !pages.some((page) => page.id === discardPage.id));
            owned.delete(discardPage.id);
            ctx.expect(await ctx.callText("fs.read", [discardPage.filePath])).toBe(discardPage.original);

            ctx.expect(await ctx.call("pages.closePage", [cancelPage.id], { dialog: true })).toEqual({ pending: true });
            await ctx.waitFor((activeContext) => activeContext.callText("dialogs[0].title", undefined, { dialog: true }).catch(() => ""), (title) => title === "Unsaved Changes");
            await ctx.call("dialogs[0].click", ["Cancel"], { dialog: true });
            ctx.expect(await ctx.waitFor((activeContext) => activeContext.app.pages[cancelPage.id].modified, (modified) => modified)).toBe(true);
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === cancelPage.id)).toBe(true);
        } finally {
            await closeTabMenu(ctx);
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("right tab strip and editor categories popover list their entries", async (ctx) => {
        const owned = new Set();
        try {
            const right = await openTextPage(ctx, `${folder}/popovers`, "popover-right.txt", "right entry\n");
            owned.add(right.id);
            await ctx.app.pages.pinTab(right.id, "right");
            const readRightStrip = () => ctx.app.window.screen.evaluate('() => Array.from(document.querySelectorAll("[data-name=right-page-tabs] [data-name=page-tab]")).map(tab => tab.dataset.pageId)');
            const stripEntries = await ctx.waitFor(readRightStrip, (entries) => entries.includes(right.id));
            ctx.expect(stripEntries.includes(right.id)).toBe(true);
            const tab = (await ctx.app.pages.all).find((page) => page.id === right.id);
            ctx.expect(stripEntries.includes(tab.id)).toBe(true);

            await ctx.call("window.screen.click", ['[data-name="page-tabs-add"] [data-name="split-caret"]'], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate('() => Boolean(document.querySelector("[data-name=editor-categories-popover]"))'),
                Boolean,
            );
            const listing = await ctx.app.window.screen.evaluate('() => ({ columns: Array.from(document.querySelectorAll("[data-name=editor-categories-popover] [data-name=editor-category-header]")).map(item => item.textContent.trim()), rows: Array.from(document.querySelectorAll("[data-name=editor-categories-popover] [data-name=editor-category-popover-item]")).map(item => item.textContent.trim()) })');
            ctx.expect(listing.columns.length > 0).toBe(true);
            ctx.expect(listing.rows.length > 0).toBe(true);
            await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate('() => Boolean(document.querySelector("[data-name=editor-categories-popover]"))'),
                (open) => open === false,
            );
        } finally {
            const popoverOpen = await ctx.app.window.screen.evaluate('() => Boolean(document.querySelector("[data-name=editor-categories-popover]"))');
            if (popoverOpen) await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("US-2622 The filter of the new page list highlights the first match", async (ctx) => {
        const popover = '[data-name="editor-categories-popover"]';
        const press = (key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
        const rows = () => ctx.call("window.screen.evaluate", [`() => Array.from(document.querySelectorAll('${popover} [data-part=row]'),
            (row) => row.hasAttribute("data-active"))`], { dialog: true });
        const waitForActive = (index, message) => ctx.waitFor(rows,
            (list) => list.length > 1 && list.every((active, at) => active === (at === index)), { timeout: 5000, message });
        try {
            await ctx.call("window.screen.click", ['[data-name="page-tabs-add"] [data-name="split-caret"]'], { dialog: true });
            await ctx.waitFor(rows, (list) => list.length > 1);
            // Small, so that the matches do not fit either: the highlighted first match must be in sight.
            const scrolled = await ctx.call("window.screen.evaluate", [`() => {
                const list = document.querySelector('${popover} [data-name="editor-category-column-list"]');
                list.parentElement.style.setProperty("--editor-categories-popover-width", "280px");
                list.parentElement.style.setProperty("--editor-categories-popover-height", "200px");
                list.scrollLeft = 250;
                return list.scrollLeft;
            }`], { dialog: true });
            ctx.expect(scrolled).toBeGreaterThan(200);
            await press("e");
            await waitForActive(0, "The first match is not highlighted");
            ctx.expect(await ctx.call("window.screen.evaluate",
                [`() => document.querySelector('${popover} [data-name="editor-category-column-list"]').scrollLeft`], { dialog: true })).toBe(0);
            await press("ArrowDown");
            await waitForActive(1, "Arrow Down does not start from the highlighted row");
            await ctx.call("window.screen.type", ['[data-name="editor-categories-filter"] input', "e"], { dialog: true });
            await waitForActive(0, "Typing does not return to the first match");
        } finally {
            if ((await rows()).length > 0) await press("Escape");
        }
    }),

    test("The new page list keeps the highlighted row when its data changes", async (ctx) => {
        const popover = '[data-name="editor-categories-popover"]';
        const press = (key) => ctx.call("window.screen.pressKey", [key], { dialog: true });
        const list = () => ctx.call("window.screen.evaluate", [`() => {
            const rows = Array.from(document.querySelectorAll('${popover} [data-part=row]'));
            const active = rows.findIndex((row) => row.hasAttribute("data-active"));
            return { count: rows.length, active, ref: rows[active]?.dataset.itemRef ?? "", focused: active >= 0 && rows[active] === document.activeElement };
        }`], { dialog: true });
        const profiles = await ctx.app.settings.get("browser-profiles");
        try {
            await ctx.call("window.screen.click", ['[data-name="page-tabs-add"] [data-name="split-caret"]'], { dialog: true });
            await ctx.waitFor(list, ({ count }) => count > 3);
            for (let step = 0; step < 3; step++) await press("ArrowDown");
            const before = await ctx.waitFor(list, ({ active }) => active === 2, { timeout: 5000 });
            // A new browser profile is a new row, as a board that loads in the background is.
            await ctx.call("settings.set", ["browser-profiles", [...profiles, { name: "us2655", color: "Dodger Blue" }]], { dialog: true });
            const after = await ctx.waitFor(list, ({ count }) => count === before.count + 1, { timeout: 5000 });
            ctx.expect({ ref: after.ref, focused: after.focused }).toEqual({ ref: before.ref, focused: true });
            await press("ArrowDown");
            await ctx.waitFor(list, ({ active }) => active === after.active + 1, { timeout: 5000, message: "Arrow Down goes on from the kept row" });
        } finally {
            if ((await list()).count > 0) await press("Escape");
            await ctx.app.settings.set("browser-profiles", profiles);
        }
    }),

    test("the new page list opens at once and fills in the icons of boards without building its rows again", async (ctx) => {
        const source = fixtureBoard(ctx, "toolbar-values/board");
        const manifest = JSON.parse(await ctx.app.fs.read(path.join(source, "board-manifest.json")));
        const roots = ["one", "two", "three"].map((name) => ctx.fixture(`${folder}/live-icons/${name}`));
        const names = roots.map((root) => path.basename(root));
        try {
            for (const root of roots) {
                await ctx.app.fs.write(path.join(root, "index.html"), "<p>board</p>");
                await ctx.app.fs.write(path.join(root, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
                await ctx.app.fs.write(path.join(root, "board-manifest.json"),
                    JSON.stringify({ ...manifest, name: path.basename(root), settings: undefined }));
                await trustFixtureBoard(ctx, root);
            }
            // In one call, because the icons come within a few frames after the list.
            const result = await ctx.call("window.screen.evaluate", [`async () => {
                const rows = () => Array.from(document.querySelectorAll('[data-name="editor-categories-popover"] [data-part=row]'));
                const boards = (list) => list.filter((row) => ${JSON.stringify(names)}.includes(row.textContent.trim()));
                document.querySelector('[data-name="page-tabs-add"] [data-name="split-caret"]').click();
                const first = rows();
                const iconsAtOpen = boards(first).filter((row) => row.querySelector("img")).length;
                const end = performance.now() + 5000;
                while (performance.now() < end && boards(rows()).some((row) => !row.querySelector("img"))) {
                    await new Promise((resolve) => setTimeout(resolve, 20));
                }
                const last = rows();
                return {
                    shownAtOnce: boards(first).length, iconsAtOpen,
                    icons: boards(last).filter((row) => row.querySelector("img")).length,
                    sameRows: first.length === last.length && first.every((row, index) => row === last[index]),
                };
            }`], { dialog: true });
            ctx.expect(result).toEqual({ shownAtOnce: 3, iconsAtOpen: 0, icons: 3, sameRows: true });
        } finally {
            const open = await ctx.call("window.screen.evaluate", ['() => Boolean(document.querySelector("[data-name=editor-categories-popover]"))'], { dialog: true });
            if (open) await ctx.call("window.screen.pressKey", ["Escape"], { dialog: true });
            for (const root of roots) await untrustBoard(ctx, root);
        }
    }),

    test("the language icon reacts to the mouse only on the active tab", async (ctx) => {
        const owned = new Set();
        const { screen } = ctx.app.window;
        const icon = (pageId) => `[data-name="page-tab"][data-page-id="${pageId}"] [data-name="tab-language"]`;
        const isHovered = (pageId) => screen.evaluate(
            `() => document.querySelector(${JSON.stringify(icon(pageId))}).matches(":hover")`);
        // By position: on an inactive tab the icon takes no mouse input, so a locator refuses it.
        const centerOf = async (pageId) => {
            const box = await screen.boundingBox(icon(pageId));
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const menuIsOpen = () => screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(MENU)}))`);
        try {
            const first = await openTextPage(ctx, `${folder}/language-icon`, "first.txt", "first page\n");
            owned.add(first.id);
            const second = await openTextPage(ctx, `${folder}/language-icon`, "second.txt", "second page\n");
            owned.add(second.id);
            await ctx.app.pages.showPage(second.id);

            await screen.mouseMove(await centerOf(second.id));
            ctx.expect(await isHovered(second.id)).toBe(true);
            await screen.mouseMove(await centerOf(first.id));
            ctx.expect(await isHovered(first.id)).toBe(false);

            await screen.clickAt(await centerOf(first.id));
            await ctx.waitFor((activeContext) => activeContext.app.pages.activePage.id, (id) => id === first.id);
            ctx.expect(await menuIsOpen()).toBe(false);
            await screen.click(icon(first.id));
            await ctx.waitFor(menuIsOpen, Boolean);
            await screen.pressKey("Escape");
            await ctx.waitFor(menuIsOpen, (open) => !open);
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),

    test("a sideways swipe scrolls the tab strip", async (ctx) => {
        const owned = new Set();
        try {
            const wrapper = '[data-name="page-tabs-wrapper"]';
            const strip = () => ctx.app.window.screen.evaluate(`() => {
                const element = document.querySelector('${wrapper}');
                return { left: element.scrollLeft, overflows: element.scrollWidth > element.clientWidth + 250 };
            }`);
            for (let index = 0; index < 24 && !(await strip()).overflows; index++) {
                const page = await openTextPage(ctx, `${folder}/swipe`, `a-rather-long-tab-name-number-${index}.txt`, "tab\n");
                owned.add(page.id);
            }
            ctx.expect((await strip()).overflows).toBe(true);
            const rewind = async () => {
                await ctx.app.window.screen.evaluate(`() => { document.querySelector('${wrapper}').scrollTo({ left: 0, behavior: "instant" }); return true; }`);
                await ctx.waitFor(strip, (value) => value.left === 0);
            };
            const scrolled = (message) => ctx.waitFor(strip, (value) => value.left > 0, { timeout: 3000, message });

            await rewind();
            await ctx.app.window.screen.wheel({ deltaX: 200, deltaY: 0 }, wrapper);
            await scrolled("a sideways swipe scrolls the strip");
            await rewind();
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: 200 }, wrapper);
            await scrolled("the wheel scrolls the strip");
            await rewind();
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: 200 }, wrapper, { modifiers: ["Shift"] });
            await scrolled("Shift + wheel scrolls the strip");

            await rewind();
            const zoomLevel = await ctx.app.window.zoomLevel;
            const zoomed = (level, message) => ctx.waitFor((active) => active.app.window.zoomLevel, (value) => value === level, { timeout: 3000, message });
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: -100 }, wrapper, { modifiers: ["Control"] });
            await zoomed(zoomLevel + 0.5, "Ctrl + wheel over the strip zooms in");
            await ctx.app.window.screen.wheel({ deltaX: 0, deltaY: 100 }, wrapper, { modifiers: ["Control"] });
            await zoomed(zoomLevel, "Ctrl + wheel over the strip zooms out");
            ctx.expect((await strip()).left).toBe(0);
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }),
];
