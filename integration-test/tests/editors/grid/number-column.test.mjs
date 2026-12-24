import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
import { closePage } from '../helpers.mjs';

const ROOT = 'us-2542';
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;
const json = rows => `${JSON.stringify(rows, null, 4)}\n`;

/** Edit Columns > Type > number for the column listed in popover row `row`, then Apply. */
async function applyNumberType(ctx, row) {
    const screen = ctx.app.window.screen;
    await screen.click('[data-name="grid-columns"]');
    await screen.click(cell(row, 'newDataType'));
    await screen.pressKey('Enter');
    await screen.click('text="number"');
    await ctx.call('window.screen.click', ['[data-name="columns-options-apply"]'], { dialog: true });
}

const dialogCount = ctx => ctx.call('dialogs.count', undefined, { dialog: true });

/** Wait for the question and check that nothing (the popover) covers its buttons. */
async function question(ctx) {
    const message = await ctx.waitFor(
        active => active.callText('dialogs[0].message', undefined, { dialog: true }).catch(() => ''),
        text => text !== '',
        { timeout: 5000, dialog: true },
    );
    const covered = await ctx.call('window.screen.evaluate', [`() => [...document.querySelectorAll('[data-name="confirmation-dialog"] button')]
        .filter((button) => {
            const rect = button.getBoundingClientRect();
            return !button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
        })
        .map((button) => button.textContent)`], { dialog: true });
    ctx.expect(covered).toEqual([]);
    return message;
}

/** Put the keyboard back into the Grid, as a user does before Ctrl+S, save and read the file. */
async function save(ctx, page) {
    const screen = ctx.app.window.screen;
    await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
    await screen.click(`[data-name="grid-editor-grid-json"] [data-type="data-cell"][data-row="0"]`, { nth: 0 });
    await screen.pressKey('Escape'); // the click may open the cell editor, which keeps Ctrl+S to itself
    await screen.pressKey('Control+s');
    await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
    return ctx.callText('fs.read', [page.filePath]);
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

/** One test body; the question, the popover and the page are closed afterwards. */
function scenario(name, file, content, body) {
    return test(`Number column: ${name}`, async ctx => {
        let page;
        try {
            page = await open(ctx, `${ROOT}/${file}`, content, 'grid-json');
            await body(ctx, page);
        } finally {
            if (await dialogCount(ctx) > 0) await ctx.call('dialogs[0].cancel', [], { dialog: true });
            const screen = ctx.app.window.screen;
            if (await screen.evaluate(`() => document.querySelector('[data-name="columns-options"]') ? 'open' : 'closed'`) === 'open') {
                await screen.click('[data-name="columns-options-cancel"]');
            }
            if (page) await closePage(ctx, page.id);
        }
    });
}

const PRICES = ['12.50', '1,234.50', '2026-01-02', '007', 'n/a', '', '1e6'];

export default [
    scenario(
        'Values that are no number are asked about and kept',
        'prices.json',
        json(PRICES.map(price => ({ price }))),
        async (ctx, page) => {
            await applyNumberType(ctx, 0);
            ctx.expect((await question(ctx)).includes('4 values')).toBe(true);
            await ctx.call('dialogs[0].click', ['Cancel'], { dialog: true });
            await ctx.app.window.screen.waitFor({ selector: '[data-name="columns-options"]', state: 'visible' });
            ctx.expect(await ctx.app.pages[page.id].modified).toBe(false);

            await ctx.call('window.screen.click', ['[data-name="columns-options-apply"]'], { dialog: true });
            ctx.expect((await question(ctx)).includes('4 values')).toBe(true);
            await ctx.call('dialogs[0].click', ['Yes'], { dialog: true });
            const saved = await save(ctx, page);
            ctx.expect(JSON.parse(saved).map(row => row.price))
                .toEqual([12.5, '1,234.50', '2026-01-02', '007', 'n/a', '', 1000000]);
        },
    ),

    scenario(
        'A large id stays exact and nothing is asked',
        'ids.json',
        json([{ id: '12345678901234567890' }, { id: '42' }]),
        async (ctx, page) => {
            await applyNumberType(ctx, 0);
            ctx.expect(await dialogCount(ctx)).toBe(0);
            const saved = await save(ctx, page);
            ctx.expect(saved.match(/"id": [^\s,}]+/g)).toEqual(['"id": 12345678901234567890', '"id": 42']);

            await editCell(ctx, cell(1, 'id'), '43');
            await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === true);
            await ctx.app.window.screen.pressKey('Control+s');
            await ctx.waitFor(c => c.app.pages[page.id].modified, value => value === false);
            const edited = await ctx.callText('fs.read', [page.filePath]);
            ctx.expect(edited.match(/"id": [^\s,}]+/g)).toEqual(['"id": 12345678901234567890', '"id": 43']);
        },
    ),
];
