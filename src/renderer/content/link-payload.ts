/**
 * Payload codec of `scheme://base64(JSON)` links.
 *
 * `btoa` accepts only characters up to U+00FF, so a path payload must go through this module. Saved
 * links are compared as strings, so every payload that could be written before keeps its exact bytes.
 */

// "." is not in the base64 alphabet, so the mark is never ambiguous.
const UTF8_MARK = "v1.";

function utf8Base64(json: string): string {
    let binary = "";
    for (const byte of new TextEncoder().encode(json)) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function needsUtf8(json: string): boolean {
    for (let i = 0; i < json.length; i++) {
        if (json.charCodeAt(i) > 0xff) return true;
    }
    return false;
}

/** Git, Mneme, board, toolset: the saved Latin-1 form while it can hold the text, else `v1.` UTF-8. */
export function encodePathPayload(value: unknown): string {
    const json = JSON.stringify(value);
    return needsUtf8(json) ? UTF8_MARK + utf8Base64(json) : btoa(json);
}

/** tree-category: always `v1.` UTF-8. */
export function encodeMarkedPayload(value: unknown): string {
    return UTF8_MARK + utf8Base64(JSON.stringify(value));
}

/** folder-editor: UTF-8 without a mark. */
export function encodeUtf8Payload(value: unknown): string {
    return utf8Base64(JSON.stringify(value));
}

/** `unmarked` says how this scheme wrote a payload without `v1.`. Throws on an invalid payload. */
export function decodeLinkPayload(payload: string, unmarked: "latin1" | "utf8"): unknown {
    const marked = payload.startsWith(UTF8_MARK);
    const binary = atob(marked ? payload.slice(UTF8_MARK.length) : payload);
    if (!marked && unmarked === "latin1") return JSON.parse(binary);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
