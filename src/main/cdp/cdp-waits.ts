import type { WebContents } from "electron";
import type { BrowserResponsePattern, BrowserResponseResult, BrowserResponseWaitOptions } from "../../ipc/browser-ipc";
import { APP_WINDOW_CDP_KEY } from "../../ipc/api-types";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { boardFrameRegistry } from "../board-host/BoardFrameRegistry";
import { errMessage, isRecord } from "../../shared/utils";
import { AUTOMATION_TIMEOUTS, NETWORK_IDLE_QUIET_MS, clampAutomationTimeout } from "../../shared/automation-timeouts";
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
    // Everything up to the first await below runs synchronously, so the event subscription and the
    // root session's Network.enable are both issued before any trigger IPC the caller sent after
    // arming (a fast `evaluate` would otherwise fire its request while iframes are still being
    // discovered). Owned OOPIF sessions are added to `sessions` once attached.
    const sessions: Set<string | undefined> = new Set([rootSessionId]);
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let resolve!: (result: BrowserResponseResult) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<BrowserResponseResult>((done, fail) => { resolve = done; reject = fail; });
    // The wait can fail before the caller awaits it.
    promise.catch((): void => undefined);
    const requests = new Map<string, { url: string; response?: BrowserResponseResult }>();
    let cleanupEvent = () => {};
    let cleanupRegistration = () => {};
    let cleanupEnded = () => {};
    let settled = false;
    const finish = (error?: Error, result?: BrowserResponseResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupEvent();
        cleanupRegistration();
        cleanupEnded();
        if (error) reject(error); else if (result) resolve(result);
    };
    const waitMs = clampAutomationTimeout("response", timeout);
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for response after ${waitMs} ms (timeout ${waitMs} ms).`)), waitMs);
    cleanupEvent = cdp.subscribeCdpEvents((method, raw, sessionId) => {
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
    });
    if (board) {
        cleanupRegistration = boardFrameRegistry.onRegistrationChanged((changedKey, current, previous) => {
            if (changedKey === board.key && previous === board && current !== board) {
                finish(new Error("Board frame was replaced while waiting for a response."));
            }
        });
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
    try {
        cleanupEnded = cdp.children.onEnded(onSessionEnded);
        await Promise.all([
            cdp.enableDomain("Network", rootSessionId),
            isBrowserTab ? ensureNetworkCollector(key, wc, cdp) : undefined,
        ]);
        for (const { sessionId } of (await cdp.children.ownedFrames(rootSessionId)).frames) {
            try { await cdp.enableDomain("Network", sessionId); }
            catch { continue; }
            sessions.add(sessionId);
            if (isBrowserTab) getNetworkCollector(key)?.sessions.add(sessionId);
        }
    } catch (error: unknown) {
        finish(new Error("Response wait was cancelled."));
        throw error;
    }
    responseWaits.set(token, { key, wc, promise, cancel: () => finish(new Error("Response wait was cancelled.")) });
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
    // The navigation this wait watches starts outside CDP (a webview reload or loadURL), so cdpSend's
    // restore would come after the new document. After a re-attach, re-arm init scripts and routes first (US-2404).
    await restoreBrowserTestTargetState(key, wc, target, resolveBoardSession);
    const cdp = target.attach(wc);
    await ensureNetworkCollector(key, wc, cdp);
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let settle!: (result: { url: string; status: number | null }) => void;
    let fail!: (error: Error) => void;
    const promise = new Promise<{ url: string; status: number | null }>((resolve, reject) => { settle = resolve; fail = reject; });
    // The wait can fail before the caller awaits it.
    promise.catch((): void => undefined);
    let cleanupEvent = () => {};
    let cleanupCrash = () => {};
    const timer: { id?: ReturnType<typeof setTimeout> } = {};
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let mainFrameId: string | undefined;
    let currentUrl = "";
    let responseStatus: number | null = null;
    let committed = false;
    let navigationStarted = false;
    let domContentLoaded = false;
    let loaded = false;
    // For a URL wait on the document that was there at arm time, whose lifecycle events are replayed.
    let documentFromBeforeArm = false;
    let networkWasIdle = false;
    // CDP gives a frame's fragment apart from its URL.
    const frameUrl = (frame: Record<string, unknown>): string | undefined => typeof frame.url !== "string" ? undefined
        : kind === "url" && typeof frame.urlFragment === "string" ? frame.url + frame.urlFragment : frame.url;
    let documentRequestId: string | undefined;
    const inFlight = new Set<string>();
    const persistentRequests = new Set<string>();
    const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer.id) clearTimeout(timer.id);
        if (idleTimer) clearTimeout(idleTimer);
        cleanupEvent();
        cleanupCrash();
        if (error) fail(error);
        else settle({ url: currentUrl, status: /^(about|data):/i.test(currentUrl) ? null : responseStatus });
    };
    const maybeFinish = () => {
        if (!navigationStarted || !committed || !urlMatches(currentUrl)) return;
        if (currentUrl.startsWith("chrome-error://")) return;
        if (waitUntil === "domcontentloaded" && (domContentLoaded || currentUrl.startsWith("about:"))) finish();
        else if (waitUntil === "load" && (loaded || currentUrl.startsWith("about:"))) finish();
        else if (waitUntil === "networkidle") {
            if (documentFromBeforeArm && !(loaded && networkWasIdle)) return;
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
            navigationStarted = true;
            domContentLoaded = false;
            loaded = false;
            documentFromBeforeArm = false;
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
    cleanupEvent = cdp.subscribeCdpEvents(eventHandler);
    cleanupCrash = onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)), { events: ["render-process-gone"] });
    navigationWaits.set(token, { key, wc, promise, cancel: () => finish(new Error("Navigation wait was cancelled.")) });
    try {
        await cdp.enableDomain("Page");
        await cdp.enableDomain("Network");
        if (kind === "url") {
            // Knowing the main frame first keeps replayed child-frame events out.
            const before = await wc.debugger.sendCommand("Page.getFrameTree");
            if (!committed && isRecord(before) && isRecord(before.frameTree) && isRecord(before.frameTree.frame)
                && typeof before.frameTree.frame.id === "string") {
                mainFrameId = before.frameTree.frame.id;
                documentFromBeforeArm = true;
            }
        }
        await wc.debugger.sendCommand("Page.setLifecycleEventsEnabled", { enabled: true });
        const tree = await wc.debugger.sendCommand("Page.getFrameTree");
        if (isRecord(tree) && isRecord(tree.frameTree) && isRecord(tree.frameTree.frame)
            && typeof tree.frameTree.frame.id === "string") {
            mainFrameId = tree.frameTree.frame.id;
            currentUrl = frameUrl(tree.frameTree.frame) ?? currentUrl;
            // Enabling lifecycle events replays the current document's events, so `loaded` is already true
            // when that document finished loading. A load in progress then belongs to a new navigation that
            // has not committed yet; adopting it would resolve with the previous document's URL.
            committed = kind === "navigation" && request.adoptInProgress === true && wc.isLoading() && !loaded;
            navigationStarted = committed;
        }
    } catch (error: unknown) {
        finish(new Error(`Could not arm navigation wait: ${errMessage(error)}`));
        navigationWaits.delete(token);
        throw error;
    }
    // Armed before maybeFinish can start the idle timer; finish clears both.
    if (!settled) timer.id = setTimeout(() => finish(navigationTimeoutError(kind, timeout)), timeout);
    if (kind === "url" && urlMatches(currentUrl)) {
        committed = true;
        navigationStarted = true;
        maybeFinish();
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
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    let settle!: (result: { url: string; status: number | null }) => void;
    let fail!: (error: Error) => void;
    const promise = new Promise<{ url: string; status: number | null }>((resolve, reject) => { settle = resolve; fail = reject; });
    // The wait can fail before the caller awaits it.
    promise.catch((): void => undefined);
    let committed: { url: string; status: number | null } | undefined;
    let settled = false;
    const onNavigate = (_event: unknown, url: string, httpResponseCode: number): void => {
        committed = { url, status: httpResponseCode > 0 ? httpResponseCode : null };
    };
    const onStopLoading = (): void => {
        if (committed && urlMatches(committed.url)) finish(undefined, committed);
    };
    const onFail = (_event: unknown, errorCode: number, description: string, _url: string, isMainFrame: boolean): void => {
        if (isMainFrame && errorCode !== -3) finish(new Error(`Main-frame navigation failed: ${description}`));
    };
    const stopWatching = onWebContentsGone(wc, () => finish(new Error(PAGE_CRASHED_MESSAGE)),
        { events: ["render-process-gone", "destroyed"] });
    const finish = (error?: Error, result?: { url: string; status: number | null }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stopWatching();
        if (!wc.isDestroyed()) {
            wc.removeListener("did-navigate", onNavigate);
            wc.removeListener("did-stop-loading", onStopLoading);
            wc.removeListener("did-fail-provisional-load", onFail);
        }
        if (error) fail(error); else if (result) settle(result);
    };
    const timer = setTimeout(() => finish(navigationTimeoutError(kind, timeout)), timeout);
    wc.on("did-navigate", onNavigate);
    wc.on("did-stop-loading", onStopLoading);
    wc.on("did-fail-provisional-load", onFail);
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

export function clearKey(key: string): void {
    for (const [token, wait] of navigationWaits) {
        if (wait.key !== key) continue;
        navigationWaits.delete(token);
        wait.cancel();
    }
    for (const [token, wait] of responseWaits) {
        if (wait.key !== key) continue;
        responseWaits.delete(token);
        wait.cancel();
    }
}

export function onTargetDetached(wc: WebContents): void {
    for (const [token, wait] of responseWaits) {
        if (wait.wc !== wc) continue;
        responseWaits.delete(token);
        wait.cancel();
    }
    for (const [token, wait] of navigationWaits) {
        if (wait.wc !== wc) continue;
        navigationWaits.delete(token);
        wait.cancel();
    }
}
