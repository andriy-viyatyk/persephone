/** Response waits (`waitForResponse`). Navigation waits are in `cdp-navigation-wait.ts`. */
import type { WebContents } from "electron";
import type { BrowserResponsePattern, BrowserResponseResult, BrowserResponseWaitOptions } from "../../ipc/browser-ipc";
import { APP_WINDOW_CDP_KEY } from "../../ipc/api-types";
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import { boardFrameRegistry } from "../board-host/BoardFrameRegistry";
import { isRecord } from "../../shared/utils";
import { AUTOMATION_TIMEOUTS, FRAME_ANSWER_LIMIT_MS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { boundedResponseBody, ensureNetworkCollector, getNetworkCollector } from "./cdp-network-collector";
import type { CdpFeatureTarget } from "./CdpTarget";
import { armWithin, createWait } from "./cdp-pending-wait";
import { compileWirePattern } from "./url-pattern";

interface ResponseWaitState { key: string; wc: WebContents; promise: Promise<BrowserResponseResult>; cancel: () => void }
const responseWaits = new Map<string, ResponseWaitState>();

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
    const compiled = compileWirePattern(pattern, {
        errors: {
            shape: "waitForResponse requires a URL string or RegExp.",
            invalidRegex: "waitForResponse received an invalid regular expression.",
        },
    });
    const matches = compiled.test;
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
    const requests = new Map<string, { url: string; response?: BrowserResponseResult }>();
    let unmatched = 0;
    // What the wait saw, without any URL of the page.
    const notMatched = (): string => {
        const pending = [...requests.values()].find(request => matches(request.url));
        if (pending) return pending.response ? "A matching response arrived, but its body did not finish loading."
            : "A matching request has no response yet.";
        return `Responses that arrived and did not match: ${unmatched}.`;
    };
    const wait = createWait<BrowserResponseResult>(waitMs, () => new Error(
        `Timed out waiting for response after ${waitMs} ms (timeout ${waitMs} ms). Pattern ${compiled.description}. ${notMatched()}`));
    const { token, promise, finish } = wait;
    const cancelled = () => new Error("Response wait was cancelled.");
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
            if (!matches(tracked.url)) unmatched++;
            else if (!includeBody) finish(undefined, tracked.response);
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

export async function awaitResponseWait(token: string): Promise<BrowserResponseResult> {
    const state = responseWaits.get(token);
    if (!state) throw new Error("Response wait token is missing or expired.");
    try { return await state.promise; } finally { responseWaits.delete(token); }
}

/** Cancels without deleting: the caller's `awaitResponseWait` takes the entry and gets the reason. */
export function clearKey(key: string): void {
    for (const wait of responseWaits.values()) if (wait.key === key) wait.cancel();
}

export function onTargetDetached(wc: WebContents): void {
    for (const wait of responseWaits.values()) if (wait.wc === wc) wait.cancel();
}
