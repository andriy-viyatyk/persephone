import type { IContentPipe, IPipeDescriptor } from "../api/types/io.pipe";
import type { ILinkData } from "../../shared/link-data";
import type { BoardNetworkPolicy } from "../../shared/board/board-grant";
import { buildArchivePath, isArchivePath, parseArchivePath } from "../core/utils/file-path";
import { isWindows, namesAnotherComputer, toForwardSlashPath } from "../../shared/platform";
import { looksLikeHttpCommand } from "../../shared/http-command/http-command";
import { TREE_CATEGORY_PREFIX } from "./tree-providers/tree-provider-link";

// Node's `url` module for `pathToFileURL` and `fileURLToPath` (correct drive-letter / percent
// encoding). `require` rather than `import` because Vite externalizes Node
// builtins into broken browser stubs when statically imported — same pattern
// as `path-utils.ts`. `file-path.ts` does not expose `pathToFileURL`.
const url = require("url");

/** Link data while a source path is resolved; the policy is never stored. */
export type SourceLinkData = ILinkData & { boardNetworkPolicy?: BoardNetworkPolicy };

// =============================================================================
// URL helpers
// =============================================================================

/** A `file:` URL as a native path (`\\host\share\...` for a host). A literal `#` or `?` stays part of the name. */
export function normalizeFileUrl(raw: string): string {
    let filePath: string;
    try {
        filePath = url.fileURLToPath(raw.replace(/#/g, "%23").replace(/\?/g, "%3F"));
    } catch {
        return cutFileUrlPrefix(raw); // forms that Node refuses
    }
    if (!isArchivePath(filePath)) return filePath;
    // Node turns every slash into a backslash; an archive entry is named with "/".
    const { archivePath, innerPath } = parseArchivePath(filePath);
    return buildArchivePath(archivePath, toForwardSlashPath(innerPath));
}

/** Strip the "file://" or "file:///" prefix by hand and decode the percent signs. */
function cutFileUrlPrefix(raw: string): string {
    let path = raw;
    if (/^file:\/\/\//i.test(path)) {
        if (isWindows) path = path.slice(8); // "file:///C:/..." → "C:/..."
        else path = path.slice(7); // Preserve the leading slash in POSIX paths.
    } else if (/^file:\/\//i.test(path)) {
        path = path.slice(7); // "file://C:/..." → "C:/..."
    }
    return decodeURIComponent(path);
}

export function isFileUrl(raw: string): boolean {
    return /^file:\/\//i.test(raw);
}

/** A `file:` URL that leads to another host or a share. Only an act of the user may read it. */
export function isRemoteFileUrl(raw: string): boolean {
    if (!isFileUrl(raw)) return false;
    try {
        return namesAnotherComputer(normalizeFileUrl(raw)); // Windows takes "//host" as a share too
    } catch {
        return false;
    }
}

/** A share, or a `file:` URL with a host: reading it leaves the machine over the direct connection. */
export function isRemoteSource(raw: string): boolean {
    return isRemoteFileUrl(raw) || namesAnotherComputer(raw);
}

/**
 * Convert a local file path to a `file://` URL, leaving values that already
 * carry a scheme (`http://`, `file://`, `data:`, …) untouched. A browser
 * expects a URL, so this is used when handing a local path to one
 * (OS-default via `shell.openExternal`, or the internal browser).
 */
export function toFileUrl(pathOrUrl: string): string {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pathOrUrl) || pathOrUrl.startsWith("data:")) {
        return pathOrUrl;
    }
    if (!isPlausibleFilePath(pathOrUrl)) return pathOrUrl;
    return url.pathToFileURL(pathOrUrl).href;
}

/**
 * Check if a string looks like a valid local file path.
 * Accepts absolute POSIX paths off Windows, plus Windows drive-letter and UNC paths.
 */
export function isPlausibleFilePath(path: string): boolean {
    if (!isWindows && path.startsWith("/")) return true;
    if (/^[A-Za-z]:[/\\]/.test(path)) return true;
    if (path.startsWith("\\\\")) return true;
    return false;
}

export function isHttpUrl(url: string): boolean {
    return url.startsWith("http://") || url.startsWith("https://");
}

export function isUrlOrCurl(href: string): boolean {
    const h = href.trimStart();
    return h.startsWith("http://") || h.startsWith("https://") || looksLikeHttpCommand(h);
}

/**
 * Split URL fragments; callers must keep bare Windows paths out because # is a legal filename
 * character.
 */
export function splitUrlFragment(href: string): { url: string; fragment?: string } {
    const hashIndex = href.indexOf("#");
    if (hashIndex < 0) return { url: href };
    const raw = href.slice(hashIndex + 1);
    let fragment: string;
    try {
        fragment = decodeURIComponent(raw);
    } catch {
        fragment = raw;
    }
    return { url: href.slice(0, hashIndex), fragment: fragment || undefined };
}

/** Keep built-in semantics: archives use the entry path; HTTP uses its raw last segment. */
export function effectivePathOf(url: string): string {
    if (isArchivePath(url)) return parseArchivePath(url).innerPath;
    if (isHttpUrl(url)) {
        try {
            const parsed = new URL(url);
            return parsed.pathname.split("/").pop() || "";
        } catch {
            return "";
        }
    }
    return url;
}

/** Board provider URLs encode the file path; the decoded filename feeds editor matching and tab title. */
export function urlPathFileName(url: string): string {
    try {
        return decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    } catch {
        return "";
    }
}

/** Placeholder source for virtual URLs that have no file-backed provider. */
export function virtualPipeDescriptor(url: string): IPipeDescriptor {
    return { provider: { type: "file", config: { path: url } }, transformers: [] };
}

/**
 * Whether a pipe is the {@link virtualPipeDescriptor} placeholder: a `file` provider holding an app URL
 * (`persephone-board://…`, `git-tree://…`) rather than a file. Such a page has no content source to show.
 * A real file path never contains `://` (`normalizeFileUrl` strips `file://`).
 */
export function isVirtualSourcePipe(pipe: IContentPipe): boolean {
    return pipe.provider.type === "file" && pipe.provider.sourceUrl.includes("://");
}

// =============================================================================
// Pipe descriptor resolution
// =============================================================================

/**
 * Resolve a URL to a pipe descriptor.
 *
 * Returns null for URLs that cannot be resolved to a pipe
 * (tree-category://, unrecognized formats).
 *
 * Handles: file paths, file:// URLs, archive paths (with "!"),
 * HTTP/HTTPS URLs.
 *
 * Note: "!" archive detection is only applied to file paths, not HTTP URLs,
 * because "!" is a valid character in HTTP URLs (query params, fragments).
 */
export function resolveUrlToPipeDescriptor(
    url: string,
    data?: ILinkData,
): IPipeDescriptor | null {
    // tree-category:// → no pipe
    if (url.startsWith(TREE_CATEGORY_PREFIX)) return null;

    // data: URL → DataUrlProvider
    if (url.startsWith("data:")) {
        return { provider: { type: "data", config: { url } }, transformers: [] };
    }

    // HTTP/HTTPS
    if (isHttpUrl(url)) {
        return resolveHttpPipeDescriptor(url, data);
    }

    // File path (normalize file:// URLs)
    return resolveFilePipeDescriptor(url);
}

function resolveFilePipeDescriptor(url: string): IPipeDescriptor | null {
    let filePath = url;
    if (isFileUrl(filePath)) {
        filePath = normalizeFileUrl(filePath);
    }
    if (!isPlausibleFilePath(filePath)) return null;

    if (isArchivePath(filePath)) {
        const { archivePath, innerPath } = parseArchivePath(filePath);
        return {
            provider: { type: "file", config: { path: archivePath } },
            transformers: [{ type: "archive", config: { archivePath, entryPath: innerPath } }],
        };
    }

    return {
        provider: { type: "file", config: { path: filePath } },
        transformers: [],
    };
}

function resolveHttpPipeDescriptor(url: string, data?: ILinkData): IPipeDescriptor {
    const httpConfig: Record<string, unknown> = { url };
    if (data?.method) httpConfig.method = data.method;
    if (data?.headers) httpConfig.headers = data.headers;
    if (data?.body) httpConfig.body = data.body;
    if (data?.sessionHandle !== undefined) httpConfig.sessionHandle = data.sessionHandle;
    const policy = (data as SourceLinkData | undefined)?.boardNetworkPolicy;
    if (policy) httpConfig.boardNetworkPolicy = policy;

    // No "!" archive detection for HTTP URLs — "!" is valid in HTTP URLs.
    // Archive-in-HTTP support deferred to future.
    return {
        provider: { type: "http", config: httpConfig },
        transformers: [],
    };
}
