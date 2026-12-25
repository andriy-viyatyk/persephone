import type { WebContents } from "electron";
import type { BrowserResponsePattern, BrowserResponseResult, BrowserResponseWaitOptions } from "../../ipc/browser-ipc";
import { APP_WINDOW_CDP_KEY } from "../../ipc/api-types";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { boardFrameRegistry } from "../board-host/BoardFrameRegistry";
import { errMessage, isRecord } from "../../shared/utils";
import {
    AUTOMATION_TIMEOUTS, FRAME_ANSWER_LIMIT_MS, NETWORK_IDLE_QUIET_MS, clampAutomationTimeout,
} from "../../shared/automation-timeouts";
import { boundedResponseBody, ensureNetworkCollector, getNetworkCollector } from "./cdp-network-collector";
import type { CdpEventHandler, CdpFeatureTarget } from "./CdpTarget";
import { compileWirePattern } from "./url-pattern";
import { restoreBrowserTestTargetState, type BoardSessionResolver } from "./cdp-page-test-features";

interface NavigationWaitState { key: string; wc: WebContents; sessionId?: string; promise: Promise<{ url: string; status: number | null }>; cancel: () => void }
interface ResponseWaitState { key: string; wc: WebContents; promise: Promise<BrowserResponseResult>; cancel: () => void }
export interface NavigationWaitRequest {
    waitUntil?: "load" | "domcontentloaded" | "networkidle";
    timeout?: number;
    kind?: "navigation" | "url";
    /** Count a load already in progress at arm time (waitForNavigation). Actions that trigger
     *  their own navigation must not: a still-committing previous load (an error page, say)
     *  would satisfy the wait with the wrong document. */
    adoptInProgress?: boolean;
    urlPattern?: string | { source: string; flags?: string };
}
const navigationWaits = new Map<string, NavigationWaitState>();
const responseWaits = new Map<string, ResponseWaitState>();

interface PendingWait<T> {
    readonly token: string;
    readonly promise: Promise<T>;
    readonly ended: boolean;
    /** The first call wins: it stops the clock and runs the cleanups. */
    finish(error?: Error, result?: T): void;
    /** Runs at once when the wait has already ended, so a late arm step leaves nothing behind. */
    onEnd(cleanup: () => void): void;
}

/** The timeout counts from here, so arming is part of it. */
function createWait<T>(timeoutMs: number, timeoutError: () => Error): PendingWait<T> {
    let resolve!: (result: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    // The wait can fail before the caller awaits it.
    promise.catch((): void => undefined);
    const cleanups: Array<() => void> = [];
    let ended = false;
    const finish = (error?: Error, result?: T): void => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        for (const cleanup of cleanups.splice(0)) cleanup();
        if (error) reject(error); else resolve(result as T);
    };
    const timer = setTimeout(() => finish(timeoutError()), timeoutMs);
    return {
        token: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        promise,
        get ended() { return ended; },
        finish,
        onEnd: (cleanup) => { if (ended) cleanup(); else cleanups.push(cleanup); },
    };
}

/**
 * Returns when `arm` has armed the wait, or when the wait has ended without it: a page that answers nothing must not
 * hold the caller. `arm` then goes on in the background and checks `wait.ended` after each await.
 */
async function armWithin<T>(wait: PendingWait<T>, wc: WebContents, arm: () => Promise<void>, cancelled: () => Error): Promise<void> {
    try {
        await Promise.race([arm(), wait.promise.then((): void => undefined, (): void => undefined)]);
    } catch (error: unknown) {
        if (wc.isDestroyed()) wait.finish(cancelled());
        if (!wait.ended) throw error;
    }
}

/** Waits for `answer`, but no longer than `ms`. */
async function answeredWithin(ms: number, answer: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([answer, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
    } finally {
        clearTimeout(timer);
    }
}

export async function armResponseWait(
    key: string,
    pattern: string | BrowserResponsePattern,
    options: BrowserResponseWaitOptions = {},
    resolveRoute: () => CdpFeatureTarget,
    resolveBoardSession: (registration: Extract<CdpFeatureTarget, { kind: "board" }>['registration']) => Promise<string | undefined>,
): Promise<string> {
    const matches = compileWirePattern(pattern, {
        stringMode: "exact", flags: "required",
        errors: {
            shape: "waitForResponse requires a URL string or RegExp.",
            invalidRegex: "waitForResponse received an invalid regular expression.",
        },
    }).test;
    const timeout = options.timeout === undefined ? AUTOMATION_TIMEOUTS.response.defaultMs : options.timeout;
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) throw new Error("waitForResponse timeout must be a positive finite number.");
    const includeBody = options.includeBody === true;
    const requestedBytes = options.maxBodyBytes ?? 64 * 1024;
    if (typeof requestedBytes !== "number" || !Number.isFinite(requestedBytes) || requestedBytes < 0) throw new Error("maxBodyBytes must be a non-negative finite number.");
    const maxBodyBytes = Math.min(Math.floor(requestedBytes), 1024 * 1024);
    const target = resolveRoute();
    const board = target.kind === "board" ? target.registration : undefined;
    const wc = target.webContents;
    if (!wc || wc.isDestroyed()) throw new Error("WebContents not found or destroyed");
    if (wc.isCrashed()) throw new Error(PAGE_CRASHED_MESSAGE);
    const cdp = target.attach(wc);
    const rootSessionId = board ? await resolveBoardSession(board) : undefined;
    if (board && !rootSessionId) throw new Error("Board frame not ready for CDP (still loading?)");
    // Everything up to the first await of the arm step runs synchronously, so the event subscription and the
    // root session's Network.enable are both issued before any trigger IPC the caller sent after
    // arming (a fast `evaluate` would otherwise fire its request while iframes are still being
    // discovered). Owned OOPIF sessions are added to `sessions` once they answer.
    const sessions: Set<string | undefined> = new Set([rootSessionId]);
    const waitMs = clampAutomationTimeout("response", timeout);
    const wait = createWait<BrowserResponseResult>(waitMs,
        () => new Error(`Timed out waiting for response after ${waitMs} ms (timeout ${waitMs} ms).`));
    const { token, promise, finish } = wait;
    const cancelled = () => new Error("Response wait was cancelled.");
    const requests = new Map<string, { url: string; response?: BrowserResponseResult }>();
    wait.onEnd(cdp.subscribeCdpEvents((method, raw, sessionId) => {
        if (!sessions.has(sessionId) || !isRecord(raw) || typeof raw.requestId !== "string") return;
        const id = `${sessionId ?? ""}\u0000${raw.requestId}`;
        if (method === "Network.requestWillBeSent") {
            const request = isRecord(raw.request) ? raw.request : {};
            requests.set(id, { url: typeof request.url === "string" ? request.url : "" });
            return;
        }
        const tracked = requests.get(id);
        if (!tracked) return;
        if (method === "Network.responseReceived" && isRecord(raw.response)) {
            const response = raw.response;
            tracked.response = {
                url: tracked.url,
                status: typeof response.status === "number" ? response.status : 0,
                statusText: typeof response.statusText === "string" ? response.statusText : "",
                headers: isRecord(response.headers) ? Object.fromEntries(Object.entries(response.headers).filter((item): item is [string, string] => typeof item[1] === "string")) : {},
                mimeType: typeof response.mimeType === "string" ? response.mimeType : "",
            };
            if (!includeBody && matches(tracked.url)) finish(undefined, tracked.response);
        } else if (method === "Network.loadingFailed") {
            if (!matches(tracked.url)) return;
            if (tracked.response) { finish(undefined, tracked.response); return; }
            finish(new Error(`Network request failed for ${tracked.url}: ${typeof raw.errorText === "string" ? raw.errorText : "unknown network error"}.`));
        } else if (method === "Network.loadingFinished" && tracked.response && matches(tracked.url)) {
            const result = tracked.response;
            if (!includeBody) { finish(undefined, result); return; }
            void cdp.send("Network.getResponseBody", { requestId: raw.requestId }, sessionId).then(bodyResult => {
                if (isRecord(bodyResult) && typeof bodyResult.body === "string") {
                    const bounded = boundedResponseBody(bodyResult.body, bodyResult.base64Encoded === true, result, maxBodyBytes);
                    if (!bounded) { finish(undefined, result); return; }
                    result.body = bounded.body;
                    if (bounded.base64Encoded) result.base64Encoded = true;
                    result.truncated = bounded.truncated;
                }
                finish(undefined, result);
            }).catch(() => finish(undefined, result));
        }
    }));
    if (board) {
        wait.onEnd(boardFrameRegistry.onRegistrationChanged((changedKey, current, previous) => {
            if (changedKey === board.key && previous === board && current !== board) {
                finish(new Error("Board frame was replaced while waiting for a response."));
            }
        }));
    }
    const onSessionEnded = (sessionId: string) => {
        if (board && sessionId === rootSessionId) {
            finish(new Error("Board frame was replaced while waiting for a response."));
            return;
        }
        if (!sessions.delete(sessionId)) return;
        const prefix = `${sessionId}\u0000`;
        for (const [id, tracked] of requests) {
            if (!id.startsWith(prefix)) continue;
            if (tracked.response && matches(tracked.url)) { finish(undefined, tracked.response); return; }
            requests.delete(id);
        }
    };
    const isBrowserTab = target.kind === "browser" && key !== APP_WINDOW_CDP_KEY;
    responseWaits.set(token, { key, wc, promise, cancel: () => finish(cancelled()) });
    const arm = async (): Promise<void> => {
        wait.onEnd(cdp.children.onEnded(onSessionEnded));
        await Promise.all([
            cdp.enableDomain("Network", rootSessionId),
            isBrowserTab ? ensureNetworkCollector(key, wc, cdp) : undefined,
        ]);
        if (wait.ended) return;
        const { frames } = await cdp.children.ownedFrames(rootSessionId);
        if (wait.ended) return;
        // A blocked frame answers nothing until it is free: it is not waited for, and joins when it answers.
        await Promise.all(frames.map(({ sessionId }) => answeredWithin(FRAME_ANSWER_LIMIT_MS,
            cdp.enableDomain("Network", sessionId).then(() => {
                if (wait.ended) return;
                sessions.add(sessionId);
                if (isBrowserTab) getNetworkCollector(key)?.sessions.add(sessionId);
            }, (): void => undefined))));
    };
    try {
        await armWithin(wait, wc, arm, cancelled);
    } catch (error: unknown) {
        finish(cancelled());
        responseWaits.delete(token);
        throw error;
    }
    return token;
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
    if (kind === "url") {
        urlMatches = compileWirePattern(request.urlPattern, {
            stringMode: "exact", flags: "optional",
            errors: {
                shape: "waitForURL requires a string or RegExp URL pattern.",
                invalidRegex: "waitForURL received an invalid regular expression.",
            },
        }).test;
    }
    const target = resolveRoute();
    const wc = target.kind === "browser" ? target.webContents : undefined;
    if (!wc || wc.isDestroyed()) throw new Error("WebContents not found or destroyed");
    if (wc.isCrashed()) return armRecoveryWait(key, wc, kind, timeout, urlMatches);
    const wait = createWait<{ url: string; status: number | null }>(timeout, () => navigationTimeoutError(kind, timeout));
    const { token, promise } = wait;
    const cancelled = () => new Error("Navigation wait was cancelled.");
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let mainFrameId: string | undefined;
    let currentUrl = "";
    let responseStatus: number | null = null;
    let committed = false;
    let navigationStarted = false;
    let domContentLoaded = false;
    let loaded = false;
    // A document committed while the wait was being armed.
    let newDocument = false;
    // For a URL wait on the document that was there at arm time, whose lifecycle events are replayed.
    let documentFromBeforeArm = false;
    // An adopted load: requests sent before the arm are not in `inFlight`, so `networkidle` asks Chromium.
    let adoptedLoad = false;
    let networkWasIdle = false;
    // CDP gives a frame's fragment apart from its URL.
    const frameUrl = (frame: Record<string, unknown>): string | undefined => typeof frame.url !== "string" ? undefined
        : typeof frame.urlFragment === "string" ? frame.url + frame.urlFragment : frame.url;
    let documentRequestId: string | undefined;
    const inFlight = new Set<string>();
    const persistentRequests = new Set<string>();
    const finish = (error?: Error) => wait.finish(error,
        { url: currentUrl, status: /^(about|data):/i.test(currentUrl) ? null : responseStatus });
    wait.onEnd(() => clearTimeout(idleTimer));
    const maybeFinish = () => {
        // An ended wait must not start an idle timer: nothing would clear it.
        if (wait.ended) return;
        if (!navigationStarted || !committed || !urlMatches(currentUrl)) return;
        if (currentUrl.startsWith("chrome-error://")) return;
        if (waitUntil === "domcontentloaded" && (domContentLoaded || currentUrl.startsWith("about:"))) finish();
        else if (waitUntil === "load" && (loaded || currentUrl.startsWith("about:"))) finish();
        else if (waitUntil === "networkidle") {
            if ((documentFromBeforeArm || adoptedLoad) && !(loaded && networkWasIdle)) return;
            if (idleTimer) clearTimeout(idleTimer);
            if (inFlight.size === 0) {
                idleTimer = setTimeout(() => {
                    if (committed && urlMatches(currentUrl) && inFlight.size === 0) finish();
                }, NETWORK_IDLE_QUIET_MS);
            }
        }
    };
    const eventHandler: CdpEventHandler = (method, raw, sessionId) => {
        if (sessionId !== undefined) return;
        if (!isRecord(raw)) return;
        if (method === "Page.frameStartedLoading") {
            if (typeof raw.frameId !== "string" || (mainFrameId && raw.frameId !== mainFrameId)) return;
            navigationStarted = true;
        } else if (method === "Page.frameNavigated") {
            const frame = raw.frame;
            if (!isRecord(frame) || typeof frame.id !== "string" || frame.parentId !== undefined) return;
            mainFrameId = frame.id;
            currentUrl = frameUrl(frame) ?? currentUrl;
            committed = true;
            newDocument = true;
            navigationStarted = true;
            domContentLoaded = false;
            loaded = false;
            documentFromBeforeArm = false;
            adoptedLoad = false;
            networkWasIdle = false;
            maybeFinish();
        } else if (method === "Page.navigatedWithinDocument") {
            if (typeof raw.frameId !== "string" || (mainFrameId && raw.frameId !== mainFrameId)) return;
            currentUrl = typeof raw.url === "string" ? raw.url : currentUrl;
            committed = true;
            navigationStarted = true;
            responseStatus = null;
            // A replayed document has truthful flags: it may still be loading.
            if (!documentFromBeforeArm) {
                domContentLoaded = true;
                loaded = true;
            }
            maybeFinish();
        } else if (method === "Page.lifecycleEvent") {
            if (typeof raw.frameId !== "string" || (mainFrameId && raw.frameId !== mainFrameId)) return;
            if (raw.name === "DOMContentLoaded") domContentLoaded = true;
            if (raw.name === "load") loaded = true;
            if (raw.name === "networkIdle") networkWasIdle = true;
            maybeFinish();
        } else if (method === "Page.loadEventFired") {
            loaded = true;
            maybeFinish();
        } else if (method === "Network.requestWillBeSent") {
            if (typeof raw.requestId !== "string") return;
            const type = raw.type;
            if (type === "Document" && (mainFrameId === undefined || raw.frameId === mainFrameId)) {
                inFlight.clear();
                persistentRequests.clear();
                documentRequestId = raw.requestId;
                responseStatus = null;
            }
            if (type === "WebSocket" || type === "EventSource") persistentRequests.add(raw.requestId);
            else inFlight.add(raw.requestId);
            if (idleTimer) clearTimeout(idleTimer);
        } else if (method === "Network.responseReceived") {
            if (raw.requestId === documentRequestId && isRecord(raw.response) && typeof raw.response.status === "number") {
                responseStatus = raw.response.status;
            }
        } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
            if (typeof raw.requestId !== "string") return;
            if (method === "Network.loadingFailed" && raw.requestId === documentRequestId) {
                const errorText = typeof raw.errorText === "string" ? raw.errorText : "Unknown network error";
                finish(new Error(`Main-frame navigation failed: ${errorText}`));
                return;
            }
            inFlight.delete(raw.requestId);
            persistentRequests.delete(raw.requestId);
            maybeFinish();
        }
    };
    wait.onEnd(onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)), { events: ["render-process-gone"] }));
    navigationWaits.set(token, { key, wc, promise, cancel: () => wait.finish(cancelled()) });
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
        const before = await wc.debugger.sendCommand("Page.getFrameTree");
        if (wait.ended) return;
        if (isRecord(before) && isRecord(before.frameTree) && isRecord(before.frameTree.frame)
            && typeof before.frameTree.frame.id === "string") {
            mainFrameId = before.frameTree.frame.id;
            if (kind === "url" && !committed) documentFromBeforeArm = true;
        }
        await wc.debugger.sendCommand("Page.setLifecycleEventsEnabled", { enabled: true });
        if (wait.ended) return;
        const tree = await wc.debugger.sendCommand("Page.getFrameTree");
        if (wait.ended) return;
        const adopt = kind === "navigation" && request.adoptInProgress === true;
        if (isRecord(tree) && isRecord(tree.frameTree) && isRecord(tree.frameTree.frame)
            && typeof tree.frameTree.frame.id === "string") {
            mainFrameId = tree.frameTree.frame.id;
            currentUrl = frameUrl(tree.frameTree.frame) ?? currentUrl;
            // Enabling lifecycle events replays the current document's events, so `loaded` is already true
            // when that document finished loading. A load in progress then belongs to a new navigation that
            // has not committed yet; adopting it would resolve with the previous document's URL.
            committed = adopt && (newDocument || (wc.isLoading() && !loaded));
            navigationStarted = committed;
            adoptedLoad = committed && !newDocument;
        }
        if (kind === "url" && urlMatches(currentUrl)) {
            committed = true;
            navigationStarted = true;
            maybeFinish();
        } else if (adopt && newDocument) {
            // Its events may all have arrived already.
            maybeFinish();
        }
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

function navigationTimeoutError(kind: "navigation" | "url", timeout: number): Error {
    return new Error(`Timed out waiting for ${kind === "url" ? "URL match" : "navigation"} after ${timeout} ms (timeout ${timeout} ms).`);
}

/**
 * The wait for a page that has crashed: there is no process to attach to, so it follows the events of the
 * contents. Every `waitUntil` resolves at load stop.
 */
function armRecoveryWait(
    key: string,
    wc: WebContents,
    kind: "navigation" | "url",
    timeout: number,
    urlMatches: (url: string) => boolean,
): string {
    const wait = createWait<{ url: string; status: number | null }>(timeout, () => navigationTimeoutError(kind, timeout));
    const { token, promise, finish } = wait;
    let committed: { url: string; status: number | null } | undefined;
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

export async function awaitNavigationWait(token: string): Promise<{ url: string; status: number | null }> {
    const state = navigationWaits.get(token);
    if (!state) throw new Error("Navigation wait token is missing or expired.");
    try { return await state.promise; } finally { navigationWaits.delete(token); }
}

export async function awaitResponseWait(token: string): Promise<BrowserResponseResult> {
    const state = responseWaits.get(token);
    if (!state) throw new Error("Response wait token is missing or expired.");
    try { return await state.promise; } finally { responseWaits.delete(token); }
}

/** Cancels without deleting: the caller's `await…Wait` takes the entry and gets the reason. */
export function clearKey(key: string): void {
    for (const wait of navigationWaits.values()) if (wait.key === key) wait.cancel();
    for (const wait of responseWaits.values()) if (wait.key === key) wait.cancel();
}

export function onTargetDetached(wc: WebContents): void {
    for (const wait of responseWaits.values()) if (wait.wc === wc) wait.cancel();
    for (const wait of navigationWaits.values()) if (wait.wc === wc) wait.cancel();
}
