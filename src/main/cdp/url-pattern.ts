import { isRecord } from "../../shared/utils";

/**
 * Owner of the URL-pattern rules for CDP page features: wire-pattern validation, the regex-descriptor shape,
 * the pattern length limit, the one rule for a URL string (exact, glob, `/path`), the glob grammar and the match step.
 * Call sites keep their own (agent-facing) error texts and pass them in.
 */

export interface WirePatternErrors {
    /** Neither a string nor a valid regex descriptor. */
    shape: string;
    /** `new RegExp(source, flags)` threw. */
    invalidRegex: string;
    /** Only when `limit` is set: a string or `source` of 0 or more than `limit.max` characters. */
    length?: string;
}

export interface WirePatternOptions {
    /** Reject descriptor keys other than `source` and `flags` (routes). */
    strictKeys?: boolean;
    /** 1..max characters for a string and for a regex `source` (routes). */
    limit?: { max: number };
    errors: WirePatternErrors;
}

export interface CompiledWirePattern {
    /** Stable identity, equal for patterns that match the same way (unroute-by-pattern). */
    key: string;
    test: (url: string) => boolean;
    /** The pattern, how it was read and what of a URL it is compared with, for a wait's timeout error. */
    description: string;
}

const MAX_DESCRIBED_CHARS = 200;
const cut = (text: string): string => text.length > MAX_DESCRIBED_CHARS ? `${text.slice(0, MAX_DESCRIBED_CHARS)}…` : text;

function outOfLimit(text: string, options: WirePatternOptions): boolean {
    return !!options.limit && (text.length === 0 || text.length > options.limit.max);
}

export function compileWirePattern(value: unknown, options: WirePatternOptions): CompiledWirePattern {
    const { errors } = options;
    if (typeof value === "string") {
        if (outOfLimit(value, options)) throw new Error(errors.length);
        return compileUrlString(value);
    }
    if (!isRecord(value) || typeof value.source !== "string" || (value.flags !== undefined && typeof value.flags !== "string")
        || (options.strictKeys && Object.keys(value).some((name) => name !== "source" && name !== "flags"))) {
        throw new Error(errors.shape);
    }
    if (outOfLimit(value.source, options)) throw new Error(errors.length);
    let matcher: RegExp;
    try { matcher = new RegExp(value.source, value.flags as string | undefined); }
    catch { throw new Error(errors.invalidRegex); }
    return {
        key: JSON.stringify(["regex", matcher.source, matcher.flags]),
        test: (url) => { matcher.lastIndex = 0; return matcher.test(url); },
        description: `/${cut(matcher.source)}/${matcher.flags} (regex: searched in the whole URL)`,
    };
}

/**
 * One rule for a string: the exact text, or a glob; a string that starts with `/` is compared with the path of any host,
 * with the query only when it has `?` and the hash only when it has `#`.
 */
function compileUrlString(pattern: string): CompiledWirePattern {
    const glob = pattern.includes("*") || pattern.includes("\\") ? new RegExp(globToRegex(pattern)) : undefined;
    const matchesText = (text: string): boolean => text === pattern || !!glob?.test(text);
    const shown = JSON.stringify(cut(pattern));
    const key = JSON.stringify(["string", pattern]);
    if (!pattern.startsWith("/")) {
        return { key, test: matchesText, description: `${shown} (${glob ? "glob" : "exact URL"}: compared with the whole URL)` };
    }
    const hashAt = pattern.indexOf("#");
    const withHash = hashAt >= 0;
    const withQuery = (withHash ? pattern.slice(0, hashAt) : pattern).includes("?");
    const parts = ["path", ...(withQuery ? ["query"] : []), ...(withHash ? ["hash"] : [])].join(" + ");
    return {
        key,
        test: (url) => { const path = pathOfUrl(url, withQuery, withHash); return path !== undefined && matchesText(path); },
        description: `${shown} (path: compared with the ${parts} of the URL, on any host)`,
    };
}

const URL_PARTS = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/i;

/** The path of a URL as Chromium writes it; `undefined` for a URL without `scheme://` (`data:`, `about:`, `blob:`). */
function pathOfUrl(url: string, withQuery: boolean, withHash: boolean): string | undefined {
    const parts = URL_PARTS.exec(url);
    if (!parts) return undefined;
    return (parts[1] || "/") + (withQuery ? parts[2] ?? "" : "") + (withHash ? parts[3] ?? "" : "");
}

function globToRegex(glob: string): string {
    let source = "^";
    for (let index = 0; index < glob.length; index++) {
        const char = glob[index];
        if (char === "\\" && index + 1 < glob.length && (glob[index + 1] === "*" || glob[index + 1] === "\\")) {
            source += escapeRegex(glob[++index]);
        } else if (char === "*") {
            if (glob[index + 1] === "*") { index++; source += ".*"; }
            else source += "[^/]*";
        } else source += escapeRegex(char);
    }
    return `${source}$`;
}

function escapeRegex(value: string): string { return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&"); }
