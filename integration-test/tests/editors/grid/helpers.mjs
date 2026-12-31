import { readFileSync } from 'node:fs';
import { MENU } from '../../helpers/ui-parts.mjs';

export const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
export const header = key => `[data-type="header-cell"][data-column-key="${key}"]`;
export const headerTitle = key => `${header(key)} .pk-grid-header-title`;
export const CELL_EDITOR = '[data-type="cell-editor"]';
export const ADD_ROW = '[data-name="grid-editor-grid-csv"] [data-pk-grid-action="add-row"]';

export const COLUMNS_LIST = '.pk-grid-columns-popover';
const FILTER = '.pk-grid-filter-popover';
/** The conditions of a filter by the words of its menu. */
const CONDITIONS = {
    in: 'is any of', contains: 'contains', equals: 'equals', startsWith: 'starts with', blank: 'is empty', notBlank: 'is not empty',
};

/** Hide or show a column in the list of the Columns button, which takes effect at once. A column without a name is there as "(key)". */
export async function toggleColumn(ctx, label) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-columns"]');
    await screen.click(`${COLUMNS_LIST} [role="option"]:has-text(${JSON.stringify(label)})`);
    await screen.pressKey('Escape');
    await screen.waitFor({ selector: COLUMNS_LIST, state: 'detached' });
}

/** Filter a column by a condition; `enter` gives what belongs to it, a text or a click on a value. */
async function setFilter(ctx, key, op, enter) {
    const screen = ctx.app.window.screen;
    // The filter button is hover-gated (grid guide); hover its header first.
    await screen.hover(header(key));
    await screen.click(`${header(key)} [data-type="filter-button"]`);
    await screen.waitFor({ selector: FILTER, state: 'visible' });
    await screen.click(`${FILTER} [data-action="condition"]`);
    await screen.click(`${MENU} >> text=${JSON.stringify(CONDITIONS[op])}`);
    await enter(screen);
    await screen.click(`${FILTER} [data-action="apply"]`);
    await screen.waitFor({ selector: FILTER, state: 'detached' });
}

export const setTextFilter = (ctx, key, op, text) => setFilter(ctx, key, op, async screen => {
    if (text !== undefined) await screen.type(`${FILTER} input[type="text"]`, text);
});

export const setValueFilter = (ctx, key, value) => setFilter(ctx, key, 'in',
    screen => screen.click(`${FILTER} [role="option"]:has-text(${JSON.stringify(value)})`));

/** Click a cell, F2, select all, type, Enter. */
export async function editCell(ctx, selector, value) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    await screen.pressKey('F2');
    await screen.waitFor({ selector: CELL_EDITOR, state: 'visible' });
    await screen.pressKey('Control+a');
    for (const character of value) await screen.pressKey(character);
    await screen.pressKey('Enter');
    await screen.waitFor({ selector: CELL_EDITOR, state: 'detached' });
}

/** Ctrl+S and return the file. `focus` is clicked first: a facade edit does not give the page the focus. */
export async function save(ctx, page, focus) {
    if (focus) await ctx.app.window.screen.click(focus);
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
}

/** Save and compare the file on disk. */
export async function saved(ctx, page, expected) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    ctx.expect(readFileSync(page.filePath, 'utf8')).toBe(expected);
}

export async function headerOn(ctx, id) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-csv-options"]');
    await screen.click('[data-name="csv-options-header"]');
    await ctx.waitFor(c => c.app.pages[id].editor.csvWithColumns, value => value === true);
    await screen.pressKey('Escape');
    await screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
}

export async function switchTo(ctx, id, editorId) {
    await ctx.app.pages[id].editorSwitches.switchTo(editorId);
    await ctx.waitFor(c => c.callText(`pages[${JSON.stringify(id)}].editor.id`), value => value === editorId);
}

export async function columnKeys(ctx, id) {
    return (await ctx.app.pages[id].editor.columns).map(column => column.key);
}

/** Apply Edit Columns and put the keyboard back into the Grid, as a user does before Ctrl+S. */
export async function applyColumns(ctx, gridId) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await screen.click(`[data-name="grid-editor-${gridId}"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
}
