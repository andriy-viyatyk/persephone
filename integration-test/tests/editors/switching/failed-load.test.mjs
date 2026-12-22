import { test } from '../../../lib/context.mjs';
import { closeOwnedPages } from '../../helpers/shell-helpers.mjs';

// US-2467: a load hook that fails on direct open hands the loaded document to the Text editor.
const ROOT = 'us-2467/failed-load';
/** A Log View line whose id cannot become a primitive: the load hook throws after it took the host. */
const BAD = '{"type":"log.info","id":{"toString":0,"valueOf":0},"text":"boom"}\n';
const monaco = id => `[data-name="page-slot"][data-page-id="${id}"] .monaco-editor-host-root .view-lines`;

const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);
const waitForContent = (ctx, id, expected) => ctx.waitFor(c => content(c, id), value => value === expected);
// A page restored after a restart may not be readable at once.
const waitForTextEditor = (ctx, id) => ctx.waitFor(async c => {
    try { return await c.app.pages[id].editor.id; } catch { return null; }
}, value => value === 'monaco', { message: 'the document is in the Text editor' });

const loadNotices = async ctx => (await ctx.app.ui.alerts.list())
    .filter(alert => alert.message.includes('Log View'));

/** A toast left on screen covers the toolbar for the next test. */
async function dismissAlerts(ctx) {
    const close = `document.querySelectorAll('[role="alert"] [data-part="close"] button')`;
    await ctx.waitFor(c => c.app.window.screen.evaluate(`() => { const buttons = ${close}; buttons.forEach(b => b.click()); return buttons.length; }`),
        count => count === 0);
}

/** One test body; every page it tracks is closed afterwards. */
function scenario(name, body, options) {
    return test(`Failed load: ${name}`, async ctx => {
        const pages = [];
        try {
            await body(ctx, id => { pages.push(id); return id; });
        } finally {
            await closeOwnedPages(ctx, pages);
            await dismissAlerts(ctx);
        }
    }, options);
}

export default [
    scenario('a file whose load hook fails opens in Text, and stays there after restart', async (ctx, track) => {
        const filePath = ctx.fixture(`${ROOT}/open/bad.log.jsonl`);
        await ctx.app.fs.write(filePath, BAD);
        const id = track((await ctx.app.pages.openFile(filePath)).id);

        // Content is checked before Ctrl+S: on an empty fallback document it opens a native dialog.
        await waitForTextEditor(ctx, id);
        await waitForContent(ctx, id, BAD);
        ctx.expect(await ctx.app.pages[id].modified).toBe(false);
        await ctx.waitFor(c => loadNotices(c), alerts => alerts.length > 0, { message: 'a message names Log View' });

        await ctx.app.window.screen.click(monaco(id));
        await ctx.app.window.screen.pressKey('Control+s');
        ctx.expect(await ctx.callText('fs.read', [filePath])).toBe(BAD);

        await ctx.restartApp();

        await waitForTextEditor(ctx, id);
        await waitForContent(ctx, id, BAD);
        ctx.expect((await loadNotices(ctx)).length).toBe(0);
    }, { requires: ['launch'] }),

    scenario('navigating a page to such a file also opens Text', async (ctx, track) => {
        const plainPath = ctx.fixture(`${ROOT}/navigate/plain.txt`);
        const filePath = ctx.fixture(`${ROOT}/navigate/bad.log.jsonl`);
        await ctx.app.fs.write(plainPath, 'plain text');
        await ctx.app.fs.write(filePath, BAD);
        const id = track((await ctx.app.pages.openFile(plainPath)).id);
        await waitForContent(ctx, id, 'plain text');

        await ctx.script(`await app.events.openRawLink.sendAsync(
            io.createLinkData(${JSON.stringify(filePath)}, { pageId: ${JSON.stringify(id)} })); return true;`);

        await waitForTextEditor(ctx, id);
        await waitForContent(ctx, id, BAD);
        ctx.expect((await ctx.app.pages.all).filter(page => page.id === id).length).toBe(1);
    }),
];
