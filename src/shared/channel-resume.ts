import { codedError, type CodedError } from "./coded-error";

/** Close reason a resume-aware provider sees when the page frame went away without closing the channel. */
export const CHANNEL_DETACHED_CODE = "channel-detached";
/** Lifecycle code for a released owner; the platform reports it to providers through `owner-released`. */
export const OWNER_RELEASED_CODE = "owner-released";

/** True for the lifecycle codes only main may put on a close frame toward a provider. */
export function isReservedChannelCode(code: unknown): boolean {
    return code === CHANNEL_DETACHED_CODE || code === OWNER_RELEASED_CODE;
}

/** Abort reason used when a page frame goes away: code "cancelled" plus `detached: true`. */
export function detachedError(): CodedError<"cancelled"> & { readonly detached: true } {
    return Object.assign(codedError("cancelled"), { detached: true as const });
}

export function isDetachedError(reason: unknown): boolean {
    return typeof reason === "object" && reason !== null && (reason as { detached?: unknown }).detached === true;
}
