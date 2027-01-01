// US-2626: the lists of the Menu Bar stay current.
import { test } from "../../../lib/context.mjs";
import { closePendingDialog, waitForDialog, waitForPageEditorFocus } from "../../helpers/shell-helpers.mjs";
import { closePages } from "../../helpers/sidebar-helpers.mjs";

const rowSelector = '[data-name="sidebar-open-tabs"] [role="option"]';
const searchInput = '[data-name="menu-bar-content"] [data-name="tree-provider-search-input"]';

const dom = (ctx, fn) => ctx.call("window.screen.evaluate", [fn], { dialog: true });

const rowExpression = (title) => `Array.from(document.querySelectorAll(${JSON.stringify(rowSelector)}))
    .findIndex((row) => row.textContent.includes(${JSON.stringify(title)}))`;

/** Which of the two named rows carry the selection mark. */
const marks = (ctx, titles) => ctx.app.window.screen.evaluate(`() => {
    const rows = Array.from(document.querySelectorAll(${JSON.stringify(rowSelector)}));
    return ${JSON.stringify(titles)}.map((title) => Boolean(rows.find((row) => row.textContent.includes(title))?.getAttribute('aria-selected') === 'true'));
}`);

async function rowIndex(ctx, title) {
    return ctx.waitFor(() => ctx.app.window.screen.evaluate(`() => ${rowExpression(title)}`), (index) => index >= 0);
}

async function addPages(ctx, ownedIds, titles) {
    for (const title of titles) {
        const page = await ctx.app.pages.addEditorPage("monaco", "plaintext", title, "text\n");
        ownedIds.push(page.id);
    }
}

async function closeBar(ctx) {
    if (await ctx.app.window.menuBar.isOpen) await ctx.app.window.menuBar.close();
}

const shown = (ctx, selector) => ctx.app.window.screen.evaluate(`() => Boolean(document.querySelector(${JSON.stringify(selector)}))`);

const libraryShows = (ctx, fileName) => ctx.waitFor(
    () => ctx.app.window.screen.evaluate(
        `() => document.querySelector('[data-name="menu-bar-content"] [data-name="sidebar-script-library"]')?.textContent.includes(${JSON.stringify(fileName)}) ?? false`),
    Boolean,
);

export default [
    test("Open Tabs marks the tab that the user switches to while the list is open", async (ctx) => {
        const ownedIds = [];
        const titles = ["us-2626-mark-a.txt", "us-2626-mark-b.txt"];
        try {
            await addPages(ctx, ownedIds, titles);
            await ctx.app.window.menuBar.open("open-tabs");
            await rowIndex(ctx, titles[1]);
            await ctx.waitFor(() => marks(ctx, titles), ([first, second]) => !first && second);

            await ctx.app.window.screen.click(`[data-name="page-tab"][data-page-id="${ownedIds[0]}"]`);
            await ctx.waitFor(() => marks(ctx, titles), ([first, second]) => first && !second,
                { timeout: 5000, message: "the mark follows a tab click" });
            ctx.expect(await ctx.app.window.menuBar.isOpen).toBe(true);

            await ctx.app.window.screen.click(rowSelector, { nth: await rowIndex(ctx, titles[1]) });
            await ctx.waitFor(() => marks(ctx, titles), ([first, second]) => !first && second,
                { timeout: 5000, message: "the mark follows a row click" });
        } finally {
            await closeBar(ctx);
            await closePages(ctx, ownedIds);
        }
    }),

    test("Hovering a row of Open Tabs does not rebuild the other rows", async (ctx) => {
        const ownedIds = [];
        const titles = ["us-2626-hover-a.txt", "us-2626-hover-b.txt", "us-2626-hover-c.txt"];
        try {
            await addPages(ctx, ownedIds, titles);
            await ctx.app.window.menuBar.open("open-tabs");
            const first = await rowIndex(ctx, titles[0]);
            const probed = await rowIndex(ctx, titles[1]);
            const third = await rowIndex(ctx, titles[2]);
            await ctx.app.window.screen.evaluate(`() => {
                document.querySelectorAll(${JSON.stringify(rowSelector)})[${probed}].querySelector('svg, img').us2626Probe = true;
            }`);

            await ctx.app.window.screen.hover(rowSelector, { nth: first });
            await ctx.app.window.screen.hover(rowSelector, { nth: third });
            await ctx.waitFor(() => ctx.app.window.screen.evaluate(
                `() => document.querySelectorAll(${JSON.stringify(rowSelector)})[${third}].matches(':hover')`), Boolean);
            ctx.expect(await ctx.app.window.screen.evaluate(
                `() => document.querySelectorAll(${JSON.stringify(rowSelector)})[${probed}].querySelector('svg, img').us2626Probe === true`)).toBe(true);
        } finally {
            await closeBar(ctx);
            await closePages(ctx, ownedIds);
        }
    }),

    test("Open Tabs shows a language change of a page while the list is open", async (ctx) => {
        const ownedIds = [];
        const titles = ["us-2626-language"];
        const icon = () => ctx.app.window.screen.evaluate(
            `() => document.querySelectorAll(${JSON.stringify(rowSelector)})[${rowExpression(titles[0])}]?.querySelector('svg, img')?.outerHTML ?? ""`);
        try {
            await addPages(ctx, ownedIds, titles);
            await ctx.app.window.menuBar.open("open-tabs");
            await rowIndex(ctx, titles[0]);
            const before = await ctx.waitFor(icon, Boolean);
            await ctx.set(`pages[${JSON.stringify(ownedIds[0])}].language`, "typescript");
            await ctx.waitFor(icon, (markup) => markup !== "" && markup !== before);
        } finally {
            await closeBar(ctx);
            await closePages(ctx, ownedIds);
        }
    }),

    test("Ctrl+F searches the Script Library right after its folder is linked", async (ctx) => {
        const folder = ctx.fixture("us-2626/linked");
        const previousPath = await ctx.app.settings.get("script-library.path");
        try {
            await closePendingDialog(ctx);
            await ctx.app.fs.write(`${folder}/us-2626-linked.js`, "// linked\n");
            await ctx.app.settings.set("script-library.path", "");
            await ctx.app.window.menuBar.open("open-tabs");
            await ctx.app.window.menuBar.open("script-library");
            await ctx.call("window.screen.click", ['[data-name="menu-bar-content"] [data-name="script-library-setup"]'], { dialog: true });
            await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Cancel"), { timeout: 5000 });
            await ctx.call("window.screen.click", ['[data-name="library-setup-cancel"]'], { dialog: true });
            await ctx.waitFor(() => dom(ctx, `() => document.activeElement?.getAttribute('data-name')`),
                (name) => name === "script-library-setup", { timeout: 5000, message: "Cancel returns the focus to the button" });
            await ctx.call("window.screen.click", ['[data-name="menu-bar-content"] [data-name="script-library-setup"]'], { dialog: true });
            await waitForDialog(ctx, "dialogs[0].buttons", (buttons) => buttons?.includes("Link"), { timeout: 5000 });
            await ctx.call("window.screen.click", ['[data-name="library-setup-copy-examples"]'], { dialog: true });
            await ctx.call("window.screen.type", ['[data-name="library-setup-folder"] input', folder], { dialog: true });
            await ctx.call("window.screen.click", ['[data-name="library-setup-link"]'], { dialog: true });
            await ctx.waitFor(() => dom(ctx, `() => Boolean(document.querySelector('[data-name="library-setup-dialog"]'))`),
                (open) => !open, { timeout: 5000 });
            await libraryShows(ctx, "us-2626-linked.js");

            await ctx.app.window.screen.pressKey("Control+F");
            await ctx.waitFor(() => shown(ctx, searchInput), Boolean, { timeout: 5000, message: "Ctrl+F shows the search box" });
        } finally {
            await closePendingDialog(ctx);
            await closeBar(ctx);
            await ctx.app.settings.set("script-library.path", previousPath);
        }
    }),

    test("A page that was just shown does not take the keyboard from the open Menu Bar", async (ctx) => {
        const ownedIds = [];
        try {
            await addPages(ctx, ownedIds, ["us-2718-first.txt", "us-2718-second.txt"]);
            // A page that is shown takes the focus a moment later; the bar is open by then.
            const inBar = await ctx.app.window.screen.evaluate(`() => new Promise((resolve) => {
                document.querySelector('[data-name="page-tab"][data-page-id="${ownedIds[0]}"]').click();
                document.querySelector('[data-name="persephone-menu"]').click();
                const isInBar = () => Boolean(document.activeElement?.closest('[data-name="menu-bar-content"]'));
                const before = isInBar();
                setTimeout(() => resolve({ before, after: isInBar() }), 600);
            })`);
            ctx.expect(inBar).toEqual({ before: true, after: true });
            await ctx.app.window.menuBar.close();
            await waitForPageEditorFocus(ctx, ownedIds[0]);
        } finally {
            await closeBar(ctx);
            await closePages(ctx, ownedIds);
        }
    }),

    test("The partner of a group chosen in the open Menu Bar has the keyboard when the bar closes", async (ctx) => {
        const ownedIds = [];
        try {
            await addPages(ctx, ownedIds, ["us-2718-left.txt", "us-2718-right.txt"]);
            const [left, right] = ownedIds;
            await ctx.app.pages.group(left, right);
            await ctx.app.pages.showPage(left);
            await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id="${left}"] [data-name="page-editor"]`);
            await waitForPageEditorFocus(ctx, left);

            await ctx.app.window.menuBar.open("open-tabs");
            await ctx.app.window.screen.click(rowSelector, { nth: await rowIndex(ctx, "us-2718-right.txt") });
            await ctx.waitFor((active) => active.app.pages.activePage, (page) => page.id === right);
            // A page that is shown takes the focus a moment later. The open bar has kept it by then.
            ctx.expect(await ctx.app.window.screen.evaluate(`() => new Promise((resolve) => setTimeout(
                () => resolve(Boolean(document.activeElement?.closest('[data-name="menu-bar-content"]'))), 600))`)).toBe(true);
            await ctx.app.window.screen.pressKey("Escape");
            await waitForPageEditorFocus(ctx, right);
        } finally {
            await closeBar(ctx);
            await closePages(ctx, ownedIds);
        }
    }),

    test("Ctrl+F searches the Script Library after its folder is changed", async (ctx) => {
        const folderA = ctx.fixture("us-2626/first");
        const folderB = ctx.fixture("us-2626/second");
        const previousPath = await ctx.app.settings.get("script-library.path");
        try {
            await ctx.app.fs.write(`${folderA}/us-2626-first.js`, "// first\n");
            await ctx.app.fs.write(`${folderB}/us-2626-second.js`, "// second\n");
            await ctx.app.window.menuBar.open("open-tabs");
            await ctx.app.settings.set("script-library.path", folderA);
            await ctx.app.window.menuBar.open("script-library");
            await libraryShows(ctx, "us-2626-first.js");
            await ctx.app.settings.set("script-library.path", folderB);
            await libraryShows(ctx, "us-2626-second.js");

            await ctx.app.window.screen.click('[data-name="menubar-folders"] [role="option"]', {
                nth: await ctx.app.window.screen.evaluate(
                    `() => Array.from(document.querySelectorAll('[data-name="menubar-folders"] [role="option"]'))
                        .findIndex((row) => row.textContent.trim().endsWith("Script Library"))`),
            });
            await ctx.app.window.screen.pressKey("Control+F");
            await ctx.waitFor(() => shown(ctx, searchInput), Boolean, { timeout: 5000, message: "Ctrl+F shows the search box" });
            await ctx.app.window.screen.type(`${searchInput} input`, "second");
            await libraryShows(ctx, "us-2626-second.js");
        } finally {
            await closeBar(ctx);
            await ctx.app.settings.set("script-library.path", previousPath);
        }
    }),
];
