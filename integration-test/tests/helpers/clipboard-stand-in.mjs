import { inMain } from "./main-script.mjs";

// An in-memory clipboard in the main process of the test app, so that a test of clipboard code never touches the real
// one. Its made-up content is put together from pieces in main, so a test can tell from the log whether content got there.

const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';

const MADE_UP = `
const word = (name) => ["made-up", "clip", name].join("-");
const rich = {
    "text/plain": word("text"),
    "text/html": "<p>" + word("html") + "</p>",
    "image/png": word("png"),
    ${JSON.stringify(EXCLUDE_TYPE)}: "1",
};
const files = [word("a.txt"), word("b.txt")].map((name) => "C:\\\\" + name);
`;

/** Replaces the clipboard of main and the file and format access of `clipboard.mjs`. Throws unless all of it is replaced. */
export function installClipboardStandIn(ctx) {
    return inMain(ctx, `
        const names = ["read", "readText", "write", "writeText", "clear"];
        let standIn = globalThis.__clipboardStandIn;
        if (!standIn) {
            standIn = { originals: {}, fakes: {}, data: {}, files: null, unreadable: false, writes: 0, last: null };
            const put = (data, files = null) => Object.assign(standIn, { data, files, unreadable: false });
            const wrote = async (data) => {
                put(data);
                standIn.writes += 1;
                standIn.last = { types: Object.keys(data), text: await data["text/plain"]?.text() ?? "" };
            };
            standIn.put = put;
            standIn.fakes = {
                async read() {
                    const data = standIn.data;
                    const types = Object.keys(data);
                    if (standIn.unreadable || !types.length) return [];
                    return [{ types, getType: async (type) => data[type] }];
                },
                async readText() { return await standIn.data["text/plain"]?.text() ?? ""; },
                async write(items) {
                    const data = {};
                    for (const type of items[0].types) data[type] = await items[0].getType(type);
                    await wrote(data);
                },
                async writeText(text) { await wrote({ "text/plain": new Blob([text], { type: "text/plain" }) }); },
                async clear() { put({}); standIn.writes += 1; },
            };
            standIn.native = {
                async hasFormats() { return standIn.unreadable || Boolean(standIn.files) || Object.keys(standIn.data).length > 0; },
                async readFiles() { return standIn.files ?? { paths: [], dropEffect: "none" }; },
                async writeFiles(paths, cut) {
                    put({}, paths.length ? { paths: [...paths], dropEffect: cut ? "cut" : "copy" } : null);
                    standIn.writes += 1;
                },
            };
            for (const name of names) standIn.originals[name] = electron.clipboard[name];
            globalThis.__clipboardStandIn = standIn;
        }
        for (const name of names) {
            try { electron.clipboard[name] = standIn.fakes[name]; } catch {}
        }
        globalThis.__uiClipboardNative = standIn.native;
        const missed = names.filter((name) => electron.clipboard[name] !== standIn.fakes[name]);
        if (missed.length || globalThis.__uiClipboardNative !== standIn.native) {
            throw new Error("The clipboard stand-in is not in place: " + missed.join(", "));
        }
        return true;
    `);
}

/** `kind`: "rich" (text, HTML, PNG bytes and the "do not record" type), "empty", "files" (a cut) or "unreadable". */
export function setStandIn(ctx, kind) {
    return inMain(ctx, `
        ${MADE_UP}
        const standIn = globalThis.__clipboardStandIn;
        const kind = ${JSON.stringify(kind)};
        const data = kind === "rich"
            ? Object.fromEntries(Object.entries(rich).map(([type, value]) => [type, new Blob([value], { type })]))
            : {};
        standIn.put(data, kind === "files" ? { paths: files, dropEffect: "cut" } : null);
        standIn.unreadable = kind === "unreadable";
        standIn.writes = 0;
        standIn.last = null;
        return true;
    `);
}

/** Booleans and counts only. */
export function standInState(ctx) {
    return inMain(ctx, `
        ${MADE_UP}
        const standIn = globalThis.__clipboardStandIn;
        const types = Object.keys(standIn.data);
        let isRich = !standIn.files && types.length === Object.keys(rich).length;
        for (const [type, value] of Object.entries(rich)) isRich = isRich && await standIn.data[type]?.text() === value;
        return {
            rich: isRich,
            empty: !standIn.files && !types.length,
            files: standIn.files?.dropEffect === "cut" && JSON.stringify(standIn.files.paths) === JSON.stringify(files),
            writes: standIn.writes,
        };
    `);
}

/** `{ types, text }` of the last text or item write, or null. The text is logged: made-up content only. */
export function lastWrite(ctx) {
    return inMain(ctx, "return globalThis.__clipboardStandIn.last;");
}

export function removeClipboardStandIn(ctx) {
    return inMain(ctx, `
        const standIn = globalThis.__clipboardStandIn;
        if (!standIn) return false;
        Object.assign(electron.clipboard, standIn.originals);
        // A save that was made of stand-in content must never be written to the real clipboard.
        delete globalThis.__uiClipboard;
        delete globalThis.__uiClipboardNative;
        delete globalThis.__clipboardStandIn;
        return true;
    `);
}
