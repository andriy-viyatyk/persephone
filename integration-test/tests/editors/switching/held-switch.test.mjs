import { test } from '../../../lib/context.mjs';
import { closeOwnedPages } from '../../helpers/shell-helpers.mjs';
import { fixtureBoard, trustFixtureBoard, untrustBoard } from '../../helpers/boards.mjs';

// US-2467: the document keeps an owner while the new editor loads. The switch is held by holding the
// IPC request that the new editor's restore() awaits.
const ROOT = 'us-2467/held';
const ORIGINAL = 'fixture-original';
const boardRoot = ctx => fixtureBoard(ctx, 'extensions/ext-board');
const slot = id => `[data-name="page-slot"][data-page-id="${id}"]`;
const segment = id => `${slot(id)} [data-name="page-editor-switch"] [role="radio"]`;
const monaco = id => `${slot(id)} .monaco-editor-host-root .view-lines`;

const content = (ctx, id) => ctx.callText(`pages[${JSON.stringify(id)}].content`);
const waitForContent = (ctx, id, expected) => ctx.waitFor(c => content(c, id), value => value === expected);
const waitForModified = (ctx, id, expected) => ctx.waitFor(c => c.app.pages[id].modified, value => value === expected,
    { message: `modified is ${expected}` });
const waitForEditor = (ctx, id, editorId) => ctx.waitFor(c => c.app.pages[id].editor.id, value => value === editorId);
const waitForFrame = (ctx, id) => ctx.waitFor(`pages[${JSON.stringify(id)}].editor.frameReady`,
    value => value === true, { timeout: 15000 });
const waitForFile = (ctx, filePath, expected) => ctx.waitFor(c => c.callText('fs.read', [filePath]),
    value => value === expected, { timeout: 5000, message: `the file holds ${JSON.stringify(expected)}` });

const failures = async ctx => (await ctx.app.ui.alerts.list())
    .filter(alert => alert.message.includes('Failed to switch editor')).length;

async function clickSwitch(ctx, id, editorId) {
    const options = await ctx.app.pages[id].editorSwitches.options;
    const nth = options.findIndex(option => option.id === editorId);
    ctx.expect(nth >= 0).toBe(true);
    await ctx.app.window.screen.click(segment(id), { nth });
}

/** Keep every `channel` request unsent until `release` or `fail`. The IPC limit is 30 s. */
async function hold(ctx, channel) {
    await ctx.script(`const bridge = window.electron.ipcRenderer; const original = bridge.sendMessage;
        const held = [];
        bridge.sendMessage = (channel, args, id) => {
            if (channel !== ${JSON.stringify(channel)}) return original.call(bridge, channel, args, id);
            held.push([channel, args, id]); };
        window.__us2467 = {
            count: () => held.length,
            release: () => { bridge.sendMessage = original; held.splice(0).forEach(a => original.call(bridge, ...a)); },
            fail: () => { bridge.sendMessage = original; held.splice(0).forEach(([, , id]) => require("electron")
                .ipcRenderer.emit("endpoint-reply", {}, { id, ok: false, error: { message: "us2467 forced failure" } })); },
        };
        return true;`);
}

const waitForHeld = ctx => ctx.waitFor(c => c.script('return window.__us2467.count();'), count => Number(count) > 0,
    { message: 'the new editor waits for its held request' });
const release = ctx => ctx.script('window.__us2467.release(); return true;');
const unhold = ctx => ctx.script('window.__us2467?.release(); delete window.__us2467; return true;');

async function typeAtEnd(ctx, id, value) {
    const screen = ctx.app.window.screen;
    await screen.click(monaco(id));
    await screen.pressKey('Control+End');
    for (const character of value) await screen.pressKey(character);
}

/** A toast left on screen covers the toolbar's editor switch for the next test. */
async function dismissAlerts(ctx) {
    const close = `document.querySelectorAll('[role="alert"] [data-part="close"] button')`;
    await ctx.waitFor(c => c.app.window.screen.evaluate(`() => { const buttons = ${close}; buttons.forEach(b => b.click()); return buttons.length; }`),
        count => count === 0);
}

/** A trusted content-host board with one of its files open in the board editor. */
function scenario(name, folder, body, options) {
    return test(`Held switch: ${name}`, async ctx => {
        const root = boardRoot(ctx);
        const filePath = ctx.fixture(`${ROOT}/${folder}/sample.us2094`);
        let id;
        try {
            await trustFixtureBoard(ctx, root);
            await ctx.app.fs.write(filePath, ORIGINAL);
            id = (await ctx.app.pages.openFile(filePath)).id;
            await waitForEditor(ctx, id, `board-editor:${root}`);
            await waitForFrame(ctx, id);
            await body(ctx, { id, filePath, root });
        } finally {
            // The held request goes out before the page closes.
            await unhold(ctx);
            await closeOwnedPages(ctx, [id]);
            await dismissAlerts(ctx);
            await untrustBoard(ctx, root);
        }
    }, options);
}

/** Move the page to the Text editor and wait for the file's text there. */
async function toText(ctx, id) {
    await ctx.script(`await app.pages.findPage(${JSON.stringify(id)}).editorSwitches.switchTo('monaco'); return true;`);
    await waitForEditor(ctx, id, 'monaco');
    await waitForContent(ctx, id, ORIGINAL);
}

export default [
    scenario('Ctrl+S saves during the wait, and a failed switch gives the document back', 'save',
        async (ctx, { id, filePath, root }) => {
            await toText(ctx, id);
            const before = await failures(ctx);
            await hold(ctx, 'getBoardSnapshot');
            await clickSwitch(ctx, id, `board-editor:${root}`);
            await waitForHeld(ctx);

            await typeAtEnd(ctx, id, '-first');
            await waitForModified(ctx, id, true);
            await ctx.app.window.screen.pressKey('Control+s');
            await waitForFile(ctx, filePath, `${ORIGINAL}-first`);

            await typeAtEnd(ctx, id, '-second');
            await ctx.script('window.__us2467.fail(); return true;');
            await ctx.waitFor(c => failures(c), count => count > before);
            ctx.expect(await ctx.app.pages[id].editor.id).toBe('monaco');
            ctx.expect(await content(ctx, id)).toBe(`${ORIGINAL}-first-second`);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
            await ctx.app.window.screen.click(monaco(id));
            await ctx.app.window.screen.pressKey('Control+s');
            await waitForFile(ctx, filePath, `${ORIGINAL}-first-second`);
        }),

    scenario('close asks during the wait; Cancel keeps the text and the switch finishes', 'close',
        async (ctx, { id, root }) => {
            await toText(ctx, id);
            await typeAtEnd(ctx, id, '-edited');
            await waitForModified(ctx, id, true);
            await hold(ctx, 'getBoardSnapshot');
            await clickSwitch(ctx, id, `board-editor:${root}`);
            await waitForHeld(ctx);

            await ctx.call('pages.closePage', [id], { dialog: true });
            await ctx.waitFor(c => c.callText('dialogs[0].title', undefined, { dialog: true }).catch(() => ''),
                title => title.includes('Unsaved Changes'), { timeout: 5000, dialog: true, message: 'closing asks' });
            await ctx.call('dialogs[0].cancel', [], { dialog: true });

            await release(ctx);
            await waitForEditor(ctx, id, `board-editor:${root}`);
            await waitForFrame(ctx, id);
            const editor = ctx.handle(ctx.app.pages[id].editor);
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('[data-testid=file-content]')?.textContent"),
                value => value === `${ORIGINAL}-edited`);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        }),

    scenario('the session saved during the wait keeps the document', 'restart',
        async (ctx, { id, root }) => {
            await toText(ctx, id);
            await typeAtEnd(ctx, id, '-edited');
            await waitForModified(ctx, id, true);
            await hold(ctx, 'getBoardSnapshot');
            await clickSwitch(ctx, id, `board-editor:${root}`);
            await waitForHeld(ctx);

            // The renderer goes away with the request still held.
            await ctx.restartApp();

            // A page that was not restored has no readable editor.
            await ctx.waitFor(async c => {
                try { return await c.app.pages[id].editor.id; } catch { return null; }
            }, value => value === 'monaco', { message: 'the page is restored in the Text editor' });
            await waitForContent(ctx, id, `${ORIGINAL}-edited`);
            ctx.expect(await ctx.app.pages[id].modified).toBe(true);
        }, { requires: ['launch'] }),

    scenario('a board edit made while Board Info loads is saved', 'board-info',
        async (ctx, { id, filePath }) => {
            const editor = ctx.handle(ctx.app.pages[id].editor);
            await editor.waitFor({ selector: '#save-updated' });
            await ctx.waitFor(() => editor.evaluate("() => document.querySelector('[data-testid=file-content]')?.textContent"),
                value => value === ORIGINAL);
            await hold(ctx, 'getCommonFolder');
            await ctx.script(`app.pages.findPage(${JSON.stringify(id)}).editorSwitches.switchTo('board-info')
                .catch(error => console.warn(error)); return true;`);
            await waitForHeld(ctx);

            await editor.click('#save-updated');
            await waitForFile(ctx, filePath, 'fixture-updated');

            await release(ctx);
            // Board Info has no catalog board for this file type, so it hands the file on to the Text editor
            // at once. The editor leaving the board shows that the switch finished.
            await waitForEditor(ctx, id, 'monaco');
            await waitForContent(ctx, id, 'fixture-updated');
        }),
];
