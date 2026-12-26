import path from "node:path";
import { fileURLToPath } from "node:url";
import { inMain } from "./main-script.mjs";

// How a test may use the system clipboard. The user's content is saved and written back inside the main process of the
// test app: main-script text holds none of it, and results are fixed words, never an error of a clipboard call.
// - `withUserClipboard` is the outermost wrapper: it also surrounds the test's cleanup, so history is off and a cut
//   has finished emptying the clipboard before the restore.
// - No `restartApp` inside: the saved content lives in the app.
// - Every test file that imports this also has `export { restoreClipboard as afterEach } from "<this file>";`.

const SNIP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../snip-tool/target/release/persephone-snip.exe");
const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';
let pending = false; // a saved clipboard may be waiting in the app

// What `electron.clipboard` cannot do. A stand-in replaces it; off Windows files are MIME types there.
const NATIVE = `const native = globalThis.__uiClipboardNative ?? (process.platform !== "win32" ? null : (() => {
    const { execFile } = process.getBuiltinModule("child_process");
    const path = process.getBuiltinModule("path");
    const snip = electron.app.isPackaged ? path.join(path.dirname(process.execPath), "persephone-snip.exe") : ${JSON.stringify(SNIP)};
    const run = (file, args, input) => new Promise((resolve, reject) => {
        execFile(file, args, { windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(stdout)).stdin.end(input);
    });
    return {
        async hasFormats() { // counts the formats; reads no content
            const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $d = [System.Windows.Forms.Clipboard]::GetDataObject(); "
                + "if ($d) { $d.GetFormats($false).Count } else { 0 }"]);
            return Number(out.trim()) > 0;
        },
        async readFiles() { return JSON.parse(await run(snip, ["clipboard-read"])); },
        async writeFiles(paths, cut) {
            await run(snip, ["clipboard-write", ...(cut ? ["--cut"] : [])], paths.map((p) => p + "\\r\\n").join(""));
        },
    };
})());`;

const SAVE = `
if (globalThis.__uiClipboard) return "held"; // nested or left over: never overwrite the first save
let stage = "files";
try {
    ${NATIVE}
    const files = native ? await native.readFiles() : { paths: [] };
    if (files.paths.length) { globalThis.__uiClipboard = { files }; return "saved"; }
    stage = "content";
    const data = {};
    for (const item of await electron.clipboard.read()) {
        for (const type of item.types) {
            try { data[type] = await item.getType(type); }
            catch (error) { if (["text/plain", "text/html", "image/png"].includes(type)) throw error; }
        }
    }
    const entries = Object.entries(data);
    if (!entries.length && native && await native.hasFormats()) return "failed: nothing on it can be read";
    globalThis.__uiClipboard = { entries };
    return "saved";
} catch { return "failed: " + stage; }
`;

const RESTORE = `
const saved = globalThis.__uiClipboard;
if (!saved) return "none";
try {
    if (saved.files) {
        ${NATIVE}
        await native.writeFiles(saved.files.paths, saved.files.dropEffect === "cut");
    } else if (!saved.entries.length) {
        await electron.clipboard.clear();
    } else {
        const write = (entries) => electron.clipboard.write([new electron.ClipboardItem({
            ...Object.fromEntries(entries),
            ${JSON.stringify(EXCLUDE_TYPE)}: new Blob(["1"]), // "do not record"
        })]);
        try { await write(saved.entries); }
        catch { await write(saved.entries.filter(([type]) => ["text/plain", "text/html", "image/png"].includes(type))); }
    }
} catch { return "failed"; }
delete globalThis.__uiClipboard;
return "restored";
`;

/** Returns true when this call saved and so must restore. Throws before anything is written when the save fails. */
export async function saveClipboard(ctx) {
    pending = true;
    const result = await inMain(ctx, SAVE);
    if (result.startsWith("failed")) throw new Error(`The clipboard was not saved (${result}); the test must not write it.`);
    return result === "saved";
}

/** Also the `afterEach` of every file that uses this helper: a timed-out test cannot run its own `finally`. */
export async function restoreClipboard(ctx) {
    if (!pending) return; // untouched tests of the module run no main script
    const result = await inMain(ctx, RESTORE);
    if (result === "failed") throw new Error("The clipboard could not be restored.");
    pending = false;
}

export async function withUserClipboard(ctx, run) {
    const saved = await saveClipboard(ctx);
    try { return await run(); } finally { if (saved) await restoreClipboard(ctx); }
}

/** Made-up text only: it is logged. */
export function writeClipboardText(ctx, text) {
    return inMain(ctx, `await electron.clipboard.writeText(${JSON.stringify(text)}); return true;`);
}

/** Answers yes or no; the content stays in the app. */
export function clipboardTextIs(ctx, text) {
    return inMain(ctx, `return (await electron.clipboard.readText()) === ${JSON.stringify(text)};`);
}
