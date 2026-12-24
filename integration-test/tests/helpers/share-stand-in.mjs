// Stands in for another computer in the running app (US-2596). Every `fs` and `original-fs` call in main and in the windows whose path holds
// the reserved address is recorded and never passed on, so nothing is contacted, also not by code that has no check.
// The native file and message dialogs of main are replaced too: they are recorded and answered without opening.
// The `fs` stand-in stays for the life of the test app: it touches only the reserved address, and a page or a queued call
// that outlives its test must not reach the real network stack. The dialogs are restored after each test.
import { inMain } from "./main-script.mjs";

export const HOST = "192.0.2.1";

// Runs in main and in each window. `mapped` = { "\\\\192.0.2.1\\share": folder, ... }: paths under a name read from a local
// folder, and `realpath` answers with the first name, as it does for two names of one share.
// Electron's `fs` without the asar patch; main's path watch resolves its targets with it.
const ORIGINAL_FS = (moduleExpression) => `${moduleExpression}.createRequire(process.execPath)("original-fs")`;
const MAIN_FS = 'process.getBuiltinModule("node:fs")';
const MAIN_ORIGINAL_FS = ORIGINAL_FS('process.getBuiltinModule("node:module")');
const WINDOW_FS = 'require("fs")';
const WINDOW_ORIGINAL_FS = ORIGINAL_FS('require("module")');

const INSTALL = (fsExpression, originalExpression) => `if (!globalThis.__us2596) {
    const HOST = ${JSON.stringify(HOST)};
    const nodeFs = ${fsExpression};
    const state = { calls: [], mapped: {}, restore: [], dialogResult: null };
    const textOf = (value) => typeof value === "string" ? value
        : value && typeof value.href === "string" ? value.href
        : value && value.constructor && value.constructor.name === "Buffer" ? value.toString() : "";
    const TWO_PATHS = /^(rename|copyFile|cp|link|symlink)/;
    const hit = (name, args) => {
        const paths = TWO_PATHS.test(name) ? [textOf(args[0]), textOf(args[1])] : [textOf(args[0])];
        return paths.find((value) => value.includes(HOST)) ?? null;
    };
    const missing = (name, value) => Object.assign(new Error("ENOENT: us2596 stand-in, " + name + " '" + value + "'"),
        { code: "ENOENT", errno: -4058, syscall: name, path: value });
    const locate = (value) => {
        const native = value.replace(/\\//g, "\\\\");
        for (const [name, folder] of Object.entries(state.mapped)) {
            const rest = native.slice(name.length);
            if (native.toLowerCase().startsWith(name.toLowerCase()) && (!rest || rest.startsWith("\\\\"))) {
                return { local: folder + rest, canonical: Object.keys(state.mapped)[0] + rest.replace(/\\\\$/, "") };
            }
        }
        return null;
    };
    const READS = new Set(["stat", "lstat", "readdir", "readFile"]);
    const wrap = (target, name, style) => {
        const original = target[name];
        if (typeof original !== "function" || original.us2596 || /^[A-Z_]/.test(name)) return;
        const standIn = function (...args) {
            const value = hit(name, args);
            if (value === null) return original.apply(this, args);
            state.calls.push({ name: style + "." + name, path: value });
            const found = locate(value);
            const callback = typeof args[args.length - 1] === "function" ? args[args.length - 1] : null;
            const base = name.replace(/Sync$/, "");
            if (found && READS.has(base)) return original.call(this, found.local, ...args.slice(1));
            if (found && style === "promises" && name === "realpath") {
                return original.call(this, found.local).then(() => found.canonical);
            }
            if (name === "existsSync") return false;
            if (name === "watchFile" || name === "unwatchFile") return undefined;
            const error = missing(name, value);
            if (style === "promises") return Promise.reject(error);
            if (callback) { setTimeout(callback, 0, name === "exists" ? false : error); return undefined; }
            throw error;
        };
        for (const key of Reflect.ownKeys(original)) {
            if (["length", "name", "prototype", "arguments", "caller"].includes(key)) continue;
            Object.defineProperty(standIn, key, Object.getOwnPropertyDescriptor(original, key));
        }
        standIn.us2596 = true;
        target[name] = standIn;
        if ((name === "realpath" || name === "realpathSync") && typeof original.native === "function") {
            wrap(standIn, "native", style);
        }
    };
    for (const module of [nodeFs, ${originalExpression}]) {
        for (const name of Object.keys(module)) if (name !== "promises") wrap(module, name, "fs");
        for (const name of Object.keys(module.promises)) wrap(module.promises, name, "promises");
    }
    globalThis.__us2596 = state;
}`;

const DIALOGS = `{
    const state = globalThis.__us2596;
    for (const name of ["showOpenDialog", "showSaveDialog", "showMessageBox"]) {
        if (electron.dialog[name].us2596) continue;
        const original = electron.dialog[name];
        const standIn = async (...args) => {
            const options = args[args.length - 1];
            state.calls.push({ name: "dialog." + name, path: String(options?.defaultPath ?? options?.detail ?? "") });
            if (name === "showMessageBox") return { response: 1 };
            if (name === "showSaveDialog") return { canceled: true, filePath: "" };
            return state.dialogResult
                ? { canceled: false, filePaths: [state.dialogResult] } : { canceled: true, filePaths: [] };
        };
        standIn.us2596 = true;
        electron.dialog[name] = standIn;
        state.restore.push(() => { electron.dialog[name] = original; });
    }
}`;

const RESTORE_DIALOGS = `if (globalThis.__us2596) {
    for (const undo of globalThis.__us2596.restore.splice(0).reverse()) undo();
    globalThis.__us2596.dialogResult = null;
    globalThis.__us2596.mapped = {};
}`;

const inWindows = (ctx, code) => inMain(ctx, `const values = [];
    for (const window of electron.BrowserWindow.getAllWindows()) {
        values.push(await window.webContents.executeJavaScript(${JSON.stringify(code)}));
    }
    return values;`);

/** Fails unless each process records a probe on the reserved address and does not pass it on. */
async function selfCheck(ctx) {
    const probe = (fsExpression, originalExpression) => `(async () => {
        const fs = ${fsExpression};
        const originalFs = ${originalExpression};
        const target = ${JSON.stringify(`\\\\${HOST}\\self-check`)};
        const before = globalThis.__us2596.calls.length;
        const messages = [];
        try { await fs.promises.realpath(target); } catch (error) { messages.push(error.message); }
        try { fs.statSync(target); } catch (error) { messages.push(error.message); }
        await new Promise((resolve) => originalFs.realpath.native(target, (error) => {
            messages.push(error?.message ?? "passed on");
            resolve();
        }));
        return { stopped: messages.filter((message) => message.includes("us2596 stand-in")).length,
            recorded: globalThis.__us2596.calls.length - before };
    })()`;
    const main = await inMain(ctx, `const result = await ${probe(MAIN_FS, MAIN_ORIGINAL_FS)};
        await electron.dialog.showSaveDialog({ defaultPath: "self-check" });
        result.dialogs = ["showOpenDialog", "showSaveDialog", "showMessageBox"].every((name) => electron.dialog[name].us2596 === true);
        return result;`);
    ctx.expect(main).toEqual({ stopped: 3, recorded: 3, dialogs: true });
    const windows = await inWindows(ctx, probe(WINDOW_FS, WINDOW_ORIGINAL_FS));
    ctx.expect(windows.length > 0).toBe(true);
    for (const result of windows) ctx.expect(result).toEqual({ stopped: 3, recorded: 3 });
}

/**
 * Install, prove, run `body` with the stand-in's controls. `cleanUp` runs before the dialogs are restored: it closes
 * the pages of the test.
 */
export async function withShareStandIn(ctx, body, { mapped = {}, cleanUp } = {}) {
    const scripting = await ctx.app.settings.get("main.scripting.enabled");
    const forget = async () => {
        await inMain(ctx, "globalThis.__us2596.calls.length = 0; return true;");
        await inWindows(ctx, "globalThis.__us2596.calls.length = 0; true");
    };
    try {
        await inMain(ctx, `${INSTALL(MAIN_FS, MAIN_ORIGINAL_FS)}
            globalThis.__us2596.mapped = ${JSON.stringify(mapped)};\n${DIALOGS}\nreturn true;`);
        await inWindows(ctx, `${INSTALL(WINDOW_FS, WINDOW_ORIGINAL_FS)}\ntrue`);
        await selfCheck(ctx);
        await forget();
        await body({
            /** Every recorded call, as "process function path". */
            async calls() {
                const main = await inMain(ctx, "return globalThis.__us2596.calls;");
                const windows = await inWindows(ctx, "globalThis.__us2596.calls");
                return [
                    ...main.map((call) => `main ${call.name} ${call.path}`),
                    ...windows.flat().map((call) => `window ${call.name} ${call.path}`),
                ];
            },
            forget,
            /** The folder or file that the next file dialogs answer with. */
            answerDialog: (value) => inMain(ctx, `globalThis.__us2596.dialogResult = ${JSON.stringify(value)}; return true;`),
        });
    } finally {
        await cleanUp?.();
        await inMain(ctx, `${RESTORE_DIALOGS}\nreturn true;`);
        if (!scripting) await ctx.app.settings.set("main.scripting.enabled", scripting);
    }
}
