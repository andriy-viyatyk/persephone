import type { CatalogErrorCode } from "./catalog-error";

export interface CatalogSource {
    readonly url: string;
    readonly branch: string;
}

export interface CatalogSourceInput extends CatalogSource {
    readonly name?: string;
}

export interface CatalogSourceRecord extends CatalogSource {
    readonly key: string;
    readonly name?: string;
    readonly enabled: boolean;
}

export interface CatalogSourceEntry {
    key: string;
    url: string;
    branch: string;
    isDefault: boolean;
    name?: string;
    enabled: boolean;
    displayName: string;
    lastRefreshedAt?: string;
    lastError?: { at: string; code: CatalogErrorCode; message: string };
}

export type AddCatalogSourceResult =
    | { ok: true; source: CatalogSourceEntry }
    | { ok: false; code: CatalogErrorCode; message: string };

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

const CATALOG_SOURCE_KEY = /^[a-f0-9]{16}$/;

/** A catalog source key as produced by `catalogSourceKey` (main): 16 lowercase hex characters. */
export function isCatalogSourceKey(value: unknown): boolean {
    return typeof value === "string" && CATALOG_SOURCE_KEY.test(value);
}

export function assertCatalogSourceKey(value: unknown): void {
    if (!isCatalogSourceKey(value)) throw new TypeError("Invalid catalog source key.");
}

/** Return the user label or a readable repository/branch label. */
export function catalogSourceDisplayName(source: CatalogSource, name?: string): string {
    if (name !== undefined) return name;
    const repository = repositoryParts(source.url);
    const host = hostName(source.url);
    const label = repository.length >= 2
        ? repository.slice(-2).join("/")
        : repository.length === 1 ? `${host}/${repository[0]}` : `${host}/repository`;
    return source.branch === "main" ? label : `${label} · ${source.branch}`;
}

/**
 * The repository's web page for a normalized source URL: an HTTPS remote without its `.git`
 * suffix, or an SSH remote mapped to HTTPS on the same host. Undefined when no path is left.
 */
export function catalogSourceWebUrl(source: CatalogSource): string | undefined {
    if (/^https:\/\//i.test(source.url)) return source.url.replace(/\.git$/i, "");
    const parts = repositoryParts(source.url);
    if (!parts.length) return undefined;
    const host = hostName(source.url);
    const authority = host.includes(":") ? `[${host}]` : host;
    return `https://${authority}/${parts.map((part) => encodeURIComponent(part)).join("/")}`;
}

/** Validate the optional name used when registering a source. */
export function normalizeCatalogSourceInput(value: unknown): CatalogSourceInput {
    const source = normalizeCatalogSource(value);
    if (!isRecord(value)) throw new TypeError("Catalog source input is invalid.");
    const rawName = value.name;
    if (rawName === undefined) return source;
    if (typeof rawName !== "string" || !rawName.trim() || rawName !== rawName.trim()) {
        throw new TypeError("Catalog source name must be a nonempty trimmed string.");
    }
    return { ...source, name: rawName };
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
    if (!authority || authority.endsWith(":")) return undefined;
    if (authority.includes("@")) {
        const firstAt = authority.indexOf("@");
        if (firstAt !== authority.lastIndexOf("@")) return undefined;
        const userInfo = authority.slice(0, firstAt);
        if (!userInfo || userInfo.includes(":")) return undefined;
        let username: string;
        try { username = decodeURIComponent(userInfo); } catch { return undefined; }
        if (!/^[A-Za-z0-9._~-]+$/.test(username)) return undefined;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return undefined;
    }
    if (url.protocol !== "https:" || !url.hostname || url.password || url.search || url.hash) return undefined;
    if (!isSafeHost(url.hostname)) return undefined;
    if (!isSafeAbsolutePath(url.pathname, true)) return undefined;
    const path = url.pathname.replace(/\/+$/, "");
    const port = url.port && url.port !== "443" ? `:${url.port}` : "";
    url.username = "";
    return `https://${url.hostname.toLowerCase()}${port}${path}`;
}

function repositoryParts(value: string): string[] {
    const scp = value.includes("://") ? null : /^(?:[^@/:]+@)?(?:\[[^\]]+\]|[^:/]+):(.+)$/.exec(value);
    let pathname = scp?.[1];
    if (!pathname) {
        try { pathname = new URL(value).pathname; } catch { pathname = value; }
    }
    const parts = pathname.split("/").filter(Boolean).map((part) => decodeURIComponentSafe(part));
    if (parts.length) parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/i, "");
    return parts.filter(Boolean);
}

function decodeURIComponentSafe(value: string): string {
    try { return decodeURIComponent(value); } catch { return value; }
}

function hostName(value: string): string {
    try { return new URL(value).hostname; }
    catch {
        const scp = /^(?:[^@/:]+@)?(?:\[([^\]]+)\]|([^:/]+)):.+$/.exec(value);
        return (scp?.[1] ?? scp?.[2] ?? value.split(":")[0] ?? value).toLowerCase();
    }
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
