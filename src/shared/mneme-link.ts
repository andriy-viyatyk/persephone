/**
 * The three texts that name a Mneme document, here `root/C# notes.md`. This module is the only place that encodes and
 * the only one that decodes. It imports nothing.
 *
 * - address `root/C# notes.md`: what the Mneme MCP tools, `MnemeProvider`'s config and tree categories take.
 * - link `mneme://root/C%23%20notes.md`: what everything else in the app holds. Every text that starts with
 *   `mneme://` is a link, except the next one.
 * - resource URI `mneme://root/C# notes.md`: the server's own form, only at the MCP boundary.
 *
 * Distinct from `mneme-folder://` (`renderer/content/mneme-folder-link.ts`), which opens the editor for a root.
 */

export const MNEME_PREFIX = "mneme://";

// Only what would break a link or Markdown; letters of every language stay readable.
// eslint-disable-next-line no-control-regex
const ENCODED = /[\x00-\x20\x7f%#?()[\]<>"\\`]/g;
// One complete UTF-8 sequence; a `%` that starts none stays a `%`.
const SEQUENCE = /%[0-7][0-9a-f]|%[cd][0-9a-f]%[89ab][0-9a-f]|%e[0-9a-f](?:%[89ab][0-9a-f]){2}|%f[0-4](?:%[89ab][0-9a-f]){3}/gi;

export function isMnemeLink(text: string | undefined): text is string {
    return !!text && /^mneme:\/\//i.test(text);
}

/** Address `{root}/{path}` to link. */
export function toMnemeHref(address: string): string {
    return MNEME_PREFIX + address.replace(ENCODED,
        (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

export function decodeMnemeText(text: string): string {
    return text.replace(SEQUENCE, (sequence) => {
        try {
            return decodeURIComponent(sequence);
        } catch {
            return sequence;
        }
    });
}

/** Link to address and fragment. The argument is a link, never an address. */
export function toMnemeAddress(link: string): { address: string; fragment?: string } {
    const body = link.slice(MNEME_PREFIX.length);
    const hash = body.indexOf("#");
    if (hash < 0) return { address: decodeMnemeText(body) };
    return {
        address: decodeMnemeText(body.slice(0, hash)),
        fragment: decodeMnemeText(body.slice(hash + 1)) || undefined,
    };
}

/** The address of a `mneme://` link, or undefined for any other text. */
export function mnemeDocumentPath(link: string | undefined): string | undefined {
    return isMnemeLink(link) ? toMnemeAddress(link).address : undefined;
}

/** The server's resource URI (raw, not a link) and back. */
export function mnemeResourceUri(address: string): string {
    return MNEME_PREFIX + address;
}

export function mnemeResourceAddress(uri: string): string {
    return uri.slice(MNEME_PREFIX.length);
}
