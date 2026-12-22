import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';
import { encryptText } from '../../core/documents/helpers.mjs';

const ROOT = 'us-2463-write-back';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;

/** For pages that show no rows: `open` of pilot-helpers waits for rows. */
async function openByName(ctx, file, content, editorId) {
    const filePath = ctx.fixture(`${ROOT}/${file}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.openFile(filePath);
    await ctx.waitFor(c => c.app.pages[page.id].editor.id, value => value === editorId);
    return { id: page.id, filePath };
}

async function refusal(action) {
    try { await action(); } catch (error) { return String(error.message); }
    return 'not refused';
}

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

/** Apply Edit Columns and put the keyboard back into the Grid, as a user does before Ctrl+S. */
async function applyColumns(ctx, gridId) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="columns-options-apply"]');
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await screen.click(`[data-name="grid-editor-${gridId}"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
}

const columns = (ctx, id) => ctx.app.pages[id].editor.columns;
const waitRows = (ctx, id, expected) => ctx.waitFor(c => c.app.pages[id].editor.rowCount, count => count === expected);
const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);

/** One test body; every page it tracks is closed afterwards. */
function scenario(name, body) {
    return test(`Write-back: ${name}`, async ctx => {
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

const pretty = value => `${JSON.stringify(value, null, 4)}\n`;

const IDS = `[
    {
        "id": 12345678901234567890,
        "id_str": "12345678901234567890",
        "meta": {
            "ref": 9223372036854775807,
            "rate": 0.1000000000000000000001
        },
        "name": "alpha"
    },
    {
        "id": 5,
        "id_str": "5",
        "meta": {
            "ref": 1e400,
            "rate": 1
        },
        "name": "beta"
    }
]
`;

export default [
    scenario('A header CSV keeps duplicate and empty headers, extra fields and its line breaks', async (ctx, track) => {
        const body = 'red,blue,1,2,"line one\r\nline two",x1\r\nsea,sky,3,4,';
        const page = track(await open(ctx, `${ROOT}/dup/sheet.csv`, `tag,tag,,,note\r\n${body}plain\r\n`, 'grid-csv'));
        await headerOn(ctx, page.id);
        await waitRows(ctx, page.id, 2);
        ctx.expect((await columns(ctx, page.id)).map(column => column.key)).toEqual(['tag', 'tag (2)', 'c', 'd', 'note', 'f']);
        ctx.expect((await columns(ctx, page.id)).map(column => column.name)).toEqual(['tag', 'tag', '', '', 'note', '']);
        await ctx.app.window.screen.click('[data-name="grid-columns"]');
        await ctx.app.window.screen.click(cell(2, 'visible'));
        await applyColumns(ctx, 'grid-csv');
        await editCell(ctx, cell(1, 'note'), 'z');
        const saved = await save(ctx, page);
        ctx.expect(saved).toBe(`tag,tag,,,note\r\n${body}z\r\n`);
        await switchTo(ctx, page.id, 'monaco');
        const renamed = saved.replace('tag,tag,,,note', 'tag,tag,c,,note');
        await ctx.script(`app.pages.findPage(${JSON.stringify(page.id)}).content = ${JSON.stringify(renamed)};\ntrue;`);
        await switchTo(ctx, page.id, 'grid-csv');
        await waitRows(ctx, page.id, 2);
        ctx.expect((await columns(ctx, page.id)).map(column => column.name)).toEqual(['tag', 'tag', 'c', '', 'note', '']);
        await editCell(ctx, cell(1, 'note'), 'y');
        ctx.expect(await save(ctx, page)).toBe(`tag,tag,c,,note\r\n${body}y\r\n`);
    }),

    scenario('A renamed-back key is written', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/caption/people.csv`, 'name;city\nAda;Kyiv', 'grid-csv'));
        await headerOn(ctx, page.id);
        await waitRows(ctx, page.id, 1);
        await ctx.app.window.screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(0, 'newKey'), 'x');
        await editCell(ctx, cell(0, 'newKey'), 'name');
        await applyColumns(ctx, 'grid-csv');
        // The grid header shows x.
        ctx.expect(await save(ctx, page)).toBe('x;city\nAda;Kyiv');
    }),

    scenario('Rows shorter than the header show', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/caption/short.csv`, 'a,b,c\n1,2\n', 'grid-csv'));
        await headerOn(ctx, page.id);
        await waitRows(ctx, page.id, 1);
        ctx.expect((await columns(ctx, page.id)).map(column => column.key)).toEqual(['a', 'b', 'c']);
        await editCell(ctx, cell(0, 'a'), '9');
        ctx.expect(await save(ctx, page)).toBe('a,b,c\n9,2,\n');
    }),

    scenario('An empty field of a one-column CSV keeps its row', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/caption/single.csv`, 'name\nAda\n""\nCy\n', 'grid-csv'));
        await headerOn(ctx, page.id);
        await waitRows(ctx, page.id, 3);
        await editCell(ctx, cell(0, 'name'), 'z');
        ctx.expect(await save(ctx, page)).toBe('name\nz\n""\nCy\n');
        await ctx.app.window.screen.click(cell(2, 'name'));
        await ctx.app.window.screen.pressKey('Escape'); // the click may open the cell editor
        await ctx.app.window.screen.pressKey('Delete');
        ctx.expect(await save(ctx, page)).toBe('name\nz\n""\n""\n');
    }),

    scenario('A single JSON object stays an object with its line breaks', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/object/one.json`, '{\r\n    "name": "Ada",\r\n    "age": 36\r\n}\r\n', 'grid-json'));
        await editCell(ctx, cell(0, 'name'), 'Bo');
        ctx.expect(await save(ctx, page)).toBe('{\r\n    "name": "Bo",\r\n    "age": 36\r\n}\r\n');
        await ctx.app.pages[page.id].editor.addRows(1);
        await waitRows(ctx, page.id, 2);
        await ctx.app.window.screen.click('.avg-header-cell[data-column-key="name"]');
        ctx.expect(await save(ctx, page)).toBe('[\r\n    {\r\n        "name": "Bo",\r\n        "age": 36\r\n    },\r\n    {}\r\n]\r\n');
    }),

    scenario('Large numbers survive edits and a column rename', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/ids/ids.json`, IDS, 'grid-json'));
        const screen = ctx.app.window.screen;
        let expected = IDS;
        const change = (from, to) => { expected = expected.replace(from, to); return expected; };
        await editCell(ctx, cell(0, 'name'), 'z');
        ctx.expect(await save(ctx, page)).toBe(change('"alpha"', '"z"'));
        await editCell(ctx, cell(1, 'id'), '98765432109876543210');
        ctx.expect(await save(ctx, page)).toBe(change('"id": 5,', '"id": 98765432109876543210,'));
        await screen.click('[data-name="grid-columns"]');
        await editCell(ctx, cell(0, 'newKey'), 'key');
        await applyColumns(ctx, 'grid-json');
        ctx.expect(await save(ctx, page)).toBe(change('"id": 12345', '"key": 12345') && change('"id": 98765', '"key": 98765'));
        await editCell(ctx, cell(0, 'key'), '7');
        ctx.expect(await save(ctx, page)).toBe(change('"key": 12345678901234567890', '"key": 7'));
        await editCell(ctx, cell(0, 'key'), 'abc');
        ctx.expect(await save(ctx, page)).toBe(change('"key": 7', '"key": 0'));
        await screen.click(cell(1, 'key'));
        await screen.pressKey('Escape');
        await screen.pressKey('Delete');
        ctx.expect(await save(ctx, page)).toBe(change('"key": 98765432109876543210', '"key": null'));
    }),

    scenario('Plain JSONL lines stay plain', async (ctx, track) => {
        const rest = '"five"\r\nnull\r\n12345678901234567890\r\n{"value":1,"tag":"a"}\r\ntrue\r\n';
        const page = track(await open(ctx, `${ROOT}/plain/values.jsonl`, `5\r\n${rest}`, 'grid-jsonl'));
        await editCell(ctx, cell(0, 'value'), '6');
        ctx.expect(await save(ctx, page)).toBe(`6\r\n${rest}`);
        await editCell(ctx, cell(0, 'tag'), 'x');
        ctx.expect(await save(ctx, page)).toBe(`{"value":6,"tag":"x"}\r\n${rest}`);
    }),

    scenario('A null item is written as it was', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/plain/mixed.json`, '[\n    {\n        "a": 1\n    },\n    null\n]\n', 'grid-json'));
        await editCell(ctx, cell(0, 'a'), '2');
        ctx.expect(await save(ctx, page)).toBe('[\n    {\n        "a": 2\n    },\n    null\n]\n');
        await editCell(ctx, cell(1, 'value'), 'x');
        ctx.expect(await save(ctx, page)).toBe('[\n    {\n        "a": 2\n    },\n    "x"\n]\n');
    }),

    scenario('Arrays of arrays are written as they were', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/plain/matrix.json`, pretty([[1, 2], [3, 4]]), 'grid-json'));
        await editCell(ctx, cell(0, '1'), '9');
        ctx.expect(await save(ctx, page)).toBe(pretty([[1, 9], [3, 4]]));
    }),

    scenario('A grid that could not read its text refuses every change', async (ctx, track) => {
        const cipher = await encryptText(ctx, '[{"a":"x"}]', 'US-2463 made-up password');
        const problems = [];
        for (const [file, text] of [['broken.grid.json', '{ broken\n'], ['secret.grid.json', cipher]]) {
            const page = track(await openByName(ctx, `refused/${file}`, text, 'grid-json'));
            const editor = ctx.app.pages[page.id].editor;
            const actions = {
                addRows: () => editor.addRows(1),
                addColumns: () => editor.addColumns(1),
                editCell: () => editor.editCell('a', '0', 'y'),
                deleteRows: () => editor.deleteRows(['0']),
                deleteColumns: () => editor.deleteColumns(['a']),
            };
            for (const [name, action] of Object.entries(actions)) {
                const message = await refusal(action);
                if (!message.includes('The grid is read-only')) problems.push(`${file} ${name}: ${message.slice(0, 120)}`);
            }
            const after = await content(ctx, page.id);
            if (after !== text) problems.push(`${file} content: ${JSON.stringify(after.slice(0, 60))}`);
            if (await ctx.app.pages[page.id].modified !== false) problems.push(`${file}: modified`);
        }
        ctx.expect(problems.join('; ')).toBe('');
    }),

    scenario('A plain JSON value is not an empty table', async (ctx, track) => {
        const page = track(await openByName(ctx, 'value/number.grid.json', '5\n', 'grid-json'));
        ctx.expect(await ctx.app.pages[page.id].editor.rowCount).toBe(0);
        await ctx.waitFor(c => c.app.window.screen.evaluate(`() => document.querySelector('[data-page-id="${page.id}"] [data-name="grid-editor-root"]')?.innerText ?? ''`),
            text => text.includes('This JSON is a single value'));
        ctx.expect(await refusal(() => ctx.app.pages[page.id].editor.addRows(1)) === 'not refused').toBe(false);
        ctx.expect(await content(ctx, page.id)).toBe('5\n');
        ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);
    }),
];
