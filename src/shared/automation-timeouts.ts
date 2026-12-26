// Timing rules for browser, board and window automation, in one place. The ceilings come from the `call` bridge
// (src/main/ipc/renderer-rpc.ts, src/shared/ai-vision-call-policy.ts classifyCall): change a limit here and every
// clamp, default and call-policy row follows. Bridge numbers of other contracts (events, boards, script runs,
// remote `.app` calls, capability-limits.ts) are separate and live with their owners.

/** main's renderer RPC deadline when a call names none (src/main/ipc/renderer-rpc.ts). */
export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
/** Time the bridge allows beyond a requested wait so the renderer's own timeout error arrives before the bridge's "Request timeout". */
export const AUTOMATION_BRIDGE_ALLOWANCE_MS = 5_000;
/** Longest bridge deadline the call transport grants a forwarded wait (classifyCall caps at it). */
export const MAX_CALL_BRIDGE_MS = 600_000;
/** How long the renderer works before a forwarded call with the default bridge window answers "pending". */
export const DEFAULT_PENDING_AFTER_MS = 25_000;
/** A call with a declared (longer or shorter) bridge window answers "pending" this long before the window ends. */
const PENDING_BEFORE_BRIDGE_END_MS = 2_000;

/** `bridgeTimeoutMs` is the declared limit of the call, or undefined when it uses the default bridge window. */
export function pendingAfterFor(bridgeTimeoutMs: number | undefined): number {
    return bridgeTimeoutMs === undefined
        ? DEFAULT_PENDING_AFTER_MS
        : Math.max(0, bridgeTimeoutMs - PENDING_BEFORE_BRIDGE_END_MS);
}
/** Margin kept under the default bridge window by members the call policy does not list, for the same reason as the allowance. */
const SHORT_WAIT_MARGIN_MS = 2_000;

/** Ceiling for waits that run inside the default bridge window (locator actions, waitForFunction): 28 s. */
export const AUTOMATION_SHORT_WAIT_MAX_MS = DEFAULT_BRIDGE_TIMEOUT_MS - SHORT_WAIT_MARGIN_MS;
/** Ceiling for waits that outlive the default window (waitFor, navigation, response, download): 595 s. classifyCall adds the allowance and reaches MAX_CALL_BRIDGE_MS. */
export const AUTOMATION_WAIT_MAX_MS = MAX_CALL_BRIDGE_MS - AUTOMATION_BRIDGE_ALLOWANCE_MS;

/** How often waitFor and actionability re-check the page. */
export const AUTOMATION_POLL_INTERVAL_MS = 100;
/** waitForFunction's rAF polling still wakes this often when the page is hidden and rAF is throttled. */
export const AUTOMATION_RAF_FALLBACK_MS = 100;
/** An element screenshot waits this long for a stable box, then captures a box that keeps moving as it is. */
export const SCREENSHOT_STABLE_WAIT_MS = 1_000;
/** `networkidle` counts as idle after this long with no request in flight (Playwright's value). */
export const NETWORK_IDLE_QUIET_MS = 500;
/** A navigation whose answered document request was cancelled waits this long to be announced as a download. */
export const DOWNLOAD_NOTICE_MS = 500;
/** A frame that has not answered after this long is left out. A frame whose renderer is blocked (a long script, an
 *  open board dialog) answers nothing until it is free. */
export const FRAME_ANSWER_LIMIT_MS = 1_500;

export type AutomationTimeoutKind = "action" | "function" | "wait" | "navigation" | "response" | "download";
interface IAutomationTimeout { readonly defaultMs: number; readonly minMs: number; readonly maxMs: number }

/** One row per wait kind; `defaultMs` is applied once, by the layer named in the comment. */
export const AUTOMATION_TIMEOUTS: Readonly<Record<AutomationTimeoutKind, IAutomationTimeout>> = {
    /** Actionability retry of click/type/hover/...; default: renderer (automation/locator.ts). */
    action:     { defaultMs: 5_000,  minMs: 0, maxMs: AUTOMATION_SHORT_WAIT_MAX_MS },
    /** waitForFunction; default: renderer (automation/wait-for-function.ts). */
    function:   { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_SHORT_WAIT_MAX_MS },
    /** waitFor / waitForSelector; default: renderer (automation/queries.ts). */
    wait:       { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** navigateAndWait / waitForNavigation / waitForURL / back / forward / reload; default: main (cdp/cdp-navigation-wait.ts). */
    navigation: { defaultMs: 10_000, minMs: 1, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** waitForResponse; default: main (cdp/cdp-waits.ts). */
    response:   { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** waitForDownload; default: main (download-capture.ts). */
    download:   { defaultMs: 10_000, minMs: 1, maxMs: AUTOMATION_WAIT_MAX_MS },
};

/** `requestedMs` raised to the kind's floor and cut to its ceiling; `NaN` is the kind's default. */
export function clampAutomationTimeout(kind: AutomationTimeoutKind, requestedMs: number): number {
    const { defaultMs, minMs, maxMs } = AUTOMATION_TIMEOUTS[kind];
    const requested = Number.isNaN(Number(requestedMs)) ? defaultMs : requestedMs;
    return Math.min(Math.max(minMs, requested), maxMs);
}
