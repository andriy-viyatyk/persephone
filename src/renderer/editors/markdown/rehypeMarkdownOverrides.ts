import type { Element, Root, RootContent } from "hast";
import { resolveRelatedLink } from "../../core/utils/path-utils";
import { parseGuideUrl, resolveGuideHref } from "../../../shared/guides/guide-links";
import { schemeOf } from "../../content/scheme-registry";
import { applyUntrustedResourcePolicy, markdownOriginForPath, type MarkdownOrigin } from "./markdown-sanitize";

interface RehypeMarkdownOverridesOptions {
    filePath?: string;
    wikiRoot?: string;
    /** Absent: derived from `filePath`. */
    origin?: MarkdownOrigin;
}

const WEB_DOCUMENT_RE = /^https?:\/\//i;

/** Schemes whose addresses are paths, not URLs: they are not URL-encoded by their authors. */
const PATH_SCHEMES = new Set(["mneme", "persephone-guide"]);

function decodeUrl(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function iconPath(checked: boolean): Element {
    const children: Element[] = [
        {
            type: "element",
            tagName: "rect",
            properties: {
                x: 0.75,
                y: 0.75,
                width: 14.5,
                height: 14.5,
                rx: 3.25,
                fill: "none",
                stroke: "currentColor",
                strokeWidth: 1.5,
            },
            children: [],
        },
    ];

    if (checked) {
        children.push({
            type: "element",
            tagName: "path",
            properties: {
                d: "M3.75 7.75L6.75 10.75L12.25 5.25",
                stroke: "currentColor",
                strokeWidth: 2,
                strokeLinecap: "round",
                strokeLinejoin: "round",
                fill: "none",
            },
            children: [],
        });
    }

    return {
        type: "element",
        tagName: "svg",
        properties: {
            viewBox: "0 0 16 16",
            width: 14,
            height: 14,
        },
        children: [{
            type: "element",
            tagName: "g",
            properties: {},
            children,
        }],
    };
}

/**
 * Resolve a link or image address. A URL keeps its percent-escapes; only paths are decoded, once.
 */
function rewriteLink(raw: string, filePath: string | undefined, wikiRoot: string | undefined): string {
    const scheme = schemeOf(raw);
    // The Markdown parser encodes backslashes.
    if (scheme === "file") return raw.replace(/%5c/gi, "/");
    if (scheme && scheme.length > 1) return PATH_SCHEMES.has(scheme) ? decodeUrl(raw) : raw;
    if (raw.startsWith("#") || !filePath) return decodeUrl(raw);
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

function rewriteLinkProperty(
    element: Element,
    property: "href" | "src",
    filePath: string | undefined,
    wikiRoot: string | undefined,
): void {
    const value = element.properties?.[property];
    if (typeof value !== "string") return;
    element.properties[property] = rewriteLink(value, filePath, wikiRoot);
}

function walk(node: Root | Element, options: RehypeMarkdownOverridesOptions, origin: MarkdownOrigin): void {
    const { filePath, wikiRoot } = options;
    const documentUrl = filePath && WEB_DOCUMENT_RE.test(filePath) ? filePath : undefined;
    for (let index = 0; index < node.children.length; index += 1) {
        const child = node.children[index] as RootContent;
        if (child.type !== "element") continue;

        const properties = child.properties ?? {};
        if (child.tagName === "input" && properties.type === "checkbox") {
            node.children[index] = iconPath(Boolean(properties.checked));
            continue;
        }

        // Every element, so no loading attribute depends on a tag list.
        if (origin !== "local") applyUntrustedResourcePolicy(properties, documentUrl, origin);

        if (child.tagName === "a") {
            rewriteLinkProperty(child, "href", filePath, wikiRoot);
        } else if (child.tagName === "img" && origin === "local") {
            rewriteLinkProperty(child, "src", filePath, wikiRoot);
        }

        walk(child, options, origin);
    }
}

/** Rewrite markdown-specific HAST without creating framework or DOM nodes. */
export function rehypeMarkdownOverrides(
    options: RehypeMarkdownOverridesOptions = {},
) {
    return (tree: Root): void => {
        walk(tree, options, options.origin ?? markdownOriginForPath(options.filePath));
    };
}
