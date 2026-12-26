/** Navigation waits: arm, attach and registry. `NavigationTracker` reads the events of a wait. */
import type { WebContents } from "electron";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { errMessage, isRecord } from "../../shared/utils";
import { AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { ensureNetworkCollector } from "./cdp-network-collector";
import type { CdpEventHandler, CdpFeatureTarget } from "./CdpTarget";
import { armWithin, createWait } from "./cdp-pending-wait";
import { NavigationTracker, type NavigationResult, type NavigationWaitUntil } from "./cdp-navigation-tracker";
import { compileWirePattern } from "./url-pattern";
import { restoreBrowserTestTargetState, type BoardSessionResolver } from "./cdp-page-test-features";

interface NavigationWaitState { key: string; wc: WebContents; sessionId?: string; promise: Promise<NavigationResult>; cancel: () => void }
export interface NavigationWaitRequest {
    waitUntil?: NavigationWaitUntil;
    timeout?: number;
    kind?: "navigation" | "url";
    /** Count a load already in progress at arm time (waitForNavigation). Actions that trigger
     *  their own navigation must not: a still-committing previous load (an error page, say)
     *  would satisfy the wait with the wrong document. */
    adoptInProgress?: boolean;
    urlPattern?: string | { source: string; flags?: string };
}
const navigationWaits = new Map<string, NavigationWaitState>();
/** The Chromium net error code of an invalid URL. */
const ERR_INVALID_URL = -300;

/** The frame of a `Page.getFrameTree` answer. */
function mainFrame(answer: unknown): (Record<string, unknown> & { id: string }) | undefined {
    if (!isRecord(answer) || !isRecord(answer.frameTree) || !isRecord(answer.frameTree.frame)) return undefined;
    const frame = answer.frameTree.frame;
    return typeof frame.id === "string" ? frame as Record<string, unknown> & { id: string } : undefined;
}

export async function armNavigationWait(
    key: string,
    request: NavigationWaitRequest,
    resolveRoute: () => CdpFeatureTarget,
    resolveBoardSession: BoardSessionResolver,
): Promise<string> {
    const waitUntil = request.waitUntil ?? "load";
    if (waitUntil !== "load" && waitUntil !== "domcontentloaded" && waitUntil !== "networkidle") {
        throw new Error("waitUntil must be load, domcontentloaded, or networkidle.");
    }
    const kind = request.kind ?? "navigation";
    if (kind !== "navigation" && kind !== "url") throw new Error("Navigation wait kind is invalid.");
    const timeout = typeof request.timeout === "number" && Number.isFinite(request.timeout)
        ? clampAutomationTimeout("navigation", request.timeout) : AUTOMATION_TIMEOUTS.navigation.defaultMs;
    let urlMatches: (url: string) => boolean = () => true;
    let timeoutDetail = (): string => "";
    if (kind === "url") {
        const pattern = compileWirePattern(request.urlPattern, {
            errors: {
                shape: "waitForURL requires a string or RegExp URL pattern.",
                invalidRegex: "waitForURL received an invalid regular expression.",
            },
        });
        // The error counts the page's URLs and never names one.
        const others = new Set<string>();
        let matched = false;
        urlMatches = (url) => {
            const ok = pattern.test(url);
            if (ok) matched = true;
            else if (url) others.add(url);
            return ok;
        };
        timeoutDetail = () => ` Pattern ${pattern.description}. ` + (matched
            ? `A matching URL was reached, but the page did not reach "${waitUntil}".`
            : `Page URLs seen during the wait that did not match: ${others.size}.`);
    }
    const timeoutError = () => new Error(navigationTimeoutMessage(kind, timeout) + timeoutDetail());
    const target = resolveRoute();
    const wc = target.kind === "browser" ? target.webContents : undefined;
    if (!wc || wc.isDestroyed()) throw new Error("WebContents not found or destroyed");
    if (wc.isCrashed()) return armRecoveryWait(key, wc, timeout, urlMatches, timeoutError);
    const adopt = kind === "navigation" && request.adoptInProgress === true;
    // waitForNavigation and waitForURL watch what the page does; the other callers start a navigation after this returns.
    const ownNavigation = kind === "navigation" && !adopt;
    // A load that waits for its response holds every command to the page until it commits, and would be taken for ours.
    // A document that already shows is never stopped.
    if (ownNavigation && wc.isWaitingForResponse()) wc.stop();
    const wait = createWait<NavigationResult>(timeout, timeoutError);
    const { token, promise, finish } = wait;
    const cancelled = () => new Error("Navigation wait was cancelled.");
    const tracker = new NavigationTracker({
        kind, waitUntil, adopt, ownNavigation, urlMatches,
        done: (result) => finish(undefined, result),
        failed: (error) => finish(error),
    });
    wait.onEnd(() => tracker.dispose());
    const eventHandler: CdpEventHandler = (method, raw, sessionId) => {
        if (sessionId !== undefined || !isRecord(raw)) return;
        // A throw in a debugger listener is an uncaught exception of main, with a modal error box.
        try { tracker.handle(method, raw); } catch (error: unknown) { finish(new Error(`Navigation wait failed: ${errMessage(error)}`)); }
    };
    if (ownNavigation) {
        // An address that Chromium refuses starts no navigation, so CDP reports nothing.
        const onFailLoad = (_event: unknown, errorCode: number, _description: string, _url: string, isMainFrame: boolean): void => {
            if (isMainFrame && errorCode === ERR_INVALID_URL) finish(new Error("Main-frame navigation failed: net::ERR_INVALID_URL"));
        };
        wc.on("did-fail-load", onFailLoad);
        wait.onEnd(() => { if (!wc.isDestroyed()) wc.removeListener("did-fail-load", onFailLoad); });
    }
    wait.onEnd(onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)), { events: ["render-process-gone"] }));
    navigationWaits.set(token, { key, wc, promise, cancel: () => finish(cancelled()) });
    const arm = async (): Promise<void> => {
        // The navigation this wait watches starts outside CDP (a webview reload or loadURL), so cdpSend's
        // restore would come after the new document. After a re-attach, re-arm init scripts and routes first (US-2404).
        await restoreBrowserTestTargetState(key, wc, target, resolveBoardSession);
        if (wait.ended) return;
        const cdp = target.attach(wc);
        await ensureNetworkCollector(key, wc, cdp);
        if (wait.ended) return;
        wait.onEnd(cdp.subscribeCdpEvents(eventHandler));
        await cdp.enableDomain("Page");
        if (wait.ended) return;
        await cdp.enableDomain("Network");
        if (wait.ended) return;
        // Knowing the main frame first keeps the replayed events of child frames out.
        const before = mainFrame(await wc.debugger.sendCommand("Page.getFrameTree"));
        if (wait.ended) return;
        if (before) tracker.frameBeforeArm(before.id);
        await wc.debugger.sendCommand("Page.setLifecycleEventsEnabled", { enabled: true });
        if (wait.ended) return;
        const current = mainFrame(await wc.debugger.sendCommand("Page.getFrameTree"));
        if (wait.ended) return;
        if (current) tracker.frameAtArm(current, wc.isLoading());
        tracker.armed();
    };
    try {
        await armWithin(wait, wc, arm, cancelled);
    } catch (error: unknown) {
        finish(new Error(`Could not arm navigation wait: ${errMessage(error)}`));
        navigationWaits.delete(token);
        throw error;
    }
    return token;
}

function navigationTimeoutMessage(kind: "navigation" | "url", timeout: number): string {
    return `Timed out waiting for ${kind === "url" ? "URL match" : "navigation"} after ${timeout} ms (timeout ${timeout} ms).`;
}

/**
 * The wait for a page that has crashed: there is no process to attach to, so it follows the events of the
 * contents. Every `waitUntil` resolves at load stop.
 */
function armRecoveryWait(
    key: string,
    wc: WebContents,
    timeout: number,
    urlMatches: (url: string) => boolean,
    timeoutError: () => Error,
): string {
    const wait = createWait<NavigationResult>(timeout, timeoutError);
    const { token, promise, finish } = wait;
    let committed: NavigationResult | undefined;
    const onNavigate = (_event: unknown, url: string, httpResponseCode: number): void => {
        committed = { url, status: httpResponseCode > 0 ? httpResponseCode : null };
    };
    const onStopLoading = (): void => {
        if (committed && urlMatches(committed.url)) finish(undefined, committed);
    };
    const onFail = (_event: unknown, errorCode: number, description: string, _url: string, isMainFrame: boolean): void => {
        if (isMainFrame && errorCode !== -3) finish(new Error(`Main-frame navigation failed: ${description}`));
    };
    wait.onEnd(onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)),
        { events: ["render-process-gone", "destroyed"] }));
    wc.on("did-navigate", onNavigate);
    wc.on("did-stop-loading", onStopLoading);
    wc.on("did-fail-provisional-load", onFail);
    wait.onEnd(() => {
        if (wc.isDestroyed()) return;
        wc.removeListener("did-navigate", onNavigate);
        wc.removeListener("did-stop-loading", onStopLoading);
        wc.removeListener("did-fail-provisional-load", onFail);
    });
    navigationWaits.set(token, { key, wc, promise, cancel: () => finish(new Error("Navigation wait was cancelled.")) });
    return token;
}

export async function awaitNavigationWait(token: string): Promise<NavigationResult> {
    const state = navigationWaits.get(token);
    if (!state) throw new Error("Navigation wait token is missing or expired.");
    try { return await state.promise; } finally { navigationWaits.delete(token); }
}

/** Cancels without deleting: the caller's `awaitNavigationWait` takes the entry and gets the reason. */
export function clearKey(key: string): void {
    for (const wait of navigationWaits.values()) if (wait.key === key) wait.cancel();
}

export function onTargetDetached(wc: WebContents): void {
    for (const wait of navigationWaits.values()) if (wait.wc === wc) wait.cancel();
}
