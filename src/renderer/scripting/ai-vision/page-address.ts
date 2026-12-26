const MAX_ADDRESS = 80;
const MAX_HOST = 48;

/** One token: no space, quote, control or non-ASCII character, whatever the URL parser let through. */
const oneToken = (text: string): string => text.replace(/[^\x21-\x7e]|"/gu, (char) => encodeURIComponent(char));

/** Cut in the middle, so two pages that differ at the end of a long path still differ. */
function cutMiddle(text: string): string {
    if (text.length <= MAX_ADDRESS) return text;
    const head = Math.ceil((MAX_ADDRESS - 1) * 0.6);
    return `${text.slice(0, head)}…${text.slice(head - (MAX_ADDRESS - 1))}`;
}

/** Host and path of a browser tab's URL for a listing line; query and fragment can carry tokens and are left out. */
export function shortPageAddress(url: string | undefined): string | undefined {
    if (!url) return undefined;
    let parsed: URL;
    try { parsed = new URL(url); } catch { return undefined; }
    const { protocol } = parsed;
    const host = oneToken(parsed.host);
    const path = oneToken(parsed.pathname);
    if (protocol === "http:" || protocol === "https:") {
        // A long host keeps its end, the registrable domain.
        return cutMiddle((host.length > MAX_HOST ? `…${host.slice(1 - MAX_HOST)}` : host) + path);
    }
    if (protocol === "file:") return cutMiddle(`file:${host ? `//${host}` : ""}${path}`);
    if (protocol === "about:") return cutMiddle(`about:${path}`);
    return protocol === "chrome-error:" ? undefined : protocol;
}
