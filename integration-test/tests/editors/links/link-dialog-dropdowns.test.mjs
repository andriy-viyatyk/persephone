// US-2622: what opens a dropdown of the Edit Link dialog, and where its highlight is. Keys are pressed with no
// target, the way a user presses them: they go to the focused element.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog } from "../../helpers/shell-helpers.mjs";
import {
    chooseMenuItem, cleanUp, clickElement, evaluate, linkRow, openLinksPage, pressKey, rightClick, waitForElement,
} from "./helpers.mjs";

const TARGET = '[data-name="edit-link-target"]';
const CATEGORY = '[data-name="edit-link-category"]';
const TAGS = '[data-name="edit-link-tags"] [data-type="path-input"]';
const LISTS = '[data-type="popover"] [role="listbox"], [data-type="popover"][role="listbox"]';

const link = (id, title, extra = {}) => ({
    id, title, href: `https://example.com/${title.toLowerCase()}`, category: "", tags: [], ...extra,
});

const manyTags = Array.from({ length: 20 }, (_, index) => `tag${String(index + 1).padStart(2, "0")}`);

const defaultLinks = [link("a", "Alpha", { category: "Work" }), link("b", "Beta", { tags: ["one"] })];

async function openDialog(ctx, folder, links = defaultLinks) {
    const page = await openLinksPage(ctx, `us-2622/${folder}`, "collection.link.json",
        JSON.stringify({ links, state: {} }, null, 2) + "\n");
    await rightClick(ctx, linkRow(links[0].title));
    await chooseMenuItem(ctx, "link-edit");
    await waitForElement(ctx, element(`[data-name="edit-link-save"]`));
    return page;
}

const element = (selector) => ({ selector, find: `document.querySelector(${JSON.stringify(selector)})`, label: selector });
const click = (ctx, selector, options) => clickElement(ctx, element(selector), options);
const type = (ctx, selector, text) => ctx.call("window.screen.type", [selector, text], { dialog: true });

/** What a dropdown field shows, and which row of its list is highlighted. */
const fieldState = (ctx, root) => evaluate(ctx, `() => {
    const root = document.querySelector(${JSON.stringify(root)});
    if (!root) return null;
    const input = root.querySelector("input");
    // Recycled list rows stay in the DOM, hidden.
    const rows = Array.from(document.querySelectorAll('[data-type="popover"] [role="option"]'))
        .filter((row) => row.checkVisibility({ checkVisibilityCSS: true }));
    const active = rows.find((row) => row.hasAttribute("data-active"));
    const described = input.getAttribute("aria-activedescendant");
    return {
        state: root.dataset.state,
        value: input.value,
        focused: document.activeElement === input,
        // The highlighted part of a label is written with non-breaking spaces.
        active: active?.textContent.replace(/\\s+/g, " ").trim() ?? null,
        described: described === null ? null : described === active?.id ? "active row" : described,
        lists: Array.from(document.querySelectorAll(${JSON.stringify(LISTS)})).filter((list) => list.checkVisibility()).length,
        options: rows.length,
    };
}`);

async function waitForField(ctx, root, expected, message) {
    const matches = (state) => Boolean(state) && Object.entries(expected).every(([key, value]) => state[key] === value);
    let last;
    await ctx.waitFor(async (active) => (last = await fieldState(active, root)), matches, { timeout: 5000, message })
        .catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(last)}`); });
    return last;
}

/** Click the field and the option; the focus stays in the closed field. */
async function choose(ctx, label) {
    await click(ctx, `${TARGET} input`);
    await waitForField(ctx, TARGET, { state: "open" });
    await clickElement(ctx, {
        selector: '[role="option"]',
        find: `Array.from(document.querySelectorAll('[role="option"]')).find((option) => option.checkVisibility({ checkVisibilityCSS: true }) && option.textContent.trim() === ${JSON.stringify(label)})`,
        label: `option ${label}`,
    });
    await waitForField(ctx, TARGET, { state: "closed", value: label, focused: true });
}

const dialogOpen = (ctx) => evaluate(ctx, `() => Boolean(document.querySelector('[data-name="edit-link-save"]'))`);
const waitForClosedDialog = (ctx) => ctx.waitFor(dialogOpen, (open) => !open, { timeout: 5000, message: "The dialog stayed open" });

async function end(ctx, page) {
    await closePendingDialog(ctx);
    await cleanUp(ctx, page);
}

/** The app's own context menu takes the focus and gives it back. */
async function contextMenuAndEscape(ctx, root) {
    await click(ctx, `${root} input`, { button: "right" });
    await ctx.waitFor((active) => evaluate(active, `() => document.querySelectorAll('[data-type="menu-list"]').length`), (count) => count > 0);
    await pressKey(ctx, "Escape");
    await ctx.waitFor((active) => evaluate(active, `() => document.querySelectorAll('[data-type="menu-list"]').length`), (count) => count === 0);
}

export default [
    test("US-2622 Typing in the target list highlights a listed row and Enter picks it", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "pick");
            await choose(ctx, "HTML Preview");
            await click(ctx, `${TARGET} input`);
            await type(ctx, `${TARGET} input`, "json");
            await waitForField(ctx, TARGET, { active: "JSON Grid" }, "No row was highlighted");
            await pressKey(ctx, "Enter");
            await waitForField(ctx, TARGET, { state: "closed", value: "JSON Grid" });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 The highlight follows the query and Arrow Down starts from it", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "follow");
            await choose(ctx, "Browser");
            await click(ctx, `${TARGET} input`);
            await type(ctx, `${TARGET} input`, "pre");
            await waitForField(ctx, TARGET, { active: "Markdown Preview", described: "active row" });
            await pressKey(ctx, "ArrowDown");
            await waitForField(ctx, TARGET, { active: "HTML Preview", described: "active row" });
            await type(ctx, `${TARGET} input`, "prezz");
            await waitForField(ctx, TARGET, { active: null, described: null, options: 0 });
            for (let index = 0; index < 5; index += 1) await pressKey(ctx, "Backspace");
            await waitForField(ctx, TARGET, { value: "", active: "Browser", described: "active row" });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Typing in a closed field replaces the label", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "replace");
            await choose(ctx, "Browser");
            await pressKey(ctx, "j");
            await waitForField(ctx, TARGET, { state: "open", value: "j", active: "JSON Grid" });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Tab passes the dialog fields without opening a list", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "tab");
            await click(ctx, '[data-name="edit-link-href"]');
            for (const root of [CATEGORY, TARGET, TAGS]) {
                await pressKey(ctx, "Tab");
                await waitForField(ctx, root, { focused: true });
                await waitForField(ctx, root, { state: "closed", lists: 0 });
            }
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Arrows and Escape open and close from the keyboard", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "arrows");
            await click(ctx, '[data-name="edit-link-href"]');
            for (const root of [CATEGORY, TARGET]) {
                await pressKey(ctx, "Tab");
                await waitForField(ctx, root, { focused: true, state: "closed" });
                await pressKey(ctx, "ArrowDown");
                await waitForField(ctx, root, { state: "open" });
                await pressKey(ctx, "Escape");
                await waitForField(ctx, root, { state: "closed", focused: true });
            }
            await pressKey(ctx, "Enter");
            await waitForField(ctx, TARGET, { state: "open" });
            await pressKey(ctx, "Escape");
            await waitForField(ctx, TARGET, { state: "closed" });
            ctx.expect(await dialogOpen(ctx)).toBe(true);
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 A context menu on the target field does not reopen it", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "menu-target");
            await choose(ctx, "Browser");
            await contextMenuAndEscape(ctx, TARGET);
            await waitForField(ctx, TARGET, { focused: true, state: "closed", lists: 0 });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 A context menu on the category field does not reopen it", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "menu-category");
            await click(ctx, `${CATEGORY} input`);
            await waitForField(ctx, CATEGORY, { state: "open" });
            await pressKey(ctx, "Escape");
            await waitForField(ctx, CATEGORY, { state: "closed" });
            await contextMenuAndEscape(ctx, CATEGORY);
            await waitForField(ctx, CATEGORY, { focused: true, state: "closed", lists: 0 });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Ctrl+Enter on a closed target field saves", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "submit");
            await choose(ctx, "Browser");
            await pressKey(ctx, "Control+Enter");
            await waitForClosedDialog(ctx);
            await ctx.waitFor((active) => active.app.pages[page.id].modified, Boolean);
            await evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-name="link-editor-root"]')).find((root) => root.checkVisibility()).focus()`);
            await pressKey(ctx, "Control+S");
            await ctx.waitFor((active) => active.app.pages[page.id].modified, (modified) => modified === false);
            const saved = JSON.parse(await ctx.callText("fs.read", [page.filePath]));
            ctx.expect(saved.links[0].target).toBe("browser");
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 The tag suggestions scroll with the highlight", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "scroll", [link("a", "Alpha"), link("b", "Beta", { tags: manyTags })]);
            await click(ctx, `${TAGS} input`);
            await waitForField(ctx, TAGS, { state: "open" });
            for (let index = 0; index < 15; index += 1) await pressKey(ctx, "ArrowDown");
            const inside = () => evaluate(ctx, `() => {
                const row = document.querySelector('[data-part="suggestion-row"][data-active]');
                const box = row?.closest('[data-type="popover"]').getBoundingClientRect();
                const rect = row?.getBoundingClientRect();
                return Boolean(rect) && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
            }`);
            await ctx.waitFor(inside, Boolean, { timeout: 5000, message: "The highlighted tag is out of view" });
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Space opens a closed target list without a query", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "space");
            await choose(ctx, "Browser");
            await pressKey(ctx, "Space");
            await waitForField(ctx, TARGET, { state: "open", value: "", active: "Browser", options: 9 });
            await pressKey(ctx, "Escape");
            await waitForField(ctx, TARGET, { state: "closed", value: "Browser" });
            ctx.expect(await dialogOpen(ctx)).toBe(true);
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Enter and Escape on a closed category field belong to the dialog", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "closed-keys");
            await click(ctx, '[data-name="edit-link-href"]');
            await pressKey(ctx, "Tab");
            await waitForField(ctx, CATEGORY, { focused: true, state: "closed", lists: 0 });
            await pressKey(ctx, "Enter");
            await waitForField(ctx, CATEGORY, { state: "closed", lists: 0, focused: true });
            await pressKey(ctx, "Escape");
            await waitForClosedDialog(ctx);
        } finally {
            await end(ctx, page);
        }
    }),

    test("US-2622 Tab after picking a tag by mouse closes the list", async (ctx) => {
        let page;
        try {
            page = await openDialog(ctx, "tag-tab", [link("a", "Alpha"), link("b", "Beta", { tags: ["one", "two", "three"] })]);
            await click(ctx, `${TAGS} input`);
            await waitForField(ctx, TAGS, { state: "open" });
            await click(ctx, '[data-part="suggestion-row"]');
            await waitForField(ctx, TAGS, { state: "closed", focused: true });
            await click(ctx, `${TAGS} input`);
            await waitForField(ctx, TAGS, { state: "open" });
            await ctx.call("window.screen.hover", ['[data-name="edit-link-title"]'], { dialog: true });
            await pressKey(ctx, "Tab");
            await waitForField(ctx, TAGS, { focused: false, state: "closed" });
        } finally {
            await end(ctx, page);
        }
    }),
];
