/**
 * Network request logger for browser webview sessions.
 *
 * Captures HTTP/HTTPS request and response metadata. Logs are stored per page
 * (registration key: tabId/internalTabId) and exposed to the renderer
 * via IPC. Cleared automatically when the webview is unregistered.
 *
 * The session listeners that feed this log are in session-request-hooks.ts. Agents read only
 * `networkLogs.forAgent`, which skips private pages.
 */
import { performance } from "node:perf_hooks";
import { type NetworkLogEntry, type NetworkLogOptions } from "../../ipc/browser-ipc";
import { PageNetworkLog } from "./PageNetworkLog";

const MAX_BODY_SIZE = 100 * 1024; // 100 KB — skip larger bodies

export interface NetworkOutcome {
    pageId: string | null;
    editorId: string;
    popupId?: string;
    method: string;
    url: string;
    resourceType: string;
    startedAt: string;
    elapsedMs: number;
    statusCode?: number;
    error?: string;
}
interface PendingNetworkOutcome {
    registrationKey: string;
    attribution: { pageId?: string; editorId: string; popupId?: string };
    startedAt: string;
    startTick: number;
}
const pendingNetworkOutcomes = new Map<string, PendingNetworkOutcome>();
const networkLogListeners = new Set<(outcome: NetworkOutcome) => void>();

/** What the logger needs to know about the page behind a webContents. Resolved by `browser/page-owner.ts`. */
export interface NetworkLogPage {
    /** `<editorId>/<internalTabId>` for a tab, `<editorId>/<popupId>` for a popup. */
    readonly key: string;
    readonly editorId: string;
    readonly pageId?: string;
    readonly popupId?: string;
    /** Read only when a log is created. */
    readonly isPrivate: boolean;
}

type ResponseBodyFields = { responseBody: string; responseBodyBase64Encoded: boolean; responseBodyTruncated: boolean };
let resolvePage: (webContentsId: number) => NetworkLogPage | undefined = () => undefined;
let resolveResponseBodies: (key: string, entries: NetworkLogEntry[], maxBodyBytes: number) => Promise<Map<number, ResponseBodyFields>> = async () => new Map();

/** One log per page (registration key). */
const logs = new Map<string, PageNetworkLog>();

function logFor(key: string, page: NetworkLogPage | undefined): PageNetworkLog {
    let log = logs.get(key);
    if (!log) {
        // A log whose page nobody knows is private.
        log = new PageNetworkLog(key, page?.key === key ? page.isPrivate : true);
        logs.set(key, log);
    }
    return log;
}

function pageOf(webContentsId: number | undefined): NetworkLogPage | undefined {
    return webContentsId != null ? resolvePage(webContentsId) : undefined;
}

export interface NetworkLoggerStartDependencies {
    resolvePage: (webContentsId: number) => NetworkLogPage | undefined;
    resolveResponseBodies: (key: string, entries: NetworkLogEntry[], maxBodyBytes: number) => Promise<Map<number, ResponseBodyFields>>;
}

/** Decode request body from uploadData. Returns undefined if empty or too large. */
function decodeBody(uploadData?: Electron.UploadData[]): string | undefined {
    if (!uploadData || uploadData.length === 0) return undefined;
    try {
        const buffers = uploadData.filter(d => d.bytes).map(d => d.bytes);
        if (buffers.length === 0) return undefined;
        const totalSize = buffers.reduce((sum, b) => sum + b.length, 0);
        if (totalSize > MAX_BODY_SIZE) return undefined;
        return Buffer.concat(buffers).toString("utf-8");
    } catch {
        return undefined;
    }
}

/** Record a request in its page's log. `requestHeaders` is what may be stored and shown. */
export function logRequest(details: Electron.OnBeforeSendHeadersListenerDetails, requestHeaders: Record<string, string>): void {
    const page = pageOf(details.webContentsId);
    if (!page) return;

    const entry: NetworkLogEntry = {
        id: details.id,
        url: details.url,
        method: details.method,
        resourceType: details.resourceType,
        referrer: details.referrer,
        timestamp: details.timestamp,
        requestHeaders,
        requestBody: decodeBody(details.uploadData),
    };

    logFor(page.key, page).add(entry, true);
}

function requestOutcomeKey(webContentsId: number, requestId: number): string { return `${webContentsId}/${requestId}`; }

export function captureNetworkStart(details: Electron.OnBeforeSendHeadersListenerDetails): void {
    if (!networkLogListeners.size || details.webContentsId == null) return;
    const page = resolvePage(details.webContentsId);
    if (!page) return;
    pendingNetworkOutcomes.set(requestOutcomeKey(details.webContentsId, details.id), {
        registrationKey: page.key,
        attribution: { pageId: page.pageId, editorId: page.editorId, popupId: page.popupId },
        startedAt: new Date().toISOString(), startTick: performance.now(),
    });
}

function publishNetworkOutcome(details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails, outcome: { statusCode?: number; error?: string }): void {
    if (details.webContentsId == null) return;
    const key = requestOutcomeKey(details.webContentsId, details.id);
    const pending = pendingNetworkOutcomes.get(key);
    if (!pending) return;
    pendingNetworkOutcomes.delete(key);
    const record: NetworkOutcome = {
        pageId: pending.attribution.pageId ?? null,
        editorId: pending.attribution.editorId,
        ...(pending.attribution.popupId === undefined ? {} : { popupId: pending.attribution.popupId }),
        method: details.method,
        url: details.url,
        resourceType: details.resourceType,
        startedAt: pending.startedAt,
        elapsedMs: Math.max(0, performance.now() - pending.startTick),
        ...outcome,
    };
    for (const listener of networkLogListeners) listener(record);
}

/** Every request, private pages included: for the test-instance log only. */
export function subscribeNetworkLog(listener: (outcome: NetworkOutcome) => void): () => void {
    networkLogListeners.add(listener);
    return () => networkLogListeners.delete(listener);
}

export function recordCompleted(details: Electron.OnCompletedListenerDetails): void {
    publishNetworkOutcome(details, { statusCode: details.statusCode });
    const page = pageOf(details.webContentsId);
    if (!page) return;
    logs.get(page.key)?.complete(details.id, {
        statusCode: details.statusCode,
        statusLine: details.statusLine,
        responseHeaders: details.responseHeaders,
        fromCache: details.fromCache,
    });
}

export function recordFailed(details: Electron.OnErrorOccurredListenerDetails): void {
    publishNetworkOutcome(details, { error: details.error });
    const page = pageOf(details.webContentsId);
    if (!page) return;
    logs.get(page.key)?.complete(details.id, { error: details.error });
}

let nextRoutedRequestId = -1;

/**
 * Record a request a page route (`cdp/cdp-request-routes.ts`) answered itself with a fulfil or an abort: such a request
 * never reaches the session's webRequest listeners, so without this it would be missing from `networkRequests()` and
 * the failure bundle. Metadata only — the routed body and response headers are never stored. Ids are negative so they
 * cannot collide with webRequest ids (and never match a CDP response body).
 */
export function recordRoutedRequest(key: string, webContentsId: number, request: { url: string; method: string; resourceType: string; statusCode?: number; error?: string }): void {
    logFor(key, resolvePage(webContentsId)).add({
        id: nextRoutedRequestId--,
        url: request.url,
        method: request.method,
        resourceType: request.resourceType.toLowerCase(),
        referrer: "",
        timestamp: Date.now(),
        requestHeaders: {},
        requestBody: undefined,
        ...(request.statusCode === undefined ? {} : { statusCode: request.statusCode, statusLine: `HTTP/1.1 ${request.statusCode} (routed)` }),
        ...(request.error === undefined ? {} : { error: request.error }),
    }, false);
}

/** Clear one page's log, when its guest or popup is removed. */
export function clearNetworkLog(key: string): void {
    logs.delete(key);
    for (const [requestKey, request] of pendingNetworkOutcomes) {
        if (request.registrationKey === key) pendingNetworkOutcomes.delete(requestKey);
    }
}

export interface NetworkLogMetadata {
    id: number;
    url: string;
    method: string;
    resourceType: string;
    referrer: string;
    timestamp: number;
    statusCode?: number;
    statusLine?: string;
    fromCache?: boolean;
    error?: string;
}

/** A private log behaves exactly like an unknown key. */
function agentVisibleLog(key: string): PageNetworkLog | undefined {
    const log = logs.get(key);
    return log && !log.isPrivate ? log : undefined;
}

/** The two readers. A new reader of the logs picks one of them. */
export const networkLogs = {
    /** The app window: every log, with headers and (on request) bodies. */
    async forHost(key: string, options: NetworkLogOptions = {}) {
        const entries = logs.get(key)?.entries ?? [];
        if (!options.includeBodies) return entries.map(entry => ({ ...entry }));
        const requestedLimit = options.maxBodyBytes ?? 64 * 1024;
        const maxBodyBytes = Number.isFinite(requestedLimit) ? Math.max(0, Math.min(1024 * 1024, Math.floor(requestedLimit))) : 64 * 1024;
        const bodies = await resolveResponseBodies(key, entries, maxBodyBytes);
        return entries.map(entry => ({ ...entry, ...(bodies.get(entry.id) ?? {}) }));
    },
    /** Agents. A private log behaves exactly like an unknown key. Metadata only; no headers or bodies. */
    forAgent: {
        getSnapshot: (): { keys: Array<{ key: string; count: number }> } => {
            return { keys: [...logs].filter(([, log]) => !log.isPrivate).map(([key, log]) => ({ key, count: log.entries.length })) };
        },
        get: (key: string, limit = 20): NetworkLogMetadata[] => {
            const entries = agentVisibleLog(key)?.entries ?? [];
            const boundedLimit = Math.max(0, Math.min(200, Math.floor(limit)));
            return entries.slice(-boundedLimit).map(({ id, url, method, resourceType, referrer, timestamp, statusCode, statusLine, fromCache, error }) => ({
                id,
                url,
                method,
                resourceType,
                referrer,
                timestamp,
                ...(statusCode === undefined ? {} : { statusCode }),
                ...(statusLine === undefined ? {} : { statusLine }),
                ...(fromCache === undefined ? {} : { fromCache }),
                ...(error === undefined ? {} : { error }),
            }));
        },
        clear: (key: string): void => {
            if (agentVisibleLog(key)) clearNetworkLog(key);
        },
    },
};

/** Initialize network logging. Call once during app startup. */
export function initNetworkLogger(dependencies: NetworkLoggerStartDependencies): void {
    resolvePage = dependencies.resolvePage;
    resolveResponseBodies = dependencies.resolveResponseBodies;
}
