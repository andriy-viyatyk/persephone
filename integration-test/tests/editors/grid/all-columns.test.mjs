import { test } from '../../../lib/context.mjs';
import { closePage } from '../helpers.mjs';

const ROOT = 'us-2573-all-columns';
const ROWS = 3000;
// Column detection samples rows < 200, the last 200 and every 4th row; the others it used to skip.
const unsampled = i => i >= 200 && i < ROWS - 200 && i % 4 !== 0;
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
const lines = text => text.split(/\r?\n/).filter(Boolean);
const jsonl = row => Array.from({ length: ROWS }, (_, i) => JSON.stringify(row(i))).join('\n') + '\n';

/** Opens the file straight in the Grid (the file name picks it), with no editor switch. */
async function openDirect(ctx, file, content, editorId) {
    const filePath = ctx.fixture(`${ROOT}/${file}`);
    await ctx.app.fs.write(filePath, content);
    const page = await ctx.app.pages.openFile(filePath);
    await ctx.waitFor(c => c.app.pages[page.id].editor.id, value => value === editorId);
    await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count > 0);
    return { id: page.id, filePath };
}

async function save(ctx, page, focus) {
    // Ctrl+S needs focus in the page; a facade edit does not give it.
    if (focus) await ctx.app.window.screen.click(focus);
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await ctx.app.window.screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
}

async function columnKeys(ctx, id) {
    return (await ctx.app.pages[id].editor.columns).map(column => column.key);
}

function scenario(name, file, content, editorId, run) {
    return test(name, async ctx => {
        const page = await openDirect(ctx, file, content, editorId);
        try {
            await run(ctx, page);
        } finally {
            await closePage(ctx, page.id);
        }
    });
}

function manyColumns() {
    let next = 0;
    return jsonl(i => (unsampled(i) && next < 1200 ? { t: i, [`u${next}`]: next++ } : { t: i }));
}

export default [
    scenario('A column that only rows outside the sample have is shown and keeps its type', 'late/late.grid.jsonl',
        jsonl(i => ({ t: i, msg: `m${i}`, ...(i === 1501 ? { error_code: 7001 } : i === 2207 ? { error_code: 7003 } : {}) })),
        'grid-jsonl', async (ctx, page) => {
            await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === ROWS);
            ctx.expect(await columnKeys(ctx, page.id)).toEqual(['t', 'msg', 'error_code']);
            await ctx.app.pages[page.id].editor.setSearch('7003');
            await ctx.waitFor(c => c.app.pages[page.id].editor.visibleRowCount, count => count === 1);
            const screen = ctx.app.window.screen;
            await screen.click(cell(0, 'error_code'));
            await screen.pressKey('F2');
            await screen.waitFor({ selector: '.avg-cell-editor', state: 'visible' });
            await screen.pressKey('Control+a');
            for (const character of '7004') await screen.pressKey(character);
            await screen.pressKey('Enter');
            await screen.waitFor({ selector: '.avg-cell-editor', state: 'detached' });
            const saved = lines(await save(ctx, page));
            ctx.expect(saved[2207]).toBe('{"t":2207,"msg":"m2207","error_code":7004}');
            ctx.expect(saved[1501]).toBe('{"t":1501,"msg":"m1501","error_code":7001}');
        }),
    scenario('Columns above the limit are counted in the status bar and stay in the file', 'many/many.grid.jsonl',
        manyColumns(), 'grid-jsonl', async (ctx, page) => {
            const keys = await columnKeys(ctx, page.id);
            ctx.expect(keys.length).toBe(1000);
            ctx.expect([keys[0], keys[1], keys[999]]).toEqual(['t', 'u0', 'u998']);
            const footer = await ctx.app.window.screen.evaluate(
                `() => [...document.querySelectorAll('.records-count')].map(el => el.textContent).join('|')`);
            ctx.expect(footer).toBe('3000 rows · 201 columns not shown');
            const rowKeys = await ctx.app.pages[page.id].editor.rowKeys;
            await ctx.app.pages[page.id].editor.editCell('t', rowKeys[0], 9999);
            const saved = await save(ctx, page, cell(1, 't'));
            ctx.expect(saved.includes('"u1199":1199')).toBe(true);
            ctx.expect(lines(saved)[0]).toBe('{"t":9999}');
        }),
    scenario('Long numbers stay exact', 'exact/exact.grid.json',
        '[{"a":1.000000000000000001,"b":1e400,"c":9007199254740993,"d":0.30000000000000004,"n":"x"}]\n',
        'grid-json', async (ctx, page) => {
            const rowKeys = await ctx.app.pages[page.id].editor.rowKeys;
            await ctx.app.pages[page.id].editor.editCell('n', rowKeys[0], 'y');
            const saved = await save(ctx, page, cell(0, 'a'));
            for (const text of ['1.000000000000000001', '1e400', '9007199254740993', '0.30000000000000004', '"y"']) {
                ctx.expect(saved.includes(text)).toBe(true);
            }
        }),
];
