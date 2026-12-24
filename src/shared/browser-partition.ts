/** Compute the Electron session partition string for a browser page. */
export function getPartitionString(
    profileName: string,
    isIncognito: boolean,
    incognitoId?: string,
    isTor?: boolean,
    torId?: string,
): string {
    if (isTor) {
        return `browser-tor-${torId || crypto.randomUUID()}`;
    }
    if (isIncognito) {
        return `browser-incognito-${incognitoId || crypto.randomUUID()}`;
    }
    return `persist:browser-${profileName || "default"}`;
}

const PROFILE_PREFIX = "persist:browser-";

export type BrowserPartition =
    | { kind: "profile"; profileName: string }
    | { kind: "incognito" }
    | { kind: "tor" };

/** What a partition string made by `getPartitionString` is; undefined for every other string. */
export function parseBrowserPartition(partition: unknown): BrowserPartition | undefined {
    if (typeof partition !== "string") return undefined;
    const priv = /^browser-(incognito|tor)-[0-9a-f-]+$/.exec(partition);
    if (priv) return { kind: priv[1] as "incognito" | "tor" };
    if (partition.startsWith(PROFILE_PREFIX) && partition.length > PROFILE_PREFIX.length) {
        return { kind: "profile", profileName: partition.slice(PROFILE_PREFIX.length) };
    }
    return undefined;
}

const ESCAPED = new Set(' "#%:<>?[]{|}^`\\');

/**
 * The profile's key in the permission file: the name as Electron writes it in the session's folder name
 * (`Partitions/browser-<key>`). Undefined when the name cannot be one folder (it holds a `/`).
 */
export function profileStorageKey(name: string): string | undefined {
    let key = "";
    const put = (byte: number): void => {
        const char = String.fromCharCode(byte);
        key += byte < 0x20 || byte >= 0x7f || ESCAPED.has(char)
            ? `%${byte.toString(16).toUpperCase().padStart(2, "0")}` : char;
    };
    // By code point, not TextEncoder: Electron keeps a lone surrogate as its own three bytes.
    for (const char of name || "default") {
        const code = char.codePointAt(0) as number;
        if (code < 0x80) put(code >= 0x41 && code <= 0x5a ? code + 32 : code);
        else if (code < 0x800) { put(0xc0 | (code >> 6)); put(0x80 | (code & 63)); }
        else if (code < 0x10000) { put(0xe0 | (code >> 12)); put(0x80 | ((code >> 6) & 63)); put(0x80 | (code & 63)); }
        else {
            put(0xf0 | (code >> 18)); put(0x80 | ((code >> 12) & 63));
            put(0x80 | ((code >> 6) & 63)); put(0x80 | (code & 63));
        }
    }
    return /^[^/]+\/?$/.test(key) ? key.replace(/\/$/, "") : undefined;
}

/** True when the two names' sessions use one folder on disk. "" is the built-in default profile. */
export function sameProfileStorage(a: string, b: string): boolean {
    return (profileStorageKey(a) ?? a.toLowerCase()) === (profileStorageKey(b) ?? b.toLowerCase());
}
