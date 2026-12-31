import { test } from '../../../lib/context.mjs';
import { open } from '../../helpers/pilot-helpers.mjs';
// Discard-aware close: a page left modified by a failed step must not leave an Unsaved Changes dialog behind.
import { closePage as close } from '../helpers.mjs';
import { cell, columnKeys, editCell, toggleColumn } from './helpers.mjs';

export default [
    test('The list of columns hides and shows a column at once', async ctx => {
        let page;
        try {
            page = await open(ctx, 'us-2065-grid/columns-visibility/visibility.json', '[{"alpha":"a1","beta":"b1","gamma":"g1"},{"alpha":"a2","beta":"b2","gamma":"g2"}]\n', 'grid-json');
            const hiddenColumns = activeContext => activeContext.app.pages[page.id].editor.hiddenColumns;
            await toggleColumn(ctx, 'beta');
            await ctx.waitFor(hiddenColumns, columns => columns.length === 1 && columns[0] === 'beta');
            await toggleColumn(ctx, 'beta');
            await ctx.waitFor(hiddenColumns, columns => columns.length === 0);
        } finally {
            if (page) await close(ctx, page.id);
        }
    }),
    test('Edit Columns: Cancel discards and Apply commits', async ctx => {
        let page;
        try {
            page = await open(ctx, 'us-2065-grid/columns-apply-cancel/rename.json', '[{"alpha":"a1","beta":"b1"}]\n', 'grid-json');
            const screen = ctx.app.window.screen;
            const rename = async button => {
                await screen.click('[data-name="grid-edit-columns"]');
                await editCell(ctx, cell(1, 'newKey'), 'second');
                await screen.click(`[data-name="columns-options-${button}"]`);
                await screen.waitFor({ selector: '[data-name="columns-options"]', state: 'detached' });
            };
            await rename('cancel');
            ctx.expect(await columnKeys(ctx, page.id)).toEqual(['alpha', 'beta']);
            await rename('apply');
            await ctx.waitFor(() => columnKeys(ctx, page.id), keys => keys.join() === 'alpha,second');
        } finally {
            if (page) await close(ctx, page.id);
        }
    }),
    test('CSV Options change header mode and delimiter', async ctx => {
        let page;
        try {
            page = await open(ctx, 'us-2065-grid/csv-header-delimiter/csv-options.csv', 'label,count\nalpha,1\nbeta,2\n', 'grid-csv');
            const editor = ctx.app.pages[page.id].editor;
            const screen = ctx.app.window.screen;
            await screen.click('[data-name="grid-csv-options"]');
            await screen.click('[data-name="csv-options-header"]');
            await ctx.waitFor(activeContext => activeContext.app.pages[page.id].editor.csvWithColumns, value => value === true);
            await ctx.waitFor(activeContext => activeContext.app.pages[page.id].editor.rowCount, count => count === 2);
            ctx.expect((await editor.columns).map(column => column.key)).toEqual(['label', 'count']);
            await screen.click('[data-name="csv-options-delimiter"] [data-type="radio"]', { nth: 1 });
            await ctx.waitFor(activeContext => activeContext.app.pages[page.id].editor.csvDelimiter, delimiter => delimiter === ';');
            await screen.click('[data-name="csv-options-delimiter"] [data-type="radio"]', { nth: 0 });
            await ctx.waitFor(activeContext => activeContext.app.pages[page.id].editor.csvDelimiter, delimiter => delimiter === ',');
            ctx.expect(await editor.csvWithColumns).toBe(true);
            ctx.expect(await editor.csvDelimiter).toBe(',');
            // An open popover would cover the next test's page.
            await screen.pressKey('Escape');
            await screen.waitFor({ selector: '[data-name="csv-options"]', state: 'detached' });
            await ctx.app.pages[page.id].editorSwitches.switchTo('monaco');
            await ctx.waitFor(activeContext => activeContext.app.pages[page.id].editor.id, value => value === 'monaco');
            await ctx.app.pages[page.id].editor.saveFile();
            ctx.expect(await ctx.callText('fs.read', [page.filePath])).toContain('label,count');
        } finally {
            if (page) await close(ctx, page.id);
        }
    }),
];
