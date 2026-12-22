import { test } from '../../../lib/context.mjs';
import { closeOwnedPages } from '../../helpers/shell-helpers.mjs';

const ROOT = 'us-2462';
/** A Log View line whose id cannot become a primitive: the load hook throws after it took the host. */
const BAD = '{"type":"log.info","id":{"toString":0,"valueOf":0},"text":"boom"}\n';
// Scoped to the page: a page broken by the unfixed code can leave hidden controls that an unscoped selector hits.
const slot = id => `[data-name="page-slot"][data-page-id="${id}"]`;
const segment = id => `${slot(id)} [data-name="page-editor-switch"] [role="radio"]`;
const monaco = id => `${slot(id)} .monaco-editor-host-root .view-lines`;
const cell = (row, key) => `[data-type="data-cell"][data-row="${row}"][data-column-key="${key}"]`;

const failures = async ctx => (await ctx.app.ui.alerts.list())
    .filter(alert => alert.message.includes('Failed to switch editor')).length;

async function clickSwitch(ctx, id, editorId) {
    const options = await ctx.app.pages[id].editorSwitches.options;
    const nth = options.findIndex(option => option.id === editorId);
    ctx.expect(nth >= 0).toBe(true);
    await ctx.app.window.screen.click(segment(id), { nth });
}

async function failSwitch(ctx, id, editorId) {
    const before = await failures(ctx);
    await clickSwitch(ctx, id, editorId);
    await ctx.waitFor(c => failures(c), count => count > before);
}

const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);
const waitForContent = (ctx, id, expected) => ctx.waitFor(c => content(c, id), value => value === expected);
const waitForModified = (ctx, id, expected) => ctx.waitFor(c => c.app.pages[id].modified, value => value === expected);
const waitForEditor = (ctx, id, editorId) => ctx.waitFor(c => c.app.pages[id].editor.id, value => value === editorId);

async function openFile(ctx, file, text, editorId) {
    const filePath = ctx.fixture(`${ROOT}/${file}`);
    await ctx.app.fs.write(filePath, text);
    const page = await ctx.app.pages.openFile(filePath);
    await waitForEditor(ctx, page.id, editorId);
    return { id: page.id, filePath };
}

async function type(ctx, value) {
    for (const character of value) await ctx.app.window.screen.pressKey(character);
}

async function typeAtEnd(ctx, id, value) {
    await ctx.app.window.screen.click(monaco(id));
    await ctx.app.window.screen.pressKey('Control+End');
    await type(ctx, value);
}

/** Click a cell, F2, select all, type, Enter. */
async function editCell(ctx, selector, value) {
    const screen = ctx.app.window.screen;
    await screen.click(selector);
    await screen.pressKey('F2');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'visible' });
    await screen.pressKey('Control+a');
    await type(ctx, value);
    await screen.pressKey('Enter');
    await screen.waitFor({ selector: '.avg-cell-editor', state: 'detached' });
}

/** A toast left on screen covers the toolbar's editor switch for the next test. */
async function dismissAlerts(ctx) {
    const close = `document.querySelectorAll('[role="alert"] [data-part="close"] button')`;
    await ctx.waitFor(c => c.app.window.screen.evaluate(`() => { const buttons = ${close}; buttons.forEach(b => b.click()); return buttons.length; }`),
        count => count === 0);
}

/** One test body; every page it tracks is closed afterwards. */
function scenario(name, body) {
    return test(`Failed switch: ${name}`, async ctx => {
        const pages = [];
        try {
            await body(ctx, page => { pages.push(page.id); return page; });
        } finally {
            await closeOwnedPages(ctx, pages);
            await dismissAlerts(ctx);
        }
    });
}

/** bad.jsonl in the Text editor with the unsaved edit "first". */
async function openBadWithEdit(ctx, track, folder) {
    const page = track(await openFile(ctx, `${folder}/bad.jsonl`, BAD, 'monaco'));
    await waitForContent(ctx, page.id, BAD);
    await typeAtEnd(ctx, page.id, 'first');
    await waitForModified(ctx, page.id, true);
    await waitForContent(ctx, page.id, `${BAD}first`);
    return page;
}

export default [
    scenario('the text, the unsaved edit and Ctrl+S survive', async (ctx, track) => {
        const page = await openBadWithEdit(ctx, track, 'save');
        await failSwitch(ctx, page.id, 'log-view');
        ctx.expect(await ctx.app.pages[page.id].editor.id).toBe('monaco');
        ctx.expect(await content(ctx, page.id)).toBe(`${BAD}first`);
        ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        const options = await ctx.app.pages[page.id].editorSwitches.options;
        ctx.expect(options.some(option => option.id === 'log-view')).toBe(true);
        await typeAtEnd(ctx, page.id, 'second');
        await waitForContent(ctx, page.id, `${BAD}firstsecond`);
        await ctx.app.window.screen.pressKey('Control+s');
        await waitForModified(ctx, page.id, false);
        ctx.expect(await ctx.callText('fs.read', [page.filePath])).toBe(`${BAD}firstsecond`);
    }),

    scenario('the close question still appears', async (ctx, track) => {
        const page = await openBadWithEdit(ctx, track, 'close');
        await failSwitch(ctx, page.id, 'log-view');
        await ctx.call('pages.closePage', [page.id], { dialog: true });
        await ctx.waitFor(c => c.callText('dialogs[0].title', undefined, { dialog: true }),
            title => title.includes('Unsaved Changes'));
        await ctx.call('dialogs[0].cancel', [], { dialog: true });
        ctx.expect((await ctx.app.pages.all).some(entry => entry.id === page.id)).toBe(true);
        ctx.expect(await content(ctx, page.id)).toBe(`${BAD}first`);
        ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
    }),

    scenario('a Grid page can still edit and save its cells', async (ctx, track) => {
        const source = '{"type":"log.info","id":"us2462-fail","text":"a"}\n{"type":"log.info","id":"2","text":"b"}\n';
        const page = track(await openFile(ctx, 'grid/rows.grid.jsonl', source, 'grid-jsonl'));
        await ctx.waitFor(c => c.app.pages[page.id].editor.rowCount, count => count === 2);
        await editCell(ctx, cell(0, 'text'), 'one');
        await waitForModified(ctx, page.id, true);
        try {
            await ctx.script(`const real = window.parseInt; window.__us2462Restore = () => { window.parseInt = real; };
                window.parseInt = (value, radix) => { if (value === 'us2462-fail') throw new Error('us2462 forced failure');
                return real(value, radix); }; return true;`);
            await failSwitch(ctx, page.id, 'log-view');
        } finally {
            await ctx.script('window.__us2462Restore?.(); delete window.__us2462Restore; return true;');
        }
        ctx.expect(await ctx.app.pages[page.id].editor.id).toBe('grid-jsonl');
        ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
        ctx.expect((await ctx.app.pages[page.id].editor.rows).map(row => row.text)).toEqual(['one', 'b']);
        await editCell(ctx, cell(1, 'text'), 'two');
        await ctx.app.window.screen.pressKey('Control+s');
        await waitForModified(ctx, page.id, false);
        const saved = (await ctx.callText('fs.read', [page.filePath])).split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        ctx.expect(saved.map(row => row.text)).toEqual(['one', 'two']);
        ctx.expect(saved.map(row => row.id)).toEqual(['us2462-fail', '2']);
    }),

    scenario('one switch loads the document once', async (ctx, track) => {
        const source = '{"type":"log.info","id":"1","text":"us2462-once"}\n';
        const page = track(await openFile(ctx, 'once/once.jsonl', source, 'monaco'));
        await waitForContent(ctx, page.id, source);
        try {
            await ctx.script(`const real = JSON.parse; window.__us2462Count = 0;
                window.__us2462Restore = () => { JSON.parse = real; };
                JSON.parse = function (text, reviver) {
                    if (typeof text === 'string' && text.includes('us2462-once')) window.__us2462Count++;
                    return real.call(this, text, reviver); };
                return true;`);
            await clickSwitch(ctx, page.id, 'log-view');
            await waitForEditor(ctx, page.id, 'log-view');
            ctx.expect(Number(await ctx.script('return window.__us2462Count;'))).toBe(1);
        } finally {
            await ctx.script('window.__us2462Restore?.(); delete window.__us2462Restore; delete window.__us2462Count; return true;');
        }
    }),

    scenario('an Env Vars change younger than 300 ms survives a switch', async (ctx, track) => {
        const page = track(await openFile(ctx, 'env/vars.env.json', '{"app":{"default":{"KEY":"1"}}}', 'env-vars-view'));
        await ctx.waitFor(c => c.app.pages[page.id].editor.status, status => status === 'ok');
        await ctx.script(`const target = app.pages.findPage(${JSON.stringify(page.id)});
            if (!target.editor.addNamespace('us2462added')) throw new Error('not added');
            await target.editorSwitches.switchTo('monaco');
            return true;`);
        await waitForEditor(ctx, page.id, 'monaco');
        ctx.expect(Object.keys(JSON.parse(await content(ctx, page.id)))).toEqual(['app', 'us2462added']);
        ctx.expect(await ctx.app.pages[page.id].modified).toBe(true);
    }),
];
