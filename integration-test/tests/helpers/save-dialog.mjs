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

/** Run a script in main without the renderer calls of `inMain`: a held dialog adds attention to those. */
async function mainWhileHeld(ctx, code) {
    const outcome = await ctx.call("main.script.execute", [code], { dialog: true });
    ctx.expect({ isError: outcome.isError, error: outcome.isError ? outcome.result : undefined })
        .toEqual({ isError: false, error: undefined });
    return outcome.result;
}

/**
 * Put a stand-in in place of the native Save dialog of downloads, in main, and hold each request until the test
 * answers it. No native dialog opens. While a request is held, make every renderer call with `{ dialog: true }`.
 * Call `restore()` in `finally`; it cancels the requests that are still open.
 */
export async function holdDownloadDialogs(ctx) {
    const scripting = await ctx.app.settings.get("main.scripting.enabled");
    if (!scripting) await ctx.app.settings.set("main.scripting.enabled", true);
    await mainWhileHeld(ctx, `const original = electron.dialog.showSaveDialog;
        const calls = [];
        const standIn = (parent, options) => new Promise((resolve) => calls.push({ parentId: parent?.id, options, resolve }));
        standIn.persephoneTestStandIn = true;
        globalThis.__uiDownloadDialog = { original, calls };
        electron.dialog.showSaveDialog = standIn;
        return true;`);
    return {
        calls: () => mainWhileHeld(ctx, `return globalThis.__uiDownloadDialog.calls
            .map((call) => ({ parentId: call.parentId, options: call.options, answered: !!call.answered }));`),
        answer: (index, filePath) => mainWhileHeld(ctx, `const call = globalThis.__uiDownloadDialog.calls[${index}];
            call.answered = true;
            call.resolve(${JSON.stringify({ canceled: !filePath, filePath: filePath ?? "" })});
            return true;`),
        async restore() {
            await mainWhileHeld(ctx, `const held = globalThis.__uiDownloadDialog;
                if (!held) return false;
                electron.dialog.showSaveDialog = held.original;
                for (const call of held.calls) if (!call.answered) call.resolve({ canceled: true, filePath: "" });
                delete globalThis.__uiDownloadDialog;
                return true;`);
            if (!scripting) await ctx.app.settings.set("main.scripting.enabled", scripting);
        },
    };
}
