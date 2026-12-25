import { GIT_CANCELLED, GIT_STALLED, GIT_TIMED_OUT } from "../git-transfer-error";

/**
 * `repository-empty`: the remote has no commits (a new GitHub repository is created without any branch).
 */
export const CATALOG_ERROR_CODES = ["sign-in-failed", "repository-not-found", "repository-empty", "branch-not-found", "invalid-catalog", "network", "timeout", "other"] as const;
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

export function isCatalogErrorCode(value: unknown): value is CatalogErrorCode {
    return typeof value === "string" && (CATALOG_ERROR_CODES as readonly string[]).includes(value);
}

/** Codes of a failed change of an item's files. */
export const CATALOG_LOCKED = "catalog-locked";
export const CATALOG_CHECKOUT_REFUSED = "catalog-checkout-refused";
export const CATALOG_DOWNLOAD_STALLED = GIT_STALLED;
export const CATALOG_TIMEOUT = GIT_TIMED_OUT;
export const CATALOG_OBJECT_MISSING = "catalog-object-missing";
/** The message is the list of the files that could not be put back. */
export const CATALOG_FILES_PARTIAL = "catalog-files-partial";
export const CATALOG_CANCELLED = GIT_CANCELLED;

/** The code an error object carries (`catalogErrorCode`), else the classification of its sanitized detail. */
export function catalogErrorCodeOf(error: unknown, detail: string): CatalogErrorCode {
    const carried = typeof error === "object" && error !== null && "catalogErrorCode" in error ? error.catalogErrorCode : undefined;
    if (isCatalogErrorCode(carried)) return carried;
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code === CATALOG_DOWNLOAD_STALLED || code === CATALOG_TIMEOUT ? "timeout" : classifyCatalogError(detail);
}

/** Remove URL credentials from diagnostics before they are shown, logged, or persisted. */
export function redactCatalogErrorDetail(text: string): string {
    return text.replace(/https?:\/\/[^\s"'<>]+/gi, (rawUrl) => {
        const schemeEnd = rawUrl.indexOf("://") + 3;
        const authorityEnd = rawUrl.slice(schemeEnd).search(/[/?#),;\]}]/);
        const end = authorityEnd < 0 ? rawUrl.length : schemeEnd + authorityEnd;
        const authority = rawUrl.slice(schemeEnd, end);
        const at = authority.lastIndexOf("@");
        if (at < 0) return rawUrl;
        const host = authority.slice(at + 1);
        if (!host || /[\s"'<>]/.test(host)) return `${rawUrl.slice(0, schemeEnd)}[redacted]`;
        return `${rawUrl.slice(0, schemeEnd)}[redacted]@${host}${rawUrl.slice(end)}`;
    });
}

/** Classify Git/GCM diagnostics in precedence order, retaining the sanitized detail separately. */
export function classifyCatalogError(detail: string): CatalogErrorCode {
    if (/authentication failed|could not read username|terminal prompts disabled|credential.*(cancel|reject)|sign.?in.*cancel|authentication.*cancel|user cancel(?:led|ed)|cancel(?:led|ed).*(?:dialog|credential|authentication|sign.?in)|access denied.*credential/i.test(detail)) {
        return "sign-in-failed";
    }
    if (/couldn't find remote ref|could not find remote ref|remote branch .* not found|branch .* not found|not our ref/i.test(detail)) {
        return "branch-not-found";
    }
    if (/repository .* not found|repository not found|project .* not found|does not appear to be a git repository|not found.*repository/i.test(detail)) {
        return "repository-not-found";
    }
    if (/could not resolve|name or service not known|temporary failure in name resolution|connection (?:refused|reset|timed out)|could not connect|failed to connect|operation timed out|unable to access/i.test(detail)) {
        return "network";
    }
    return "other";
}
