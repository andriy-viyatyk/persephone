import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from '../../../lib/context.mjs';
import { closePage } from '../helpers.mjs';

// The file is written and read with node: the bytes, a BOM included, are what is compared.
const ROOT = 'us-2572-csv-source-text';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
const header = key => `.avg-header-cell[data-column-key="${key}"]`;
const RADIO = '[data-name="csv-options-delimiter"] [data-type="radio"]';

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

/** Focus a cell without editing it. */
async function focusCell(ctx, selector) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    const editing = await screen.evaluate(`() => document.querySelector('.avg-cell-editor') ? 'open' : 'closed'`);
    if (editing === 'open') await screen.pressKey('Escape');
}

/** Save and compare the file on disk. */
async function saved(ctx, page, expected) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    ctx.expect(readFileSync(page.filePath, 'utf8')).toBe(expected);
}

const waitRows = (ctx, page, expected) => ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === expected);
const columnKeys = async (ctx, page) => (await ctx.app.pages[page.id].editor.columns).map(column => column.key).join();

async function switchTo(ctx, page, editorId) {
    await ctx.app.pages[page.id].editorSwitches.switchTo(editorId);
    await ctx.waitFor(c => c.app.pages[page.id].editor.id, value => value === editorId);
}

async function openCsvOptions(ctx) {
    await ctx.app.window.screen.click('[data-name="grid-csv-options"]');
    await ctx.app.window.screen.waitFor({ selector: '[data-name="csv-options"]', state: 'visible' });
}

async function closeCsvOptions(ctx) {
    await ctx.app.window.screen.pressKey('Escape');
    await ctx.app.window.screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
}

async function headerOn(ctx, page) {
    await openCsvOptions(ctx);
    await ctx.app.window.screen.click('[data-name="csv-options-header"]');
    await ctx.waitFor(c => c.app.pages[page.id].editor.csvWithColumns, value => value === true);
    await closeCsvOptions(ctx);
}

const delimiterButton = ctx => ctx.app.window.screen.evaluate(
    `() => document.querySelector('[data-name="grid-csv-options"]')?.textContent ?? ''`);

/** One test body; `openCsv` writes the bytes of a file and opens it in the CSV Grid. */
function scenario(number, name, body, options) {
    return test(`CSV source text: ${name}`, async ctx => {
        const pages = [];
        const openCsv = async (file, content) => {
            const filePath = ctx.fixture(`${ROOT}/${number}/${file}`);
            mkdirSync(path.dirname(filePath), { recursive: true });
            writeFileSync(filePath, content, 'utf8');
            const { id } = await ctx.app.pages.openFile(filePath);
            pages.push(id);
            const page = { id, filePath };
            await switchTo(ctx, page, 'grid-csv');
            await ctx.waitFor(c => c.app.pages[id].editor.rowCount, count => count > 0);
            return page;
        };
        try {
            await body(ctx, openCsv);
        } finally {
            const screen = ctx.app.window.screen;
            const popover = await screen.evaluate(`() => document.querySelector('[data-name="csv-options"]') ? 'open' : 'closed'`);
            if (popover === 'open') await screen.pressKey('Escape');
            for (const id of pages) await closePage(ctx, id);
        }
    }, options);
}

export default [
    scenario(1, 'one cell edit changes one field', async (ctx, openCsv) => {
        const file = '\uFEFFname,code,note\r\n"007","",5" pipe\r\n\r\nbo,x\n"line\r\ntwo",7,z\r\ncy,9,"q"\r\n';
        const page = await openCsv('cells.csv', file);
        await headerOn(ctx, page);
        await waitRows(ctx, page, 4);
        await editCell(ctx, cell(1, 'name'), 'zed');
        const first = file.replace('bo,x', 'zed,x');
        await saved(ctx, page, first);
        await editCell(ctx, cell(0, 'name'), '8');
        const second = first.replace('"007"', '"8"');
        await saved(ctx, page, second);
        await focusCell(ctx, cell(3, 'note'));
        await ctx.app.window.screen.pressKey('Delete');
        await saved(ctx, page, second.replace('cy,9,"q"', 'cy,9,""'));
    }),

    scenario(2, 'added and deleted rows move no other line', async (ctx, openCsv) => {
        const page = await openCsv('rows.csv', 'name,code\n"007",1\n\nbo,2\ncy,3');
        await headerOn(ctx, page);
        await waitRows(ctx, page, 3);
        const screen = ctx.app.window.screen;
        await screen.click('[data-name="grid-editor-grid-csv"] .avg-add-row');
        await waitRows(ctx, page, 4);
        await editCell(ctx, cell(3, 'name'), 'new');
        await saved(ctx, page, 'name,code\n"007",1\n\nbo,2\ncy,3\nnew,');
        await focusCell(ctx, cell(1, 'name'));
        await screen.pressKey('Control+Delete');
        await waitRows(ctx, page, 3);
        await saved(ctx, page, 'name,code\n"007",1\ncy,3\nnew,');
        await focusCell(ctx, cell(0, 'name'));
        await screen.pressKey('Control+Insert');
        await waitRows(ctx, page, 4);
        await editCell(ctx, cell(0, 'name'), 'top');
        await saved(ctx, page, 'name,code\ntop,\n"007",1\ncy,3\nnew,');
    }),

    scenario(3, 'a moved column keeps the text of its fields', async (ctx, openCsv) => {
        const page = await openCsv('move.csv', 'a,b,c\n"1",2,"x, y"\n4\n\n7,8,9\n');
        await headerOn(ctx, page);
        await waitRows(ctx, page, 3);
        const screen = ctx.app.window.screen;
        await screen.waitFor({ selector: header('c'), state: 'visible' });
        // Real mouse input cannot finish a native drag in the app window: the drag is sent as events.
        await screen.evaluate(`(() => {
            const dataTransfer = new DataTransfer();
            const send = (type, key) => document.querySelector('[data-page-id="${page.id}"] .avg-header-cell[data-column-key="' + key + '"]')
                .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
            send('dragstart', 'c');
            send('dragover', 'a');
            send('drop', 'a');
            send('dragend', 'a');
        })()`);
        await ctx.waitFor(() => columnKeys(ctx, page), keys => keys === 'c,a,b');
        await editCell(ctx, cell(2, 'a'), '70');
        await saved(ctx, page, 'c,a,b\n"x, y","1",2\n,4\n\n9,70,8\n');
    }),

    scenario(4, 'a chosen delimiter stays', async (ctx, openCsv) => {
        const page = await openCsv('choice.csv', 'k;v\nx;"a, b"\ny;c,d\n');
        const delimiterIs = value => ctx.waitFor(c => c.app.pages[page.id].editor.csvDelimiter, delimiter => delimiter === value);
        await delimiterIs(';');
        ctx.expect(await delimiterButton(ctx)).toContain(';-csv');
        await headerOn(ctx, page);
        await openCsvOptions(ctx);
        await ctx.app.window.screen.click(RADIO, { nth: 0 });
        await closeCsvOptions(ctx);
        await delimiterIs(',');
        ctx.expect(await delimiterButton(ctx)).toContain(',-csv');
        await switchTo(ctx, page, 'monaco');
        await switchTo(ctx, page, 'grid-csv');
        await delimiterIs(',');

        const session = await ctx.app.fs.resolveDataPath('openFiles0.json');
        await ctx.waitFor(c => c.app.fs.exists(session), Boolean);
        await ctx.waitFor(c => c.callText('fs.read', [session], { maxLength: 50000 }), text => {
            try {
                return JSON.stringify(JSON.parse(text)).includes('"csvDelimiterChosen":true');
            } catch {
                return false;
            }
        });
        await ctx.restartApp();
        await ctx.waitFor(c => c.app.pages.all, pages => pages.some(entry => entry.id === page.id));
        await ctx.waitFor(c => c.app.pages[page.id].editor.id, value => value === 'grid-csv');
        await delimiterIs(',');
        // The start of the app moves the focus until the restored page is shown: a key pressed earlier is lost.
        await ctx.app.pages.showPage(page.id);
        await ctx.waitFor(c => c.app.window.screen.evaluate(`() => document.hasFocus()
            && !!document.activeElement?.closest('[data-name="grid-editor-grid-csv"]')`), Boolean);
        await editCell(ctx, cell(1, 'k;v'), 'z');
        await saved(ctx, page, 'k;v\nx;"a, b"\nz,d\n');
    }, { requires: ['launch'] }),

    scenario(5, 'the delimiter is detected outside quotes', async (ctx, openCsv) => {
        const page = await openCsv('detect.csv', 'name;note\nAda;"a, b, c, d"\nBo;e\n');
        ctx.expect(await ctx.app.pages[page.id].editor.csvDelimiter).toBe(';');
        await headerOn(ctx, page);
        await waitRows(ctx, page, 2);
        ctx.expect((await ctx.app.pages[page.id].editor.rows).map(row => `${row.name}|${row.note}`).join(' / '))
            .toBe('Ada|a, b, c, d / Bo|e');
        await editCell(ctx, cell(1, 'note'), 'z');
        await saved(ctx, page, 'name;note\nAda;"a, b, c, d"\nBo;z\n');
    }),

    scenario(6, 'the default delimiter of an empty page is no decision', async (ctx, openCsv) => {
        const page = await openCsv('empty.csv', '');
        ctx.expect(await ctx.app.pages[page.id].editor.csvDelimiter).toBe(',');
        await switchTo(ctx, page, 'monaco');
        await ctx.script(`app.pages.findPage(${JSON.stringify(page.id)}).content = 'name;price\\nx;1,5\\n'; return true;`);
        await switchTo(ctx, page, 'grid-csv');
        ctx.expect(await ctx.app.pages[page.id].editor.csvDelimiter).toBe(';');
    }),
];
