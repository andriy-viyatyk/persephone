import { BrowserWindow } from "electron";
import type { WebContents } from "electron";
import { RendererRpcChannel, type RendererRpcMethod, type RendererRpcMethods, type RendererRpcReply } from "../../ipc/renderer-rpc";
import { PendingRequests } from "../../shared/pending-requests";
import { codedError, isCoded } from "../../shared/coded-error";
import { abortable } from "../../shared/abortable";
import { fromWireError } from "../../shared/wire-error";
import { errMessage } from "../../shared/utils";
import { DEFAULT_BRIDGE_TIMEOUT_MS } from "../../shared/automation-timeouts";
import { openWindows } from "../windows/open-windows";
import { guardedIpcOn } from "./ipc-sender-guard";
import { onWebContentsGone } from "./webcontents-lifetime";

const REQUEST_TIMEOUT_MS = DEFAULT_BRIDGE_TIMEOUT_MS;
/** Pass when the caller owns the deadline and supplies a signal; undefined keeps the 30 s default. */
export const RENDERER_REQUEST_NO_TIMEOUT = 0;
export const RENDERER_REQUEST_TIMEOUT_MESSAGE = "Request timeout";

export type RendererRpcTarget = { windowIndex?: number } | { webContents: WebContents };

interface PendingMeta {
    startedAt: number;
    method: RendererRpcMethod;
    webContentsId: number;
}

let ipcInitialized = false;
let requestIdGen = 0;
const pendingRequests = new PendingRequests<RendererRpcReply, PendingMeta, string>({
    nextId: () => `rpc_${++requestIdGen}`,
    timeoutError: () => codedError("timeout", RENDERER_REQUEST_TIMEOUT_MESSAGE),
    abortError: (reason) => reason ?? codedError("cancelled"),
});
const webContentsDisposers = new Map<number, () => void>();
/** Renderers that are not `openWindows` records (browser-session windows), addressed by `{ webContents }`. */
const extraTargets = new Map<WebContents, Promise<void>>();

/** Lets `requestRenderer({ webContents })` reach a renderer outside `openWindows`; `whenReady` gates delivery. */
export function registerRendererRpcTarget(contents: WebContents, whenReady: Promise<void>): () => void {
    extraTargets.set(contents, whenReady);
    return () => { if (extraTargets.get(contents) === whenReady) extraTargets.delete(contents); };
}

function ensureReplyListener(): void {
    if (ipcInitialized) return;
    ipcInitialized = true;
    guardedIpcOn(RendererRpcChannel.reply, (event, requestId: string, reply: RendererRpcReply) => {
        pendingRequests.settle(requestId, reply, (meta) => meta.webContentsId === event.sender.id);
    });
}

function sendCancel(webContents: WebContents, id: string): void {
    try {
        if (!webContents.isDestroyed()) webContents.send(RendererRpcChannel.cancel, id);
    } catch { /* Renderer exited. */ }
}

function trackWebContents(webContents: WebContents): void {
    const id = webContents.id;
    if (webContentsDisposers.has(id)) return;
    // A reply can only come from the document that got the request.
    const dispose = onWebContentsGone(webContents, (event) => {
        webContentsDisposers.get(id)?.();
        webContentsDisposers.delete(id);
        pendingRequests.failWhere(
            (meta) => meta.webContentsId === id,
            codedError("window-unavailable", event === "did-navigate"
                ? "The renderer window reloaded before it replied."
                : "The renderer window closed before it replied."),
        );
    }, { events: ["destroyed", "render-process-gone", "did-navigate"] });
    webContentsDisposers.set(id, dispose);
}

export function hasRecentRendererRequest(windowMs = 5000): boolean {
    const now = Date.now();
    return pendingRequests.some((meta) => meta.method !== "capabilityOpen" && now - meta.startedAt <= windowMs);
}

async function waitForWindow(index: number, timeoutMs: number | undefined, signal?: AbortSignal): Promise<void> {
    try {
        await openWindows.waitUntilReady(index, { signal, timeoutMs });
    } catch (error: unknown) {
        if (signal?.aborted || !isCoded(error) || error.code !== "timeout") throw error;
        throw codedError("timeout", RENDERER_REQUEST_TIMEOUT_MESSAGE);
    }
}

/**
 * `signal` aborts the request locally and tells the renderer handler to stop.
 * `timeoutMs` defaults to 30 seconds; pass RENDERER_REQUEST_NO_TIMEOUT when the caller owns the
 * deadline and supplies a signal.
 */
export async function requestRenderer<M extends RendererRpcMethod>(
    method: M,
    params: RendererRpcMethods[M]["params"],
    target?: RendererRpcTarget,
    timeoutMs?: number,
    signal?: AbortSignal,
): Promise<RendererRpcMethods[M]["result"]> {
    if (signal?.aborted) throw signal.reason ?? codedError("cancelled");
    ensureReplyListener();

    const targetWebContents = target && "webContents" in target ? target.webContents : undefined;
    const windowIndex = targetWebContents ? undefined : target && "windowIndex" in target ? target.windowIndex : undefined;
    const extraReady = targetWebContents ? extraTargets.get(targetWebContents) : undefined;
    const windowData = extraReady ? undefined : targetWebContents
        ? openWindows.allWindowData().find((entry) => entry.window?.window === BrowserWindow.fromWebContents(targetWebContents))
        : windowIndex !== undefined
            ? openWindows.findWindowDataByIndex(windowIndex)
            : openWindows.allWindowData().find((entry) => !entry.boardRoot && entry.window);

    if (!windowData && !extraReady) {
        throw codedError("window-unavailable", target && "webContents" in target
            ? "The Board host renderer is unavailable."
            : windowIndex !== undefined ? `Window ${windowIndex} does not exist` : "No renderer window available");
    }
    if (windowData && !windowData.window) {
        throw codedError("window-unavailable", `Window ${windowIndex} is closed. Use windows[${windowIndex}].open() to reopen it first.`);
    }
    // The wait for a starting renderer counts against the timeout and obeys the signal.
    const limit = timeoutMs ?? REQUEST_TIMEOUT_MS;
    const startedAt = Date.now();
    if (extraReady) await (signal ? abortable(extraReady, signal) : extraReady);
    else if (windowData) await waitForWindow(windowData.index, limit || undefined, signal);
    if (signal?.aborted) throw signal.reason ?? codedError("cancelled");

    const webContents = extraReady ? targetWebContents : windowData?.window?.window.webContents;
    if (!webContents) throw codedError("window-unavailable", "No renderer window available");
    if (targetWebContents && webContents !== targetWebContents) {
        throw codedError("window-unavailable", "The Board host renderer is unavailable.");
    }
    trackWebContents(webContents);
    const remaining = limit ? Math.max(1, limit - (Date.now() - startedAt)) : RENDERER_REQUEST_NO_TIMEOUT;
    const { id, promise } = pendingRequests.create(remaining, signal, {
        meta: { startedAt: Date.now(), method, webContentsId: webContents.id },
    });
    void promise.catch((): void => undefined);
    try {
        webContents.send(RendererRpcChannel.request, id, method, params);
    } catch (error: unknown) {
        const sendError = codedError("window-unavailable", errMessage(error, "Renderer is unavailable."));
        pendingRequests.fail(id, sendError);
        throw sendError;
    }
    let reply: RendererRpcReply;
    try { reply = await promise; }
    catch (error: unknown) { sendCancel(webContents, id); throw error; }
    if (reply.ok === false) throw fromWireError(reply.error);
    return reply.result as RendererRpcMethods[M]["result"];
}

export function cancelRendererRequests(message: string): void {
    pendingRequests.failWhere((meta) => meta.method === "mcpCall", codedError("cancelled", message));
}
