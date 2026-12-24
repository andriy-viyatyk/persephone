import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';

// The file is compared byte for byte, so it is read with node, which keeps a BOM.
const ROOT = 'us-2571-source-text';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;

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

const cellEditorOpen = async ctx => await ctx.app.window.screen.evaluate(
    `() => document.querySelector('.avg-cell-editor') ? 'open' : 'closed'`) === 'open';

/** Focus a cell without editing it. */
async function focusCell(ctx, selector) {
    await ctx.app.window.screen.click(selector);
    if (await cellEditorOpen(ctx)) await ctx.app.window.screen.pressKey('Escape');
}

/** Save and compare the file on disk. */
async function saved(ctx, page, expected) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    ctx.expect(readFileSync(page.filePath, 'utf8')).toBe(expected);
}

const waitRows = (ctx, page, expected) => ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === expected);

/** Add one row through the editor and put the keyboard into the Grid for Ctrl+S. */
async function addRow(ctx, page, count, key) {
    await ctx.app.pages[page.id].editor.addRows(1);
    await waitRows(ctx, page, count);
    await focusCell(ctx, cell(0, key));
}

async function applyColumns(ctx, page) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await screen.click(`[data-name="grid-editor-grid-json"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
}

/** One test body; `openText` opens a file of this test, and every page is closed afterwards. */
function scenario(number, name, body) {
    return test(`Source text: ${name}`, async ctx => {
        const pages = [];
        const openText = async (file, content, editor) => {
            const page = await open(ctx, `${ROOT}/${number}/${file}`, content, editor);
            pages.push(page.id);
            return page;
        };
        try {
            await body(ctx, openText, pages);
        } finally {
            const screen = ctx.app.window.screen;
            const popover = await screen.evaluate(`() => document.querySelector('[data-name="columns-options"]') ? 'open' : 'closed'`);
            if (popover === 'open') await screen.click('[data-name="columns-options-cancel"]');
            for (const id of pages) await closePage(ctx, id);
        }
    });
}

export default [
    scenario(1, 'a one-cell edit changes only that cell in a 2-space file', async (ctx, openText) => {
        const TWO = '[\n  {\n    "name": "Ada",\n    "price": 1.0,\n    "10": "ten",\n    "note": "caf\\u00e9",\n    "dup": 1,\n    "dup": 2\n  },\n  {\n    "name": "Bo",\n    "price": 1e5,\n    "10": "x",\n    "note": "a\\/b",\n    "dup": 3\n  }\n]\n';
        const page = await openText('data.json', TWO, 'grid-json');
        await editCell(ctx, cell(1, 'name'), 'Cy');
        const expected = TWO.replace('"Bo"', '"Cy"');
        await saved(ctx, page, expected);
        await editCell(ctx, cell(0, 'dup'), '9');
        await saved(ctx, page, expected.replace('"dup": 2', '"dup": 9'));
    }),

    scenario(2, 'Python-style and compact JSON keep their spacing', async (ctx, openText) => {
        const PY = '[{"name": "caf\\u00e9", "n": 1.0},\n {"name": "Bo", "n": 1e5}]';
        const page = await openText('python.json', PY, 'grid-json');
        await editCell(ctx, cell(1, 'name'), 'Cy');
        const expected = PY.replace('"Bo"', '"Cy"');
        await saved(ctx, page, expected);
        await addRow(ctx, page, 3, 'name');
        await editCell(ctx, cell(2, 'name'), 'Di');
        await saved(ctx, page, expected.replace('1e5}]', '1e5},\n {"name": "Di"}]'));

        const MIN = '[{"name":"Ada","n":1.50},{"name":"Bo","n":2}]\n';
        const compact = await openText('compact.json', MIN, 'grid-json');
        await focusCell(ctx, `[data-page-id="${compact.id}"] ${cell(1, 'name')}`);
        await ctx.app.window.screen.pressKey('Control+Insert');
        await waitRows(ctx, compact, 3);
        await editCell(ctx, `[data-page-id="${compact.id}"] ${cell(1, 'name')}`, 'Di');
        await saved(ctx, compact, '[{"name":"Ada","n":1.50},{"name":"Di"},{"name":"Bo","n":2}]\n');
    }),

    scenario(3, 'a JSONL file keeps blank lines, spaces and the missing final break', async (ctx, openText) => {
        const LINES = '\r\n{"n": 1.0, "name": "Ada"}\r\n\r\n  {"n": 2.50, "name": "Bo"}  \r\n{"n":3,"name":"caf\\u00e9"}';
        const page = await openText('data.jsonl', LINES, 'grid-jsonl');
        await editCell(ctx, cell(1, 'name'), 'Cy');
        const edited = LINES.replace('"Bo"', '"Cy"');
        await saved(ctx, page, edited);
        await addRow(ctx, page, 4, 'name');
        await editCell(ctx, cell(3, 'name'), 'Di');
        const added = `${edited}\r\n{"name": "Di"}`;
        await saved(ctx, page, added);
        await focusCell(ctx, cell(0, 'n'));
        await ctx.app.window.screen.pressKey('Control+Delete');
        await waitRows(ctx, page, 3);
        await saved(ctx, page, added.replace('{"n": 1.0, "name": "Ada"}\r\n\r\n  ', ''));
    }),

    scenario(4, 'a file with a BOM keeps it', async (ctx, openText, pages) => {
        const BOM = '\uFEFF[\r\n  {"name": "Ada", "n": 1.0}\r\n]\r\n';
        const filePath = ctx.fixture(`${ROOT}/4/bom.json`);
        mkdirSync(path.dirname(filePath), { recursive: true });
        writeFileSync(filePath, BOM, 'utf8');
        const { id } = await ctx.app.pages.openFile(filePath);
        pages.push(id);
        await ctx.app.pages[id].editorSwitches.switchTo('grid-json');
        await ctx.waitFor(c => c.app.pages[id].editor.id, value => value === 'grid-json');
        const page = { id, filePath };
        await waitRows(ctx, page, 1);
        await editCell(ctx, cell(0, 'name'), 'Bo');
        await saved(ctx, page, BOM.replace('Ada', 'Bo'));
    }),

    scenario(5, 'rows added and deleted move no other byte', async (ctx, openText) => {
        const THREE = '[\n  {\n    "n": 1.0\n  },\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  }\n]\n';
        const TWO = '[\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  }\n]\n';
        const screen = ctx.app.window.screen;
        const page = await openText('rows.json', THREE, 'grid-json');
        const editor = ctx.app.pages[page.id].editor;
        await focusCell(ctx, cell(1, 'n'));
        await screen.pressKey('Control+Insert');
        await waitRows(ctx, page, 4);
        await editCell(ctx, cell(1, 'n'), '5');
        await saved(ctx, page, THREE.replace('1.0\n  },', '1.0\n  },\n  {\n    "n": 5\n  },'));
        await focusCell(ctx, cell(1, 'n'));
        await screen.pressKey('Control+Delete');
        await waitRows(ctx, page, 3);
        await saved(ctx, page, THREE);
        await focusCell(ctx, cell(0, 'n'));
        await screen.pressKey('Control+Delete');
        await waitRows(ctx, page, 2);
        await saved(ctx, page, TWO);
        await addRow(ctx, page, 3, 'n');
        await saved(ctx, page, '[\n  {\n    "n": 2.0\n  },\n  {\n    "n": 3.0\n  },\n  {}\n]\n');
        let rowKeys = await editor.rowKeys;
        await editor.deleteRows([rowKeys[2]]);
        await waitRows(ctx, page, 2);
        await editor.deleteRows([rowKeys[1]]);
        await waitRows(ctx, page, 1);
        await focusCell(ctx, cell(0, 'n'));
        await saved(ctx, page, '[\n  {\n    "n": 2.0\n  }\n]\n');
        rowKeys = await editor.rowKeys;
        await editor.deleteRows([rowKeys[0]]);
        await waitRows(ctx, page, 0);
        await screen.click('.avg-header-cell[data-column-key="n"]');
        await saved(ctx, page, '[]\n');
        await addRow(ctx, page, 1, 'n');
        await saved(ctx, page, '[\n    {}\n]\n');
    }),

    scenario(6, 'Edit Columns renames and deletes keys in place', async (ctx, openText) => {
        const COLS = '[\n  {"id": 1.0, "name": "Ada", "x": 1},\n  {"id": 2.0, "name": "Bo", "x": 2}\n]\n';
        const screen = ctx.app.window.screen;
        const page = await openText('columns.json', COLS, 'grid-json');
        await screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(1, 'newKey'), 'who');
        await applyColumns(ctx, page);
        const renamed = COLS.replaceAll('"name"', '"who"');
        await saved(ctx, page, renamed);
        await screen.click('[data-name="grid-columns"]');
        await focusCell(ctx, cell(2, 'newKey'));
        await screen.pressKey('Control+Delete');
        await applyColumns(ctx, page);
        await saved(ctx, page, renamed.replace(', "x": 1', '').replace(', "x": 2', ''));
        await screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(0, 'newKey'), 'who');
        await editCell(ctx, cell(1, 'newKey'), 'id');
        await applyColumns(ctx, page);
        await saved(ctx, page, '[\n  {"who": 1.0, "id": "Ada"},\n  {"who": 2.0, "id": "Bo"}\n]\n');
    }),

    scenario(7, 'a new row in a list of values or arrays is a value or an array', async (ctx, openText) => {
        const strings = await openText('strings.json', '["a", "b"]\n', 'grid-json');
        await addRow(ctx, strings, 3, 'value');
        await editCell(ctx, cell(2, 'value'), 'new');
        await saved(ctx, strings, '["a", "b", "new"]\n');

        const lines = await openText('strings.jsonl', '"a"\n"b"\n', 'grid-jsonl');
        await ctx.app.pages[lines.id].editor.addRows(1);
        await waitRows(ctx, lines, 3);
        await editCell(ctx, `[data-page-id="${lines.id}"] ${cell(2, 'value')}`, 'new');
        await saved(ctx, lines, '"a"\n"b"\n"new"\n');

        const MATRIX = '[\n  [1.0, 2],\n  [3, 4.50]\n]\n';
        const matrix = await openText('matrix.json', MATRIX, 'grid-json');
        const inMatrix = (row, key) => `[data-page-id="${matrix.id}"] ${cell(row, key)}`;
        await ctx.app.pages[matrix.id].editor.addRows(1);
        await waitRows(ctx, matrix, 3);
        await editCell(ctx, inMatrix(2, '0'), '9');
        await editCell(ctx, inMatrix(2, '1'), '8');
        const added = MATRIX.replace('4.50]', '4.50],\n  [9, 8]');
        await saved(ctx, matrix, added);
        await editCell(ctx, inMatrix(0, '1'), '7');
        await saved(ctx, matrix, added.replace('[1.0, 2]', '[1.0, 7]'));
    }),

    scenario(8, 'a row changed by a script in place is written', async (ctx, openText) => {
        const SCRIPT = '[\n  {"s": "a", "meta": {"k": 1.0, "l": 2.0}},\n  {"s": "b", "meta": {"k": 3.0}}\n]\n';
        const page = await openText('script.json', SCRIPT, 'grid-json');
        await ctx.script(`app.pages.findPage(${JSON.stringify(page.id)}).editor.rows[0].meta.k = 5;\ntrue;`);
        await editCell(ctx, cell(1, 's'), 'z');
        await saved(ctx, page, SCRIPT.replace('"k": 1.0', '"k": 5').replace('"b"', '"z"'));
    }),

    scenario(9, 'a single object becomes an array and comes back', async (ctx, openText) => {
        const OBJ = '{\r\n  "name": "Ada",\r\n  "n": 36.0\r\n}\r\n';
        const page = await openText('object.json', OBJ, 'grid-json');
        await addRow(ctx, page, 2, 'name');
        await saved(ctx, page, '[\r\n  {\r\n    "name": "Ada",\r\n    "n": 36.0\r\n  },\r\n  {}\r\n]\r\n');
        const rowKeys = await ctx.app.pages[page.id].editor.rowKeys;
        await ctx.app.pages[page.id].editor.deleteRows([rowKeys[1]]);
        await waitRows(ctx, page, 1);
        await focusCell(ctx, cell(0, 'name'));
        await saved(ctx, page, OBJ);
    }),
];
