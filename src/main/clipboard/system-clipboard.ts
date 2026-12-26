import { clipboard, ClipboardItem } from "electron";

/** Clipboard histories and monitors, ours included, leave a copy with this format alone. */
const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';

async function writeItem(data: Record<string, Blob>, isPrivate: boolean): Promise<void> {
    await clipboard.write([new ClipboardItem(isPrivate ? { ...data, [EXCLUDE_TYPE]: new Blob(["1"]) } : data)]);
}

export async function writeClipboardText(text: string, isPrivate = false): Promise<void> {
    if (!isPrivate) return clipboard.writeText(text);
    await writeItem({ "text/plain": new Blob([text], { type: "text/plain" }) }, true);
}

/** Write rich text: apps that paste HTML (Word, Teams, Excel) take the markup, others the plain text. */
export async function writeClipboardHtml(html: string, text: string, isPrivate = false): Promise<void> {
    await writeItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
    }, isPrivate);
}

export async function readClipboardText(): Promise<string> {
    return clipboard.readText();
}

export async function writeClipboardPng(bytes: Uint8Array, isPrivate = false): Promise<void> {
    await writeItem({ "image/png": new Blob([new Uint8Array(bytes)], { type: "image/png" }) }, isPrivate);
}
