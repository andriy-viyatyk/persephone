import { close, open } from "../../helpers/pilot-helpers.mjs";
import { dialogText } from "../../helpers/sidebar-helpers.mjs";
import { DIALOG_BUTTON, TREE_ARROW } from "../../helpers/ui-parts.mjs";

export const collectionContent = JSON.stringify({
    links: [
        { id: "docs", title: "Documentation", href: "https://example.com/docs", category: "Reference", tags: ["guide", "web"] },
        { id: "tools", title: "Developer Tools", href: "https://tools.example.net/", category: "Reference/Tools", tags: ["cli"] },
        { id: "news", title: "News", href: "https://news.example.org/", category: "Reading", tags: ["web"] },
    ],
    state: {},
}, null, 2) + "\n";

export async function openLinksPage(ctx, folder, filename = "collection.link.json", content = collectionContent) {
    return open(ctx, `${folder}/${filename}`, content, "link-view");
}

export async function reopenLinksPage(ctx, filePath) {
    const page = await ctx.app.pages.openFile(filePath);
    const node = ctx.handle(ctx.app.pages[page.id]);
    await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "link-view");
    return { ...page, node, filePath };
}

export async function closeLinksPage(ctx, page) {
    if (!page) return;
    if (await ctx.app.pages[page.id].modified) {
        await ctx.app.pages[page.id].editorSwitches.switchTo("monaco");
        await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].editor.id, (editor) => editor === "monaco");
        await ctx.app.pages[page.id].editor.saveFile();
        await ctx.waitFor((activeContext) => activeContext.app.pages[page.id].modified, (modified) => modified === false);
    }
    await close(ctx, page.id);
}

export async function screenSnapshot(ctx) {
    return ctx.callText("window.screen.snapshot", [{ maxChars: 16000 }]);
}

// ── Helpers of the link operation tests ─────────────────────────────

const TRAIT_MIME = "application/persephone-trait";
const TREE_ROWS = '[data-name="link-category-panel"] [role="treeitem"]';
const LIST_ROWS = '[data-name="link-row"]';

/** Only the active page's elements count: the other pages stay in the DOM, hidden. */
const visible = "(element) => element.checkVisibility({ checkVisibilityCSS: true })";
const lines = "(element) => element.innerText.split('\\n').map((line) => line.trim())";

const rowExpression = (selector, label) =>
    `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((row) => (${visible})(row) && (${lines})(row).includes(${JSON.stringify(label)}))`;

export const treeRow = (label) => ({ selector: TREE_ROWS, find: rowExpression(TREE_ROWS, label), label: `tree row ${label}` });
export const linkRow = (title) => ({ selector: LIST_ROWS, find: rowExpression(LIST_ROWS, title), label: `list row ${title}` });
export const center = {
    selector: '[data-name="link-editor-center"]',
    find: `Array.from(document.querySelectorAll('[data-name="link-editor-center"]')).find(${visible})`,
    label: "link list area",
};

/** A read that works while a dialog or a menu is open. */
export const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });

export async function waitForElement(ctx, target) {
    await ctx.waitFor((active) => evaluate(active, `() => Boolean(${target.find})`), Boolean, { message: `No ${target.label}` });
}

/** A view that draws its content again after the mark loses the marked element, which is then marked once more. */
export async function clickElement(ctx, target, options = {}) {
    try { await markAndClick(ctx, target, options); }
    catch (error) {
        if (!/Element not found/.test(error.message) || await evaluate(ctx, `() => Boolean(document.querySelector("[data-test-target]"))`)) throw error;
        await markAndClick(ctx, target, options);
    }
}

async function markAndClick(ctx, target, options) {
    await waitForElement(ctx, target);
    // `nth` of a screen click does not follow querySelectorAll, so the element is marked and clicked by the mark.
    await evaluate(ctx, `() => {
        document.querySelectorAll("[data-test-target]").forEach((element) => element.removeAttribute("data-test-target"));
        ${target.find}.setAttribute("data-test-target", "");
    }`);
    await ctx.call("window.screen.click", ["[data-test-target]", options], { dialog: true });
}

/** Right-click the element and return the ids of the menu that opens. */
export async function rightClick(ctx, target) {
    await clickElement(ctx, target, { button: "right" });
    const items = await ctx.call("menus[0].items", undefined, { dialog: true });
    return items.map((item) => item.id);
}

export async function chooseMenuItem(ctx, id) {
    await ctx.call("menus[0].click", [id], { dialog: true });
}

export async function pressKey(ctx, key) {
    await ctx.call("window.screen.pressKey", [key], { dialog: true });
}

export async function expandTreeRow(ctx, label) {
    const row = treeRow(label);
    await waitForElement(ctx, row);
    await evaluate(ctx, `() => { const row = ${row.find}; if (row.getAttribute("aria-expanded") === "false") row.querySelector("${TREE_ARROW}").click(); }`);
}

export async function focusTree(ctx) {
    await evaluate(ctx, `() => { const tree = Array.from(document.querySelectorAll('[data-name="link-category-panel"] [role="tree"]')).find(${visible}); tree.focus(); }`);
}

export async function waitForDialog(ctx, message = "No dialog opened") {
    return ctx.waitFor(dialogText, Boolean, { message, timeout: 5000 });
}

export async function answerDialog(ctx, label) {
    const selector = DIALOG_BUTTON;
    const nth = await evaluate(ctx, `() => Array.from(document.querySelectorAll(${JSON.stringify(selector)})).findIndex((button) => button.textContent.trim() === ${JSON.stringify(label)})`);
    await ctx.call("window.screen.click", [selector, { nth }], { dialog: true });
    await ctx.waitFor(dialogText, (text) => text === "", { message: `The dialog stayed open after ${label}` });
}

/** For "nothing happens" checks: sample for a short bounded time and return the first truthy sample. */
export async function sample(probe, duration = 1500) {
    const end = Date.now() + duration;
    let value;
    do {
        value = await probe();
    } while (!value && Date.now() < end);
    return value;
}

export const isModified = (ctx, page) => ctx.app.pages[page.id].modified;

export async function activate(ctx, page) {
    await ctx.app.pages.showPage(page.id);
    await waitForElement(ctx, center);
}

/**
 * `window.screen.drag` refuses HTML5 drags, so the drag events are dispatched in the window. Call only on rows of a
 * link collection: a drag on a local file tree is a real OS drag. `items` replaces what the drag carries.
 */
export async function startDrag(ctx, source, items) {
    await waitForElement(ctx, source);
    const carried = await evaluate(ctx, `() => {
        const source = ${source.find};
        const transfer = new DataTransfer();
        window.__testDrag = { source, transfer };
        source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        const raw = transfer.getData(${JSON.stringify(TRAIT_MIME)});
        if (!raw) return false;
        const items = ${JSON.stringify(items ?? null)};
        if (items) {
            const payload = JSON.parse(raw);
            payload.data.items = items;
            transfer.setData(${JSON.stringify(TRAIT_MIME)}, JSON.stringify(payload));
        }
        return true;
    }`);
    if (!carried) throw new Error(`The drag of ${source.label} carried no data.`);
}

export async function dropOn(ctx, target) {
    await waitForElement(ctx, target);
    await evaluate(ctx, `() => {
        const { source, transfer } = window.__testDrag;
        const target = ${target.find};
        const init = { bubbles: true, cancelable: true, dataTransfer: transfer };
        for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, init));
        source.dispatchEvent(new DragEvent("dragend", init));
        delete window.__testDrag;
    }`);
}

export async function drag(ctx, source, target) {
    await startDrag(ctx, source);
    await dropOn(ctx, target);
}

export const linkTitles = (ctx) => evaluate(ctx, `() => Array.from(document.querySelectorAll('${LIST_ROWS}')).filter(${visible}).map((row) => (${lines})(row)[0])`);

export const readCollection = async (ctx, page) => JSON.parse(await ctx.callText("fs.read", [page.filePath]));

export async function save(ctx, page) {
    await evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-name="link-editor-root"]')).find(${visible}).focus()`);
    await pressKey(ctx, "Control+S");
    await ctx.waitFor((active) => isModified(active, page), (modified) => modified === false, { message: "The page was not saved" });
}

export async function saveAndRead(ctx, page) {
    await ctx.waitFor((active) => isModified(active, page), Boolean, { message: "The page did not become modified" });
    await save(ctx, page);
    return readCollection(ctx, page);
}

/** Hide the notifications that are already on screen from `newToastText`. */
export const markToasts = (ctx) => evaluate(ctx, `() => document.querySelectorAll('[data-type="notification"]').forEach((toast) => toast.setAttribute("data-test-seen", ""))`);
export const newToastText = (ctx) => evaluate(ctx, `() => Array.from(document.querySelectorAll('[data-type="notification"]:not([data-test-seen])')).map((toast) => toast.textContent).join("\\n")`);

/** Close what a failed test may have left open, then the pages. */
export async function cleanUp(ctx, ...pages) {
    await ctx.call("menus[0].close", [], { dialog: true }).catch(() => undefined);
    if (await dialogText(ctx).catch(() => "")) await pressKey(ctx, "Escape").catch(() => undefined);
    for (const page of pages) await closeLinksPage(ctx, page).catch(() => undefined);
}
