import { readFileSync } from 'node:fs';

export const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
export const header = key => `.avg-header-cell[data-column-key="${key}"]`;

/** Click a cell, F2, select all, type, Enter. */
export async function editCell(ctx, selector, value) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    await screen.pressKey('F2');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'visible' });
    await screen.pressKey('Control+a');
    for (const character of value) await screen.pressKey(character);
    await screen.pressKey('Enter');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'detached' });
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
