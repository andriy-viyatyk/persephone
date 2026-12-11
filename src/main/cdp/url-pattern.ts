import { isRecord } from "../../shared/utils";

/**
 * Owner of the URL-pattern rules for CDP page features: wire-pattern validation, the regex-descriptor shape,
 * the pattern length limit, the exact-vs-glob string rule, the glob grammar and the match step.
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
    /** A string pattern means: `exact` equality (waits) or a URL `glob` (routes). */
    stringMode: "exact" | "glob";
    /** Whether the regex descriptor must carry `flags` (routes and response waits) or may omit it (URL waits). */
    flags: "required" | "optional";
    /** Reject descriptor keys other than `source` and `flags` (routes). */
    strictKeys?: boolean;
    /** 1..max characters for a string and for a regex `source` (routes). */
    limit?: { max: number };
    errors: WirePatternErrors;
}

export interface CompiledWirePattern {
    kind: "exact" | "glob" | "regex";
    /** Canonical `RegExp.source` / `flags` for regex; the original string for exact and glob (flags ""). */
    source: string;
    flags: string;
    /** Stable identity, equal for patterns that match the same way (unroute-by-pattern). */
    key: string;
    test: (url: string) => boolean;
}

function outOfLimit(text: string, options: WirePatternOptions): boolean {
    return !!options.limit && (text.length === 0 || text.length > options.limit.max);
}

export function compileWirePattern(value: unknown, options: WirePatternOptions): CompiledWirePattern {
    const { errors } = options;
    if (typeof value === "string") {
        if (outOfLimit(value, options)) throw new Error(errors.length);
        if (options.stringMode === "exact") {
            return { kind: "exact", source: value, flags: "", key: JSON.stringify(["exact", value, ""]), test: (url) => url === value };
        }
        const matcher = new RegExp(globToRegex(value));
        return {
            kind: "glob", source: value, flags: "", key: JSON.stringify(["glob", value, ""]),
            test: (url) => { matcher.lastIndex = 0; return matcher.test(url); },
        };
    }
    const flagsValid = isRecord(value) && (options.flags === "required"
        ? typeof value.flags === "string"
        : value.flags === undefined || typeof value.flags === "string");
    if (!isRecord(value) || typeof value.source !== "string" || !flagsValid
        || (options.strictKeys && Object.keys(value).some((name) => name !== "source" && name !== "flags"))) {
        throw new Error(errors.shape);
    }
    if (outOfLimit(value.source, options)) throw new Error(errors.length);
    let matcher: RegExp;
    try { matcher = new RegExp(value.source, value.flags as string | undefined); }
    catch { throw new Error(errors.invalidRegex); }
    return {
        kind: "regex", source: matcher.source, flags: matcher.flags,
        key: JSON.stringify(["regex", matcher.source, matcher.flags]),
        test: (url) => { matcher.lastIndex = 0; return matcher.test(url); },
    };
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
