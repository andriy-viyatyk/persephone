/**
 * The native Save dialog cannot be driven, so its IPC request is answered once, in the renderer, with `target`.
 * `action` must return only after the save it starts has been requested.
 */
export async function withSaveDialogAnswer(ctx, target, action) {
    await ctx.script(`
        const bridge = window.electron.ipcRenderer;
        const original = bridge.sendMessage;
        window.__uiTestSaveDialogRestore = () => { bridge.sendMessage = original; };
        bridge.sendMessage = (channel, args, id) => {
            if (channel !== "showSaveFileDialog") return original.call(bridge, channel, args, id);
            bridge.sendMessage = original;
            setTimeout(() => require("electron").ipcRenderer.emit("endpoint-reply", {}, { id, ok: true, result: ${JSON.stringify(target)} }), 0);
        };
        return "patched";
    `);
    try {
        return await action();
    } finally {
        await ctx.script('window.__uiTestSaveDialogRestore?.(); delete window.__uiTestSaveDialogRestore; return "restored";');
    }
}
