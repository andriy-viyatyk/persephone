import { mapTemporaryExtensionErrorLocation, type TemporaryExtensionSourceFile } from "./temporary-extension-sources";

export type InjectionResult = { status: "injected" } | { status: "not-current" } | { status: "extension-error"; error: string };
export const INJECTED: InjectionResult = { status: "injected" };
export const NOT_CURRENT: InjectionResult = { status: "not-current" };

function stripExtensionErrorControls(message: string): string {
    return Array.from(message).filter((character) => {
        const code = character.charCodeAt(0);
        return !((code >= 0 && code <= 8) || code === 11 || code === 12
            || (code >= 14 && code <= 31) || (code >= 127 && code <= 159));
    }).join("");
}

export function boundExtensionError(message: string): string {
    const sanitized = stripExtensionErrorControls(message);
    return sanitized.length > 512 ? `${sanitized.slice(0, 511)}…` : sanitized;
}

export function pageExtensionError(message: string): string {
    const labelled = `Page-derived extension error: ${stripExtensionErrorControls(message)}`;
    return labelled.length > 512 ? `${labelled.slice(0, 511)}…` : labelled;
}

export function extensionError(message: string): InjectionResult {
    return { status: "extension-error", error: boundExtensionError(message) };
}

function parseExtensionPageError(value: string): { message: string; stack: string } {
    try {
        const parsed: unknown = JSON.parse(value);
        if (parsed && typeof parsed === "object") {
            const record = parsed as { message?: unknown; stack?: unknown };
            if (typeof record.message === "string") return {
                message: record.message,
                stack: typeof record.stack === "string" ? record.stack : "",
            };
        }
    } catch { /* older or malformed page result: preserve it as the message */ }
    return { message: value, stack: "" };
}

/** Interprets the string a page returns from the injection expression; undefined means "ok". */
export function interpretInjectionDetail(
    detail: string,
    sourceId: string,
    sourceStartLine: number,
    files: TemporaryExtensionSourceFile[],
): InjectionResult | undefined {
    if (detail === "ok") return undefined;
    if (detail.startsWith("extension-error:")) {
        console.warn(`[site-extension] ${sourceId}: extension script failed`);
        const payload = parseExtensionPageError(detail.slice("extension-error:".length));
        const location = payload.stack
            ? mapTemporaryExtensionErrorLocation({ stack: payload.stack }, sourceStartLine, files)
            : undefined;
        return { status: "extension-error", error: pageExtensionError(`${location ? `${location}: ` : ""}${payload.message}`) };
    }
    if (detail === "host-mismatch" || detail === "already-injected") return NOT_CURRENT;
    return extensionError("Extension evaluation returned an unexpected result.");
}

export function temporaryOutcome(result: InjectionResult): { status: "injected" | "deferred" | "error"; error?: string } {
    return result.status === "injected" ? { status: "injected" }
        : result.status === "extension-error" ? { status: "error", error: result.error } : { status: "deferred" };
}
