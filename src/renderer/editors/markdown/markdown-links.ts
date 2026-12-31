import { schemeOf } from "../../content/scheme-registry";
import { resolveRelatedLink } from "../../core/utils/path-utils";
import { isWebImageUrl } from "../../../shared/browser-navigation-policy";
import { parseGuideUrl, resolveGuideHref } from "../../../shared/guides/guide-links";
import type { ResolveUrl } from "../../controls/kit-markdown";

// Content-origin policy: rendered Markdown that did not come from a local file must not make the
// app window load a `file:` or network-share resource. The kit's viewer keeps addresses only in
// `href` and `src`, and asks for each of them here.

/** "routed": content that came over Tor or a proxy; as "untrusted", and nothing from the web is loaded. */
export type MarkdownOrigin = "local" | "untrusted" | "routed";

/** Document addresses that name local content. A plain path (no scheme, or a drive letter) is local too. */
const LOCAL_DOCUMENT_SCHEMES = new Set(["file", "mneme", "persephone-guide"]);

const LINK_SCHEMES = new Set(["http", "https", "mailto", "tel", "file", "mneme", "persephone-guide", "persephone-board"]);
const IMAGE_SCHEMES = new Set(["http", "https", "file", "mneme", "blob"]);

/** Schemes whose addresses are paths, not URLs: they are not URL-encoded by their authors. */
const PATH_SCHEMES = new Set(["persephone-guide"]);

const WEB_DOCUMENT_RE = /^https?:\/\//i;

/** Origin of a document from its path. An allow list: no path or any other scheme is untrusted. */
export function markdownOriginForPath(filePath: string | undefined): MarkdownOrigin {
    if (!filePath) return "untrusted";
    const scheme = schemeOf(filePath);
    return !scheme || scheme.length === 1 || LOCAL_DOCUMENT_SCHEMES.has(scheme) ? "local" : "untrusted";
}

/** Diagram source can load resources in the app window, so only local documents render diagrams. */
export function canRenderDiagrams(origin: MarkdownOrigin): boolean {
    return origin === "local";
}

/** A browser ignores spaces and control characters in an address, so the scheme is read without them. */
function hasScheme(value: string, allowed: ReadonlySet<string>): boolean {
    const scheme = schemeOf(value.replace(/[\0- \x7f]/g, ""));
    return !scheme || scheme.length === 1 || allowed.has(scheme);
}

function decodeUrl(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** Resolve a link or image address. A URL keeps its percent-escapes; only paths are decoded, once. */
function resolveAddress(raw: string, filePath: string | undefined, wikiRoot: string | undefined): string {
    const scheme = schemeOf(raw);
    // The Markdown parser encodes backslashes.
    if (scheme === "file") return raw.replace(/%5c/gi, "/");
    if (scheme && scheme.length > 1) return PATH_SCHEMES.has(scheme) ? decodeUrl(raw) : raw;
    if (!filePath) return decodeUrl(raw);
    const guide = parseGuideUrl(filePath);
    // `scheme` here is a drive letter: a path, never resolved as a web or guide address.
    if (WEB_DOCUMENT_RE.test(filePath)) {
        if (scheme) return decodeUrl(raw);
        try {
            return new URL(raw, filePath).href;
        } catch {
            return raw;
        }
    }
    if (guide) return resolveGuideHref(guide.path, raw) ?? decodeUrl(raw);
    // `resolveRelatedLink` decodes a path once; a wiki root link keeps the extra decode it always had.
    return resolveRelatedLink(filePath, wikiRoot && raw.startsWith("/") ? decodeUrl(raw) : raw, wikiRoot);
}

/** The absolute address that an image of content from elsewhere may load, or undefined. */
function resolveForeignImage(raw: string, filePath: string | undefined, origin: MarkdownOrigin): string | undefined {
    try {
        const url = new URL(raw, filePath && WEB_DOCUMENT_RE.test(filePath) ? filePath : undefined).href;
        const isAllowed = origin === "routed" ? /^data:image\//i.test(url) : isWebImageUrl(url);
        return isAllowed ? url : undefined;
    } catch {
        return undefined;
    }
}

export interface MarkdownPlace {
    filePath?: string;
    /** The root of the repository, for links of an Azure DevOps wiki that begin with a slash. */
    wikiRoot?: string;
    origin: MarkdownOrigin;
}

/** Gives the viewer the address of each link and image of a document, or leaves it out. */
export function createUrlResolver({ filePath, wikiRoot, origin }: MarkdownPlace): ResolveUrl {
    return (raw, kind) => {
        if (kind === "image" && origin !== "local") return resolveForeignImage(raw, filePath, origin);
        const url = resolveAddress(raw, filePath, wikiRoot);
        if (kind === "image") return hasScheme(url, IMAGE_SCHEMES) || /^data:image\//i.test(url) ? url : undefined;
        return hasScheme(url, LINK_SCHEMES) ? url : undefined;
    };
}
