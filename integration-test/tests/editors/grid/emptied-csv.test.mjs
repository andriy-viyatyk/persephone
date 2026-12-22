import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';

const ROOT = 'us-2457-emptied-csv';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
const ADD_ROW = '[data-name="grid-editor-grid-csv"] .avg-add-row';

async function switchTo(ctx, id, editorId) {
    await ctx.app.pages[id].editorSwitches.switchTo(editorId);
    await ctx.waitFor(c => c.callText(`pages[${JSON.stringify(id)}].editor.id`), value => value === editorId);
}

/** Click a cell, F2, select all, type, Enter. */
async function editCell(ctx, selector, value) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    await screen.pressKey('F2');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'visible' });
    await screen.pressKey('Control+a');
    for (const character of value) await screen.pressKey(character);
    await screen.pressKey('Enter');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'detached' });
}

async function save(ctx, page) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
}

async function headerOn(ctx, id) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-csv-options"]');
    await screen.click('[data-name="csv-options-header"]');
    await ctx.waitFor(c => c.app.pages[id].editor.csvWithColumns, value => value === true);
    await screen.pressKey('Escape');
    await screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
}

async function columnKeys(ctx, id) {
    return (await ctx.app.pages[id].editor.columns).map(column => column.key);
}

async function waitRows(ctx, id, expected) {
    await ctx.waitFor(c => c.app.pages[id].editor.rowCount, count => count === expected);
}

async function deleteAll(ctx, id, key) {
    const screen = ctx.app.window.screen;
    await screen.click(cell(0, key));
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+A to itself
    await screen.pressKey('Control+a');
    await screen.pressKey('Control+Delete');
    await waitRows(ctx, id, 0);
}

async function addRow(ctx, id) {
    await ctx.app.window.screen.click(ADD_ROW);
    await waitRows(ctx, id, 1);
}

/** One test body with one page, closed afterwards. */
function scenario(name, file, content, rows, body) {
    return test(name, async ctx => {
        let page;
        try {
            page = await open(ctx, `${ROOT}/${file}`, content, 'grid-csv');
            if (rows.header) await headerOn(ctx, page.id);
            await waitRows(ctx, page.id, rows.count);
            await body(ctx, page);
        } finally {
            const screen = ctx.app.window.screen;
            if (await screen.evaluate(`() => document.querySelector('[data-name="csv-options"]') ? 'open' : 'closed'`) === 'open') await screen.pressKey('Escape');
            if (page) await closePage(ctx, page.id);
        }
    });
}

export default [
    scenario('Deleting every row of a header CSV keeps the header in the file', 'header/people.csv', 'name,city\nAda,Kyiv\nBo,Lviv\n', { header: true, count: 2 }, async (ctx, page) => {
        await deleteAll(ctx, page.id, 'name');
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['name', 'city']);
        ctx.expect(await save(ctx, page)).toBe('name,city\n');
        await switchTo(ctx, page.id, 'monaco');
        await switchTo(ctx, page.id, 'grid-csv');
        await ctx.app.window.screen.waitFor({ selector: ADD_ROW, state: 'visible' });
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['name', 'city']);
        await addRow(ctx, page.id);
        await editCell(ctx, cell(0, 'name'), 'z');
        ctx.expect(await save(ctx, page)).toBe('name,city\nz,\n');
    }),
    scenario('An emptied semicolon CSV keeps its quoted header', 'semicolon/names.csv', '"last;first";city\n"Lovelace;Ada";Kyiv\n', { header: true, count: 1 }, async (ctx, page) => {
        await deleteAll(ctx, page.id, 'city');
        ctx.expect(await save(ctx, page)).toBe('"last;first";city\n');
    }),
    scenario('Deleting every row of a headerless CSV empties the file', 'headerless/data.csv', 'a1,b1\na2,b2\n', { header: false, count: 2 }, async (ctx, page) => {
        await deleteAll(ctx, page.id, 'a');
        ctx.expect(await save(ctx, page)).toBe('');
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['a', 'b']);
        await addRow(ctx, page.id);
        ctx.expect(await save(ctx, page)).toBe(',\n');
    }),
    scenario('A script that deletes every row leaves the header', 'script/people.csv', 'name,city\nAda,Kyiv\nBo,Lviv\n', { header: true, count: 2 }, async (ctx, page) => {
        const editor = ctx.app.pages[page.id].editor;
        await editor.deleteRows(await editor.rowKeys);
        await waitRows(ctx, page.id, 0);
        // The script leaves the keyboard outside the Grid.
        await ctx.app.window.screen.click('.avg-header-cell[data-column-key="name"]');
        ctx.expect(await save(ctx, page)).toBe('name,city\n');
    }),
];
