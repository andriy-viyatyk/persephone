/**
 * The one rule for the request that follows an HTTP redirect. Every hand-written redirect
 * follower that forwards caller headers uses it.
 */

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** Never sent to an origin other than the one the caller addressed. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** Describe a body, so they go away with it. */
const BODY_HEADERS = [
    "content-encoding", "content-language", "content-length", "content-location",
    "content-type", "origin", "transfer-encoding",
];

export interface RedirectHop {
    url: string;
    method: string;
    headers: Record<string, string>;
    /** True when the method changed to GET: send no body. */
    dropBody: boolean;
}

export function isRedirectStatus(status: number): boolean {
    return REDIRECT_STATUSES.has(status);
}

/** Throws when `location` is not an http(s) URL. The messages carry no URL: it may hold a token. */
export function redirectHop(
    current: { url: string; method: string; headers: Readonly<Record<string, string>> },
    status: number,
    location: string,
): RedirectHop {
    const from = new URL(current.url);
    let to: URL;
    try {
        to = new URL(location, from);
    } catch {
        throw new Error("Redirect has an invalid Location header.");
    }
    if (to.protocol !== "http:" && to.protocol !== "https:") {
        throw new Error(`Redirect to an unsupported protocol "${to.protocol}" was refused.`);
    }

    const verb = current.method.toUpperCase();
    const dropBody = (status === 303 && verb !== "GET" && verb !== "HEAD")
        || ((status === 301 || status === 302) && verb === "POST");
    const crossOrigin = from.origin !== to.origin;

    const removed = new Set([
        "host",
        ...(crossOrigin ? CREDENTIAL_HEADERS : []),
        ...(dropBody ? BODY_HEADERS : []),
    ]);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(current.headers)) {
        const key = name.toLowerCase();
        if (removed.has(key)) continue;
        headers[name] = crossOrigin && key === "sec-fetch-site" ? "cross-site" : value;
    }

    return { url: to.href, method: dropBody ? "GET" : current.method, headers, dropBody };
}
