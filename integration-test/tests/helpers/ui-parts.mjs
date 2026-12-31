/**
 * How the tests find what persephone-ui-kit draws by itself. Its fixed names are in ui-kit/packages/core/docs/testing.md.
 * A name or class of the kit that more than one test file needs is here, so a change of the kit is a change of this file.
 */

/** A menu, also a submenu, which is named after its row: `open-with-menu`. It is in the page only while it is open. */
export const MENU = ".pk-menu";
export const MENU_ROW = ".pk-menu-item";
export const menuRow = (id) => `${MENU_ROW}[data-name="${id}"]`;
/** The text of a menu row, without its hot key. */
export const MENU_ROW_LABEL = ".pk-menu-label";

export const TOOLTIP = '[role="tooltip"]';

export const DIALOG = '[data-type="dialog"]';
export const DIALOG_TITLE = `${DIALOG} [data-name="dialog-title"]`;
/** The x. */
export const DIALOG_CLOSE = `${DIALOG} [data-name="dialog-close"]`;
/** The buttons of a dialog: the main action first, Cancel last. Not the x in its header. */
export const DIALOG_BUTTON = ".pk-dialog-buttons > button";

export const TOAST = '[data-type="notification"]';
const TOAST_CLOSE = '[data-name="notification-close"]';

/** What lies over the window while something runs. */
export const PROGRESS = '[data-name="progress-cover"]';
export const PROGRESS_CANCEL = '[data-name="progress-cancel"]';

/** The text of a row of a list or tree. The row itself is an `option` or a `treeitem`. */
export const ROW_LABEL = ".pk-list-label";
/** Opens and closes a branch of a tree. A click beside it chooses the row. */
export const TREE_ARROW = ".pk-list-arrow";
/** In the row below a folder that could not be loaded. */
export const TRY_AGAIN = '[data-name="try-again"]';

/** The parts of the path that a breadcrumb shows, without those that have no room. */
export const BREADCRUMB_PART = ".pk-breadcrumb-place:not([hidden]) > .pk-breadcrumb-part";

/** Removes the text of the input that the mouse is on. */
export const CLEAR_INPUT = ".pk-clear";

const evaluate = (ctx, script) => ctx.call("window.screen.evaluate", [script], { dialog: true });

/** Press the x of every toast. One that stays open covers the toolbar for the next click. */
export async function closeToasts(ctx) {
    await ctx.waitFor((active) => evaluate(active, `() => {
        const buttons = [...document.querySelectorAll(${JSON.stringify(TOAST_CLOSE)})];
        buttons.forEach((button) => button.click());
        return buttons.length;
    }`), (count) => count === 0, { dialog: true, message: "the toasts close" });
}

/** Whether a menu row can be chosen, as an expression for a script in the window. `row` is such an expression too. */
export const isRowEnabled = (row) => `Boolean(${row}) && ${row}.getAttribute("aria-disabled") !== "true"`;

/**
 * Choose a row of a browser page's menu. By DOM clicks through a script: `window.screen` is refused while a private page
 * is visible, and so is `pages.activePage`. A row is disabled until the browser tab knows its address, and an open menu
 * keeps that state, so the menu is opened again until it is enabled.
 */
export async function choosePageMenu(ctx, pageId, id) {
    await ctx.app.pages.showPage(pageId);
    await ctx.waitFor((active) => active.script(`
        const row = document.querySelector('[data-name="page-menu"] ${menuRow(id)}');
        const enabled = ${isRowEnabled("row")};
        (enabled ? row : document.querySelector('[data-name="page-slot"][data-page-id="${pageId}"] [data-name="toolbar-more"]'))?.click();
        return enabled;`), (text) => text === "true", { message: `the page menu offers ${id}` });
}

/** The list below a select, a path or the tags of a field, while it is open. */
export const FIELD_LIST = ".pk-select-list";
/** Whether that list is open, as an expression. `field` is the input or an element around it. */
export const isFieldOpen = (field) =>
    `Boolean(document.querySelector(${JSON.stringify(field)})?.matches('[aria-expanded="true"], :has([aria-expanded="true"])'))`;
