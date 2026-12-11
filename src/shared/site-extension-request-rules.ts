import { isSiteExtensionDnsHostname, isSiteExtensionIpLiteral } from "./site-extension-hosts";

export interface SiteExtensionRequestRule {
    match: string;
    action: "block";
}

const MAX_RULES = 32;
const MAX_MATCH_LENGTH = 2048;

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validPattern(pattern: string): boolean {
    if (!pattern || pattern.length > MAX_MATCH_LENGTH || pattern.includes("$") || pattern.startsWith("@@")
        || pattern.startsWith("/") && pattern.endsWith("/") || pattern.includes("##")) return false;
    if (pattern.startsWith("||")) {
        const host = pattern.slice(2, -1);
        return pattern.endsWith("^") && isSiteExtensionDnsHostname(host) && !isSiteExtensionIpLiteral(host);
    }
    return pattern.startsWith("http://") || pattern.startsWith("https://");
}

/** Validate and copy request rules. Missing requestRules is the legacy empty rule list. */
export function validateSiteExtensionRequestRules(raw: unknown): SiteExtensionRequestRule[] | undefined {
    if (!Array.isArray(raw) || raw.length > MAX_RULES) return undefined;
    const result: SiteExtensionRequestRule[] = [];
    for (const value of raw) {
        if (!isObject(value) || Object.keys(value).length !== 2
            || !Object.hasOwn(value, "match") || !Object.hasOwn(value, "action")
            || typeof value.match !== "string" || value.action !== "block" || !validPattern(value.match)) return undefined;
        result.push({ match: value.match, action: "block" });
    }
    return result;
}

/** Compare ordered rules by their validated wire shape. */
export function sameSiteExtensionRequestRules(left: SiteExtensionRequestRule[], right: SiteExtensionRequestRule[]): boolean {
    return JSON.stringify(left.map(({ match, action }) => ({ match, action })))
        === JSON.stringify(right.map(({ match, action }) => ({ match, action })));
}

function matchesWildcardPrefix(pattern: string, value: string): boolean {
    const source = pattern.endsWith("*") ? pattern : `${pattern}*`;
    let patternIndex = 0;
    let valueIndex = 0;
    let starIndex = -1;
    let retryValueIndex = 0;
    while (valueIndex < value.length) {
        if (source[patternIndex] === "*") {
            starIndex = patternIndex++;
            retryValueIndex = valueIndex;
        } else if (source[patternIndex] === value[valueIndex]) {
            patternIndex++;
            valueIndex++;
        } else if (starIndex >= 0) {
            patternIndex = starIndex + 1;
            valueIndex = ++retryValueIndex;
        } else return false;
    }
    return patternIndex === source.length || source[patternIndex] === "*";
}

function matchesRule(rule: SiteExtensionRequestRule, url: string): boolean {
    if (rule.match.startsWith("||")) {
        let candidate: URL;
        try { candidate = new URL(url); } catch { return false; }
        if (candidate.protocol !== "http:" && candidate.protocol !== "https:") return false;
        const host = rule.match.slice(2, -1);
        return candidate.hostname === host || candidate.hostname.endsWith(`.${host}`);
    }
    return matchesWildcardPrefix(rule.match, url);
}

/** Compile validated rules once; request-time matching is synchronous and bounded. */
export function compileRequestRules(rules: SiteExtensionRequestRule[]): (url: string) => boolean {
    const copied = rules.map(({ match, action }) => ({ match, action }));
    return (url: string): boolean => copied.some((rule) => matchesRule(rule, url));
}
