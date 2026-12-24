import { test } from '../../../lib/context.mjs';
import { closeOwnedPages } from '../../helpers/shell-helpers.mjs';
import { fixtureBoard, trustFixtureBoard, untrustBoard } from '../../helpers/boards.mjs';
import { clickSwitch, dismissAlerts, hold, release, typeAtEnd, unhold, waitForHeld } from './helpers.mjs';

// US-2574: an editor that is built over the file is installed only on a page that still wants it. The switch is
// held by holding the IPC request that the board editor's restore() awaits.
const ROOT = 'us-2574';
const ORIGINAL = 'fixture-original';
const boardRoot = ctx => fixtureBoard(ctx, 'content-open/none');

const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);
const waitForContent = (ctx, id, expected) => ctx.waitFor(c => content(c, id), value => value === expected);
const waitForEditor = (ctx, id, editorId) => ctx.waitFor(c => c.app.pages[id].editor.id, value => value === editorId);
const evaluate = (ctx, script) => ctx.call('window.screen.evaluate', [script], { dialog: true });

/** Start the switch from a script that records when it has finished, and keep the page's model. */
const startSwitch = (ctx, id, editorId) => ctx.script(`window.__us2574done = false;
    window.__us2574page = app.pages.findPage(${JSON.stringify(id)}).page;
    app.pages.findPage(${JSON.stringify(id)}).editorSwitches.switchTo(${JSON.stringify(editorId)}).catch(() => {})
        .finally(() => { window.__us2574done = true; });
    return true;`);
const waitForSwitchEnd = ctx => ctx.waitFor(c => c.script('return window.__us2574done;'), done => String(done) === 'true',
    { message: 'the switch has finished' });

const waitForDialog = ctx => ctx.waitFor(c => c.callText('dialogs[0].title', undefined, { dialog: true }).catch(() => ''),
    title => title.includes('Unsaved Changes'), { timeout: 5000, dialog: true, message: 'the switch asks' });

/** Count the board's file loads: a request is counted when it goes out, also after a hold. */
const countLoads = ctx => ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
    window.__us2574loads = 0;
    bridge.sendMessage = (channel, args, id) => {
        if (channel === 'getBoardSnapshot') window.__us2574loads++;
        return original.call(bridge, channel, args, id); };
    window.__us2574restore = () => { bridge.sendMessage = original; };
    return true;`);
const loads = ctx => evaluate(ctx, '() => window.__us2574loads');

/** A file of a simple board, shown in the Text editor, with the switch back to the board about to be used. */
function scenario(name, folder, body) {
    return test(`Held rebuild: ${name}`, async ctx => {
        const root = boardRoot(ctx);
        const boardEditor = `board-editor:${root}`;
        const filePath = ctx.fixture(`${ROOT}/${folder}/sample.us2548`);
        let id;
        try {
            await trustFixtureBoard(ctx, root);
            await ctx.app.fs.write(filePath, ORIGINAL);
            id = (await ctx.app.pages.openFile(filePath)).id;
            await waitForEditor(ctx, id, boardEditor);
            await clickSwitch(ctx, id, 'monaco');
            await waitForEditor(ctx, id, 'monaco');
            await waitForContent(ctx, id, ORIGINAL);
            await body(ctx, { id, filePath, boardEditor });
        } finally {
            if (await ctx.callText('dialogs[0].title', undefined, { dialog: true }).catch(() => '') === 'Unsaved Changes') {
                await ctx.call('dialogs[0].cancel', [], { dialog: true }).catch(() => {});
            }
            // The held request goes out before the page closes.
            await unhold(ctx);
            await ctx.script('window.__us2574restore?.(); delete window.__us2574restore; delete window.__us2574page; return true;');
            await closeOwnedPages(ctx, [id]);
            await dismissAlerts(ctx);
            await untrustBoard(ctx, root);
        }
    });
}

export default [
    scenario('text typed while the board loads is asked about', 'typed', async (ctx, { id, filePath, boardEditor }) => {
        await hold(ctx, 'getBoardSnapshot');
        await clickSwitch(ctx, id, boardEditor);
        await waitForHeld(ctx);
        await typeAtEnd(ctx, id, '-edited');
        await waitForContent(ctx, id, `${ORIGINAL}-edited`);

        await release(ctx);
        await waitForDialog(ctx);
        await ctx.call('dialogs[0].cancel', [], { dialog: true });

        await waitForEditor(ctx, id, 'monaco');
        ctx.expect(await content(ctx, id)).toBe(`${ORIGINAL}-edited`);
        ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        ctx.expect(await ctx.callText('fs.read', [filePath])).toBe(ORIGINAL);
    }),

    scenario('a page closed during the load keeps no editor', 'closed', async (ctx, { id, boardEditor }) => {
        await hold(ctx, 'getBoardSnapshot');
        await startSwitch(ctx, id, boardEditor);
        await waitForHeld(ctx);

        await ctx.app.pages.closePage(id);
        await release(ctx);
        await waitForSwitchEnd(ctx);
        ctx.expect(Number(await ctx.script(`return window.__us2574page.editors
            .filter(editor => editor.editorId === ${JSON.stringify(boardEditor)}).length;`))).toBe(0);
        // The closed page lets its old editor go when that editor's disposal ends.
        await ctx.waitFor(c => c.script('return window.__us2574page.editors.length;'), count => Number(count) === 0,
            { message: 'the closed page holds no editor' });
    }),

    scenario('a navigation that finished first stays', 'moved', async (ctx, { id, boardEditor }) => {
        const other = ctx.fixture(`${ROOT}/moved/other.txt`);
        await ctx.app.fs.write(other, 'the other file');
        await hold(ctx, 'getBoardSnapshot');
        await startSwitch(ctx, id, boardEditor);
        await waitForHeld(ctx);

        await ctx.app.pages.navigatePageTo(id, other);
        await waitForContent(ctx, id, 'the other file');
        await release(ctx);
        await waitForSwitchEnd(ctx);
        ctx.expect(await ctx.app.pages[id].editor.id).toBe('monaco');
        ctx.expect(await content(ctx, id)).toBe('the other file');
    }),

    scenario('Save after the load loads the board again', 'save', async (ctx, { id, filePath, boardEditor }) => {
        await countLoads(ctx);
        await hold(ctx, 'getBoardSnapshot');
        await clickSwitch(ctx, id, boardEditor);
        await waitForHeld(ctx);
        await typeAtEnd(ctx, id, '-edited');
        await waitForContent(ctx, id, `${ORIGINAL}-edited`);

        await release(ctx);
        await waitForDialog(ctx);
        const before = await loads(ctx);
        await ctx.call('dialogs[0].click', ['Save'], { dialog: true });

        await waitForEditor(ctx, id, boardEditor);
        ctx.expect(await loads(ctx) > before).toBe(true);
        ctx.expect(await ctx.callText('fs.read', [filePath])).toBe(`${ORIGINAL}-edited`);
    }),
];
