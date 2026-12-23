/**
 * The private protocol between the injected site-extension runtime (`src/site-extension-runtime.ts`, a page-side IIFE
 * bundle) and its host callers (`src/renderer/editors/browser/site-extensions/site-runtime-calls.ts`). The single spelling of every
 * name. No imports: both the bundle and the renderer use it.
 */

/** Page globals. The names are the page-visible API; never change them. */
export const SITE_RUNTIME_GLOBAL = "__persephoneSiteRuntime";
export const SITE_EXTENSION_GLOBAL = "__persephoneSiteExtension";

/** Members the host calls that are not part of the site script's API (non-enumerable on the runtime). */
export const SITE_RUNTIME_PRIVATE_MEMBER = {
    lookupElement: "__lookupElement",
    ownsRemote: "__ownsRemote",
    beginInvocation: "__beginInvocation",
    finishInvocation: "__finishInvocation",
    hasModel: "__hasModel",
    callExposed: "__callExposed",
} as const;

/** Public members the host also calls. */
export const SITE_RUNTIME_HOST_MEMBER = {
    invokeAction: "invokeAction",
    resolveFetch: "resolveFetch",
    dispose: "dispose",
} as const;

/**
 * Element ref marker: `persephone-ref:<id>:` followed by padding as long as the `e<backendNodeId>` it becomes.
 * REF_MARKER_PADDING (`"x".repeat(32)`) and the `x{32}` in REF_MARKER_PATTERN must agree.
 */
export const REF_MARKER_PREFIX = "persephone-ref:";
export const REF_MARKER_PADDING = "x".repeat(32);
/** A page id never exceeds Number.MAX_SAFE_INTEGER (16 digits); the bound is a host-side security check. */
export const REF_MARKER_PATTERN = /^persephone-ref:(\d{1,16}):x{32}$/;

export function formatRefMarker(id: number): string {
    return `${REF_MARKER_PREFIX}${id}:${REF_MARKER_PADDING}`;
}

/** The numeric id of a well-formed marker, or undefined. */
export function parseRefMarker(marker: string): number | undefined {
    const match = REF_MARKER_PATTERN.exec(marker);
    return match ? Number(match[1]) : undefined;
}
