// Shared by the tests that hold the request a new editor's restore() awaits, so a switch stays in its load.

import { dismissAlerts } from "../helpers.mjs";

export const slot = id => `[data-name="page-slot"][data-page-id="${id}"]`;
export const segment = id => `${slot(id)} [data-name="page-editor-switch"] [role="radio"]`;
export const monaco = id => `${slot(id)} .monaco-editor-host-root .view-lines`;

/**
 * Click the switch segment of `editorId`. The segment is marked first: an option can appear while the test reads
 * (File Diff, when git answers), and a position read before that would hit its neighbour.
 */
export async function clickSwitch(ctx, id, editorId, { dialog = false } = {}) {
    await ctx.waitFor(c => c.script(`const options = await app.pages.findPage(${JSON.stringify(id)}).editorSwitches.options;
        const radios = document.querySelectorAll(${JSON.stringify(segment(id))});
        const index = options.findIndex(option => option.id === ${JSON.stringify(editorId)});
        if (index < 0 || radios.length !== options.length) return false;
        document.querySelectorAll('[data-test-target]').forEach(element => element.removeAttribute('data-test-target'));
        radios[index].setAttribute('data-test-target', '');
        return true;`), found => String(found) === 'true', { message: `the switch offers ${editorId}` });
    await ctx.call("window.screen.click", ["[data-test-target]"], { dialog });
}

/** Keep every `channel` request unsent until `release` or `window.__us2467.fail()`. The IPC limit is 30 s. */
export async function hold(ctx, channel) {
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

/** A Log View text that the Log View cannot load while `breakLogViewLoad` is in force. */
export const BAD = '{"type":"log.info","id":"us2462-bad","text":"boom"}\n';

/** The load hook of the Log View throws for a text with "us2462-" in it: its reader asks for the last line break outside its own `try`. */
export const breakLogViewLoad = ctx => ctx.script(`const real = String.prototype.endsWith;
    window.__us2462Repair = () => { String.prototype.endsWith = real; delete window.__us2462Repair; };
    String.prototype.endsWith = function (search, end) {
        if (search === "\\n" && this.includes("us2462-")) throw new Error("us2462 forced failure");
        return real.call(this, search, end); };
    return true;`);
export const repairLogViewLoad = ctx => ctx.script('window.__us2462Repair?.(); return true;');

export const waitForHeld = ctx => ctx.waitFor(c => c.script('return window.__us2467.count();'), count => Number(count) > 0,
    { message: 'the new editor waits for its held request' });
export const release = ctx => ctx.script('window.__us2467.release(); return true;');
export const unhold = ctx => ctx.script('window.__us2467?.release(); delete window.__us2467; return true;');

export async function typeAtEnd(ctx, id, value) {
    const screen = ctx.app.window.screen;
    await screen.click(monaco(id));
    await screen.pressKey('Control+End');
    for (const character of value) await screen.pressKey(character);
}

export { dismissAlerts };
