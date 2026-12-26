import rehypeSanitize, { defaultSchema, type Options } from "rehype-sanitize";
import type { Properties } from "hast";
import { schemeOf } from "../../content/scheme-registry";
import { isWebImageUrl } from "../../../shared/browser-navigation-policy";

const allowedHrefSchemes = new Set([
    "http",
    "https",
    "mailto",
    "tel",
    "file",
    "mneme",
    "persephone-guide",
    "persephone-board",
]);

const allowedSrcSchemes = new Set([
    "http",
    "https",
    "file",
    "mneme",
    "blob",
]);

function normalizeMarkdownUrl(value: string): string {
    return Array.from(value)
        .filter((character) => {
            const code = character.charCodeAt(0);
            return code > 0x20 && code !== 0x7f;
        })
        .join("");
}

/** Check URL values after Markdown's link overrides have rewritten them. */
export function isSafeMarkdownUrl(value: string, kind: "href" | "src"): boolean {
    const normalized = normalizeMarkdownUrl(value);
    const scheme = schemeOf(normalized);
    if (!scheme || scheme.length === 1) return true;

    if (kind === "href") return allowedHrefSchemes.has(scheme);
    if (allowedSrcSchemes.has(scheme)) return true;
    return scheme === "data" && normalized.toLowerCase().startsWith("data:image/");
}

// Content-origin policy: rendered Markdown that did not come from a local file must not make the
// app window load a `file:` or network-share resource, through any attribute or generated content.

/** "routed": content that came over Tor or a proxy; as "untrusted", and nothing from the web is loaded. */
export type MarkdownOrigin = "local" | "untrusted" | "routed";

/** Document addresses that name local content. A plain path (no scheme, or a drive letter) is local too. */
const LOCAL_DOCUMENT_SCHEMES = new Set(["file", "mneme", "persephone-guide"]);

/** Origin of a document from its path. An allow list: no path or any other scheme is untrusted. */
export function markdownOriginForPath(filePath: string | undefined): MarkdownOrigin {
    if (!filePath) return "untrusted";
    const scheme = schemeOf(filePath);
    return !scheme || scheme.length === 1 || LOCAL_DOCUMENT_SCHEMES.has(scheme) ? "local" : "untrusted";
}

export function isAllowedResourceUrl(value: string, origin: MarkdownOrigin): boolean {
    if (origin === "local") return isSafeMarkdownUrl(value, "src");
    if (origin === "routed") return /^data:image\//i.test(value);
    return isWebImageUrl(value);
}

/** Diagram source can load resources in the app window, so only local documents render diagrams. */
export function canRenderDiagrams(origin: MarkdownOrigin): boolean {
    return origin === "local";
}

type RestrictedOrigin = Exclude<MarkdownOrigin, "local">;

/** The absolute URL a value of restricted content may load, or undefined to remove it. */
function resolveUntrustedResource(value: string, documentUrl: string | undefined, origin: RestrictedOrigin): string | undefined {
    try {
        const resolved = new URL(value, documentUrl).href;
        return isAllowedResourceUrl(resolved, origin) ? resolved : undefined;
    } catch {
        return undefined;
    }
}

const SRCSET_SEPARATORS = /[\t\n\f\r ,]/;
const SRCSET_WHITESPACE = /[\t\n\f\r ]/;

/**
 * Keep the allowed candidates of a `srcset`. Split by the HTML rule, not on commas: a `data:` URL
 * contains commas.
 */
export function filterSrcset(
    value: string,
    documentUrl: string | undefined,
    origin: RestrictedOrigin = "untrusted",
): string | undefined {
    const kept: string[] = [];
    let index = 0;
    while (index < value.length) {
        while (index < value.length && SRCSET_SEPARATORS.test(value[index])) index += 1;
        if (index >= value.length) break;

        const urlStart = index;
        while (index < value.length && !SRCSET_WHITESPACE.test(value[index])) index += 1;
        let candidate = value.slice(urlStart, index);
        let descriptor = "";
        if (candidate.endsWith(",")) {
            candidate = candidate.replace(/,+$/, "");
        } else {
            const descriptorStart = index;
            let depth = 0;
            while (index < value.length && (depth > 0 || value[index] !== ",")) {
                if (value[index] === "(") depth += 1;
                else if (value[index] === ")" && depth > 0) depth -= 1;
                index += 1;
            }
            descriptor = value.slice(descriptorStart, index).trim();
        }

        const resolved = resolveUntrustedResource(candidate, documentUrl, origin);
        if (!resolved || resolved.startsWith(",") || resolved.endsWith(",")) continue;
        kept.push(descriptor ? `${resolved} ${descriptor}` : resolved);
    }
    return kept.length > 0 ? kept.join(", ") : undefined;
}

const NON_LOADING_CSS_FUNCTIONS = new Set([
    "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "calc", "min", "max", "clamp",
    "translate", "translatex", "translatey", "scale", "rotate", "cubic-bezier", "steps",
    "linear-gradient", "radial-gradient", "conic-gradient",
    "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
]);

/**
 * Whether a style attribute can load nothing. Every loading form is a CSS function, a function has a
 * literal `(` after its name, and an escape can spell name characters but never that `(`. So the
 * name before every `(` must be a known non-loading one; no CSS parsing or URL inspection is needed.
 */
export function isSafeUntrustedStyle(style: string): boolean {
    for (let index = style.indexOf("("); index >= 0; index = style.indexOf("(", index + 1)) {
        const name = /[a-z-]*$/i.exec(style.slice(0, index))?.[0].toLowerCase() ?? "";
        if (!NON_LOADING_CSS_FUNCTIONS.has(name)) return false;
    }
    return true;
}

/** Apply to every element of an untrusted document's tree, after sanitizing. `href` is not touched. */
export function applyUntrustedResourcePolicy(
    properties: Properties,
    documentUrl: string | undefined,
    origin: RestrictedOrigin = "untrusted",
): void {
    const style = properties.style;
    if (style !== undefined && !(typeof style === "string" && isSafeUntrustedStyle(style))) {
        delete properties.style;
    }
    // `poster` and `background` are stripped by the schema; listed so a schema change cannot open them.
    for (const name of ["src", "poster", "background", "srcSet"]) {
        const value = properties[name];
        if (value === undefined) continue;
        const allowed = typeof value !== "string"
            ? undefined
            : name === "srcSet"
                ? filterSrcset(value, documentUrl, origin)
                : resolveUntrustedResource(value, documentUrl, origin);
        if (allowed === undefined) delete properties[name];
        else properties[name] = allowed;
    }
}

export const BLOCKED_MARKDOWN_TAGS: ReadonlySet<string> = new Set([
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "base",
    "meta",
    "link",
    "style",
    "form",
    "template",
    "noscript",
    "portal",
    "foreignobject",
    "animate",
    "set",
    "animatemotion",
    "animatetransform",
    "use",
]);

function isNameAttribute(attribute: unknown): boolean {
    return Array.isArray(attribute) ? attribute[0] === "name" : attribute === "name";
}

const baseSchema: Options = defaultSchema;
const attributes: NonNullable<Options["attributes"]> = {};
for (const [tagName, allowedAttributes] of Object.entries(baseSchema.attributes ?? {})) {
    attributes[tagName] = allowedAttributes.filter((attribute) => !isNameAttribute(attribute));
}

export const markdownSanitizeSchema: Options = {
    ...baseSchema,
    attributes: {
        ...attributes,
        // `<details open>` starts a collapsible block expanded.
        details: [...(attributes.details ?? []), "open"],
        "*": [
            ...(baseSchema.attributes?.["*"] ?? []).filter((attribute) => !isNameAttribute(attribute)),
            "className",
            // Inline styles support existing notes; fixed-position overlays remain a UI-redress risk.
            "style",
        ],
    },
    clobber: [],
    clobberPrefix: "",
    protocols: {},
    strip: [...(baseSchema.strip ?? []), "style"],
    tagNames: [
        ...(baseSchema.tagNames ?? []),
        "figure",
        "figcaption",
        "mark",
        "u",
        "small",
        "abbr",
        "center",
    ],
};

export { rehypeSanitize };
