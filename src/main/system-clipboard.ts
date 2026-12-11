import { clipboard, ClipboardItem } from "electron";

export async function writeClipboardText(text: string): Promise<void> {
    await clipboard.writeText(text);
}

/** Write rich text: apps that paste HTML (Word, Teams, Excel) take the markup, others the plain text. */
export async function writeClipboardHtml(html: string, text: string): Promise<void> {
    await clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
    })]);
}

export async function readClipboardText(): Promise<string> {
    return clipboard.readText();
}

export async function writeClipboardPng(bytes: Uint8Array): Promise<void> {
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(bytes)], { type: "image/png" }) })]);
}
