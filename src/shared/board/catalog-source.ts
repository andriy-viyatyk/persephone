export interface CatalogSource {
    readonly url: string;
    readonly branch: string;
}

export const DEFAULT_CATALOG_SOURCE: CatalogSource = Object.freeze({
    url: "https://github.com/andriy-viyatyk/persephone-boards",
    branch: "main",
});

const INVALID_REF_PUNCTUATION = /[~^:?*\\[]/;

/** Return a validated source with its URL normalized, or undefined when invalid. */
export function parseCatalogSource(value: unknown): CatalogSource | undefined {
    if (!isRecord(value) || typeof value.url !== "string" || typeof value.branch !== "string") return undefined;
    const url = normalizeCatalogUrl(value.url);
    if (!url || !isValidCatalogBranch(value.branch)) return undefined;
    return { url, branch: value.branch };
}

/** Normalize a source or throw a descriptive error when its URL or branch is invalid. */
export function normalizeCatalogSource(value: unknown): CatalogSource {
    const source = parseCatalogSource(value);
    if (!source) throw new TypeError("Catalog source must use a safe HTTPS or SSH URL and a valid Git branch.");
    return source;
}

/** Stable serialization for source identity; hashing belongs to the main-process registry. */
export function catalogSourceIdentity(value: unknown): string {
    const source = normalizeCatalogSource(value);
    return JSON.stringify([source.url, source.branch]);
}

/** Check the restrictions Git applies to a branch ref, including option-like names. */
export function isValidCatalogBranch(branch: string): boolean {
    if (!branch || branch.startsWith("-") || branch === "@" || branch === "HEAD") return false;
    if (branch.startsWith("/") || branch.endsWith("/") || branch.endsWith(".") || branch.includes("//")) return false;
    if (branch.includes("..") || branch.includes("@{") || hasWhitespaceOrControl(branch) || INVALID_REF_PUNCTUATION.test(branch)) return false;
    return branch.split("/").every((part) => part.length > 0
        && !part.startsWith(".")
        && !part.endsWith(".")
        && !part.toLowerCase().endsWith(".lock"));
}

function normalizeCatalogUrl(value: string): string | undefined {
    if (!value || value.startsWith("-") || hasWhitespaceOrControl(value) || value.includes("\\")) return undefined;
    if (/^https:\/\//i.test(value)) return normalizeHttpsUrl(value);
    if (/^ssh:\/\//i.test(value)) return normalizeSshUrl(value);
    if (value.startsWith("//") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return undefined;
    return normalizeScpUrl(value);
}

function normalizeHttpsUrl(value: string): string | undefined {
    if (/[?#]/.test(value)) return undefined;
    const authority = /^https:\/\/([^/]+)/i.exec(value)?.[1];
    if (!authority || authority.endsWith(":") || authority.includes("@")) return undefined;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return undefined;
    }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) return undefined;
    if (!isSafeHost(url.hostname)) return undefined;
    if (!isSafeAbsolutePath(url.pathname, true)) return undefined;
    const path = url.pathname.replace(/\/+$/, "");
    const port = url.port && url.port !== "443" ? `:${url.port}` : "";
    return `https://${url.hostname.toLowerCase()}${port}${path}`;
}

function normalizeSshUrl(value: string): string | undefined {
    if (/[?#]/.test(value)) return undefined;
    const rawAuthority = /^ssh:\/\/([^/]+)/i.exec(value)?.[1];
    if (!rawAuthority || rawAuthority.endsWith(":")) return undefined;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return undefined;
    }
    if (url.protocol !== "ssh:" || !url.hostname || url.password || url.search || url.hash) return undefined;
    if (!isSafeHost(url.hostname) || !isSafeAbsolutePath(url.pathname, true)) return undefined;
    const username = url.username;
    const userInfo = rawAuthority.includes("@") ? rawAuthority.slice(0, rawAuthority.lastIndexOf("@")) : "";
    if (userInfo.includes(":") || username && !isSafeSshUser(username) || rawAuthority.includes("@") && !username) return undefined;
    if (url.port === "0") return undefined;
    const port = url.port && url.port !== "22" ? `:${url.port}` : "";
    const authority = `${username ? `${username}@` : ""}${url.hostname.toLowerCase()}${port}`;
    return `ssh://${authority}${url.pathname.replace(/\/+$/, "")}`;
}

function normalizeScpUrl(value: string): string | undefined {
    const match = /^(?:([^@/:]+)@)?(\[[0-9A-Fa-f:.]+\]|[^:/\\]+):(.+)$/.exec(value);
    if (!match) return undefined;
    const [, username = "", rawHost, path] = match;
    if (username && !isSafeSshUser(username)) return undefined;
    const host = rawHost.startsWith("[") ? rawHost.toLowerCase() : rawHost.toLowerCase();
    if (!isSafeHost(host) || !isSafeAbsoluteOrRelativePath(path)) return undefined;
    const userPrefix = username ? `${username}@` : "";
    if (path.startsWith("/")) return `ssh://${userPrefix}${host}${path.replace(/\/+$/, "")}`;
    return `${userPrefix}${host}:${path.replace(/\/+$/, "")}`;
}

function isSafeHost(host: string): boolean {
    if (!host || host.startsWith("-") || host.endsWith(".") || host.includes("..")) return false;
    if (host.toLowerCase() === "localhost" || host.toLowerCase().endsWith(".localhost")) return false;
    return /^[A-Za-z0-9.[\]:-]+$/.test(host);
}

function isSafeSshUser(username: string): boolean {
    return /^[A-Za-z0-9._-]+$/.test(username);
}

function isSafeAbsolutePath(path: string, requireRepository: boolean): boolean {
    if (!path.startsWith("/")) return false;
    const segments = path.slice(1).split("/");
    if (segments[segments.length - 1] === "") segments.pop();
    if (requireRepository && segments.length === 0) return false;
    return segments.every(isSafePathSegment);
}

function isSafeAbsoluteOrRelativePath(path: string): boolean {
    const segments = path.split("/");
    if (segments[segments.length - 1] === "") segments.pop();
    return segments.length > 0 && segments.every(isSafePathSegment);
}

function isSafePathSegment(segment: string): boolean {
    if (!segment || segment === "." || segment === ".." || segment.includes(":") || hasWhitespaceOrControl(segment)) {
        return false;
    }
    try {
        const decoded = decodeURIComponent(segment);
        return decoded !== "." && decoded !== ".." && !/[ /\\:]/.test(decoded) && !hasWhitespaceOrControl(decoded);
    } catch {
        return false;
    }
}

function hasWhitespaceOrControl(value: string): boolean {
    return Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return character.trim().length === 0 || code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
