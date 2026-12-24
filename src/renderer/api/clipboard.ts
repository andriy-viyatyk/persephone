import { api } from "../../ipc/renderer/api";

/**
 * Copy text to the OS clipboard through Electron's native clipboard.
 *
 * Deliberately NOT `navigator.clipboard.writeText`. Chromium stamps every
 * Web-API clipboard write with the registered `CanIncludeInClipboardHistory`
 * format set to 0 — "do not put this in clipboard history" — which Windows
 * clipboard-history tools honour. Persephone's own tracker no
 * longer drops those, because the watcher exempts copies our own process owns
 *, but every other history tool on the machine still does.
 * Electron's native write sets no such format and,
 * unlike the Web API, does not require document focus, which removes a class of
 * "Document is not focused" copy failures.
 *
 * Main keeps a copy from a private or session-only page out of clipboard histories; `sessionOnly` is for a caller
 * that knows its source better than "the page in front".
 */
export function toClipboard(text: string, options?: { sessionOnly?: boolean }): void {
    void api.clipboardWriteText(text, options?.sessionOnly).catch((error: unknown) => console.error("Failed to copy text:", error));
}

/** Copy rich content through the same native clipboard: HTML for apps that paste it, `text` for the rest. */
export function htmlToClipboard(html: string, text: string): Promise<void> {
    return api.clipboardWriteHtml(html, text);
}
