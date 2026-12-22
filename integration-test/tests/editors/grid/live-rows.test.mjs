import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';

const ROOT = 'us-2464-live-rows';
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

async function save(ctx, page) {
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
}

const lines = text => text.split(/\r?\n/).filter(Boolean);
const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);
const rows = (ctx, id) => ctx.app.pages[id].editor.rows;
const waitForRowCount = (ctx, id, expected) => ctx.waitFor(c => c.app.pages[id].editor.rowCount, count => count === expected);

/** Run statements in one tick against the page, then let any late Grid write land before asserting. */
async function sameTick(ctx, id, statements) {
    await ctx.script(`const p = app.pages.findPage(${JSON.stringify(id)});\n${statements}\ntrue;`);
    await ctx.script('await new Promise(resolve => setTimeout(resolve, 500));\ntrue;');
}

/** One test body; every page it tracks is closed afterwards. */
function scenario(name, body) {
    return test(`Live rows: ${name}`, async ctx => {
        const pages = [];
        try {
            await body(ctx, page => { pages.push(page.id); return page; });
        } finally {
            for (const id of pages.reverse()) await closePage(ctx, id);
        }
    });
}

const NAMES = '[{"name":"Ada"},{"name":"Bo"}]\n';

export default [
    scenario('rows added and deleted in the Grid survive Compare mode', async (ctx, track) => {
        const left = track(await open(ctx, `${ROOT}/compare/people.csv`, 'name,city\nAda,Kyiv\nBo,Lviv\nCy,Riga\n', 'grid-csv'));
        await ctx.app.pages[left.id].editor.setCsvWithColumns(true);
        await waitForRowCount(ctx, left.id, 3);
        const other = ctx.fixture(`${ROOT}/compare/other.txt`);
        await ctx.app.fs.write(other, 'other\n');
        const right = track(await ctx.app.pages.openFile(other));
        await ctx.app.pages.group(left.id, right.id);
        const screen = ctx.app.window.screen;
        await screen.click(cell(0, 'name'));
        await screen.pressKey('Control+Insert');
        await waitForRowCount(ctx, left.id, 4);
        await editCell(ctx, cell(0, 'name'), 'di');
        await editCell(ctx, cell(0, 'city'), 'oslo');
        await screen.click(cell(2, 'name'));
        await screen.pressKey('Control+Delete');
        await waitForRowCount(ctx, left.id, 3);
        await ctx.app.pages.compare.enter(left.id);
        await screen.waitFor({ selector: '[data-name="compare-exit"]', state: 'visible' });
        await screen.click('[data-name="compare-exit"]');
        await ctx.waitFor(c => c.app.pages.compare.pairs, pairs => pairs.length === 0);
        await screen.waitFor({ selector: cell(0, 'name'), state: 'visible' });
        ctx.expect((await rows(ctx, left.id)).map(row => row.name)).toEqual(['di', 'Ada', 'Cy']);
        await editCell(ctx, cell(2, 'city'), 'bern');
        ctx.expect(lines(await save(ctx, left))).toEqual(['name,city', 'di,oslo', 'Ada,Kyiv', 'Cy,bern']);
    }),

    scenario('a content write in the same tick is not rewritten by the Grid', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/script/data.json`, NAMES, 'grid-json'));
        await sameTick(ctx, page.id, `p.editor.addRows(1); p.content = '[{"name":"script"}]';`);
        ctx.expect(await content(ctx, page.id)).toBe('[{"name":"script"}]');
        ctx.expect(await rows(ctx, page.id)).toEqual([{ name: 'script' }]);
        ctx.expect(await ctx.app.pages[page.id].editor.rowCount).toBe(1);
    }),

    scenario('a Grid edit after a content write in the same tick is still written', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/script-guard/data.json`, NAMES, 'grid-json'));
        await sameTick(ctx, page.id, `p.content = '[{"name":"first"}]'; p.editor.addRows(1);`);
        ctx.expect(JSON.parse(await content(ctx, page.id))).toEqual([{ name: 'first' }, {}]);
        ctx.expect((await rows(ctx, page.id)).length).toBe(2);
        await sameTick(ctx, page.id, `p.editor.addRows(1); p.content = '[{"name":"second"}]'; p.editor.editCell('name', p.editor.rowKeys[0], 'changed');`);
        ctx.expect(JSON.parse(await content(ctx, page.id))).toEqual([{ name: 'changed' }]);
    }),

    scenario('invalid content written in the same tick as a Grid change stays', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/invalid/data.json`, NAMES, 'grid-json'));
        await sameTick(ctx, page.id, `p.editor.addRows(1); p.content = 'not json';`);
        ctx.expect(await content(ctx, page.id)).toBe('not json');
    }),

    scenario('changing the CSV delimiter keeps an edit made in the same tick', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/delimiter/data.csv`, 'a1,b1\na2,b2\n', 'grid-csv'));
        await sameTick(ctx, page.id, `p.editor.editCell('a', p.editor.rowKeys[0], 'z'); p.editor.setCsvDelimiter(';');`);
        ctx.expect(lines(await content(ctx, page.id))).toEqual(['z,b1', 'a2,b2']);
        ctx.expect(await rows(ctx, page.id)).toEqual([{ a: 'z,b1' }, { a: 'a2,b2' }]);
    }),

    scenario('turning the CSV header on keeps an edit made in the same tick', async (ctx, track) => {
        const page = track(await open(ctx, `${ROOT}/header/data.csv`, 'name,city\nAda,Kyiv\nBo,Lviv\n', 'grid-csv'));
        await sameTick(ctx, page.id, `p.editor.editCell('b', p.editor.rowKeys[2], 'z'); p.editor.setCsvWithColumns(true);`);
        ctx.expect(lines(await content(ctx, page.id))).toEqual(['name,city', 'Ada,Kyiv', 'Bo,z']);
        ctx.expect(await rows(ctx, page.id)).toEqual([{ name: 'Ada', city: 'Kyiv' }, { name: 'Bo', city: 'z' }]);
    }),
];
