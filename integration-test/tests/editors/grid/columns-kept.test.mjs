import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';

const ROOT = 'us-2448-columns-kept';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
const header = key => `.avg-header-cell[data-column-key="${key}"]`;

/** Opens the file straight in the Grid (the file name picks it), with no editor switch. */
async function openDirect(ctx, file, content, editorId) {
    const filePath = ctx.fixture(`${ROOT}/${file}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.openFile(filePath);
    await ctx.waitFor(c => c.app.pages[page.id].editor.id, value => value === editorId);
    await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count > 0);
    return { id: page.id, filePath };
}

async function switchTo(ctx, id, editorId) {
    await ctx.app.pages[id].editorSwitches.switchTo(editorId);
    await ctx.waitFor(c => c.callText(`pages[${JSON.stringify(id)}].editor.id`), value => value === editorId);
}

/** Replace the text in the Text editor and come back to the Grid. */
async function textEdit(ctx, id, gridId, content) {
    await switchTo(ctx, id, 'monaco');
    await ctx.script(`app.pages.findPage(${JSON.stringify(id)}).content = ${JSON.stringify(content)};\ntrue;`);
    await switchTo(ctx, id, gridId);
    await ctx.waitFor(c => c.app.pages[id].editor.rowCount, count => count > 0);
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

const lines = text => text.split(/\r?\n/).filter(Boolean);

async function columnKeys(ctx, id) {
    return (await ctx.app.pages[id].editor.columns).map(column => column.key);
}

async function hideColumn(ctx, popoverRow) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-columns"]');
    await screen.click(cell(popoverRow, 'visible'));
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
}

async function headerOn(ctx, id) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-csv-options"]');
    await screen.click('[data-name="csv-options-header"]');
    await ctx.waitFor(c => c.app.pages[id].editor.csvWithColumns, value => value === true);
    await screen.pressKey('Escape');
    await screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
}

/** Apply Edit Columns and put the keyboard back into the Grid, as a user does before Ctrl+S. */
async function applyColumns(ctx, gridId) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await screen.click(`[data-name="grid-editor-${gridId}"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
}

/** One test body with one page, closed afterwards. */
function scenario(name, body) {
    return test(name, async ctx => {
        const pages = [];
        try {
            await body(ctx, page => { pages.push(page.id); return page; });
        } finally {
            // A failed step may leave a popover open; it would cover the next test's page.
            const screen = ctx.app.window.screen;
            for (const [popover, close] of [['columns-options', () => screen.click('[data-name="columns-options-cancel"]')], ['csv-options', () => screen.pressKey('Escape')]]) {
                if (await screen.evaluate(`() => document.querySelector('[data-name="${popover}"]') ? 'open' : 'closed'`) === 'open') await close();
            }
            for (const id of pages) await closePage(ctx, id);
        }
    });
}

export default [
    scenario('A CSV opened straight in the Grid keeps every column when a cell is edited', async (ctx, track) => {
        const page = track(await openDirect(ctx, 'direct/data.grid.csv', 'name,city,age\nAda,Kyiv,36\nBo,Lviv,41\n', 'grid-csv'));
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['a', 'b', 'c']);
        await editCell(ctx, cell(1, 'b'), 'z');
        ctx.expect(lines(await save(ctx, page))).toEqual(['name,city,age', 'Ada,z,36', 'Bo,Lviv,41']);
    }),
    scenario('A new Grid page does not stay limited to its placeholder column', async (ctx, track) => {
        const page = track(await ctx.app.pages.addEditorPage('grid-csv', 'csv', 'untitled.grid.csv'));
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === 1);
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['a']);
        await textEdit(ctx, page.id, 'grid-csv', 'a1,b1,c1\na2,b2,c2\n');
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['a', 'b', 'c']);
        await editCell(ctx, cell(0, 'a'), 'z');
        await ctx.waitFor(c => c.callText(`pages[${JSON.stringify(page.id)}].content`), value => value.startsWith('z'));
        ctx.expect(lines(await ctx.callText(`pages[${JSON.stringify(page.id)}].content`))).toEqual(['z,b1,c1', 'a2,b2,c2']);
    }),
    scenario('A column added in Text shows up and a hidden column stays hidden and saved', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/hidden/hidden.csv`, 'a1,b1,c1\na2,b2,c2\n', 'grid-csv'));
        await hideColumn(ctx, 1);
        await ctx.waitFor(c => c.app.pages[page.id].editor.hiddenColumns, columns => columns.includes('b'));
        await textEdit(ctx, page.id, 'grid-csv', 'a1,b1,c1,d1\na2,b2,c2,d2\n');
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['a', 'b', 'c', 'd']);
        ctx.expect(await ctx.app.pages[page.id].editor.hiddenColumns).toEqual(['b']);
        await editCell(ctx, cell(0, 'a'), 'z');
        ctx.expect(lines(await save(ctx, page))).toEqual(['z,b1,c1,d1', 'a2,b2,c2,d2']);
    }),
    scenario('Header CSV keeps a hidden column hidden and a column added in Text in its place', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/header/people.csv`, 'name,city\nAda,Kyiv\nBo,Lviv\n', 'grid-csv'));
        await headerOn(ctx, page.id);
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === 2);
        await hideColumn(ctx, 1);
        await ctx.waitFor(c => c.app.pages[page.id].editor.hiddenColumns, columns => columns.includes('city'));
        await textEdit(ctx, page.id, 'grid-csv', 'name,age,city\nAda,36,Kyiv\nBo,41,Lviv\n');
        ctx.expect(await columnKeys(ctx, page.id)).toEqual(['name', 'age', 'city']);
        ctx.expect(await ctx.app.pages[page.id].editor.hiddenColumns).toEqual(['city']);
        await editCell(ctx, cell(0, 'name'), 'z');
        ctx.expect(lines(await save(ctx, page))).toEqual(['name,age,city', 'z,36,Kyiv', 'Bo,41,Lviv']);
    }),
    scenario('Edit Columns swaps two keys without losing values', async (ctx, track) => {
        const page = track(await openDirect(ctx, 'swap/swap.grid.json', '[{"a":"1","b":"2","c":"3"}]\n', 'grid-json'));
        await ctx.app.window.screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(0, 'newKey'), 'b');
        await editCell(ctx, cell(1, 'newKey'), 'a');
        await applyColumns(ctx, 'grid-json');
        const saved = JSON.parse(await save(ctx, page));
        ctx.expect(JSON.stringify(saved)).toBe('[{"b":"1","a":"2","c":"3"}]');
    }),
    scenario('Edit Columns shifts a chain of keys without losing values', async (ctx, track) => {
        const page = track(await openDirect(ctx, 'shift/shift.grid.csv', 'a,b,c\n1,2,3\n4,5,6\n', 'grid-csv'));
        await headerOn(ctx, page.id);
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === 2);
        await ctx.app.window.screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(2, 'newKey'), 'd');
        await editCell(ctx, cell(1, 'newKey'), 'c');
        await editCell(ctx, cell(0, 'newKey'), 'b');
        await applyColumns(ctx, 'grid-csv');
        ctx.expect(lines(await save(ctx, page))).toEqual(['b,c,d', '1,2,3', '4,5,6']);
    }),
    scenario('Edit Columns renames and adds a column in one Apply', async (ctx, track) => {
        const page = track(await openDirect(ctx, 'add/add.grid.csv', 'a,b\n1,2\n3,4\n', 'grid-csv'));
        await headerOn(ctx, page.id);
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === 2);
        const screen = ctx.app.window.screen;
        await screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(0, 'newKey'), 'x');
        // Focus the second row (clicking the already focused first one would open its editor), then insert.
        await screen.click(cell(1, 'newKey'));
        await screen.pressKey('Control+Insert');
        await screen.waitFor({ selector: cell(2, 'newKey'), state: 'visible' });
        await editCell(ctx, cell(1, 'newKey'), 'n');
        await applyColumns(ctx, 'grid-csv');
        ctx.expect(lines(await save(ctx, page))).toEqual(['x,n,b', '1,,2', '3,,4']);
    }),
    scenario('A column resize is still there after a switch to Text and back', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/resize/resize.json`, '[{"a":"1","b":"2"}]\n', 'grid-json'));
        const screen = ctx.app.window.screen;
        const box = async () => JSON.parse(await screen.evaluate(`() => {
            const rect = document.querySelector('[data-page-id="${page.id}"] .avg-header-cell[data-column-key="a"]').getBoundingClientRect();
            return JSON.stringify({ width: rect.width, right: rect.right, y: rect.top + rect.height / 2 });
        }`));
        const before = await box();
        await screen.dragTo({ from: { x: before.right - 2, y: before.y }, to: { x: before.right + 78, y: before.y } });
        await ctx.waitFor(async () => (await box()).width, width => width > before.width + 40);
        const resized = (await box()).width;
        await switchTo(ctx, page.id, 'monaco');
        await switchTo(ctx, page.id, 'grid-json');
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count > 0);
        await screen.waitFor({ selector: header('a'), state: 'visible' });
        ctx.expect((await box()).width).toBe(resized);
    }),
];
