import type { WebContents } from "electron";
import { isRecord } from "../../shared/utils";
import type { CdpTarget } from "./CdpTarget";

interface NetworkRequestRecord {
    sessionId?: string;
    requestId: string;
    url: string;
    method: string;
    wallTime?: number;
    response?: { status: number; statusText: string; headers: Record<string, string>; mimeType: string };
    finished: boolean;
}

export interface NetworkCollector { wc: WebContents; records: NetworkRequestRecord[]; sessions: Set<string | undefined>; cleanup: () => void; ready?: Promise<void> }
const networkCollectors = new Map<string, NetworkCollector>();

function rememberNetworkRecord(collector: NetworkCollector, record: NetworkRequestRecord): void {
    const existingIndex = collector.records.findIndex(item => item.sessionId === record.sessionId && item.requestId === record.requestId);
    if (existingIndex >= 0) collector.records.splice(existingIndex, 1);
    collector.records.push(record);
    if (collector.records.length > 200) collector.records.splice(0, collector.records.length - 200);
}

export async function ensureNetworkCollector(key: string, wc: WebContents, cdp: CdpTarget): Promise<void> {
    const existing = networkCollectors.get(key);
    if (existing) return existing.ready;
    const collector: NetworkCollector = { wc, records: [], sessions: new Set([undefined]), cleanup: () => {} };
    collector.cleanup = cdp.subscribeCdpEvents((method, raw, sessionId) => {
        if (!isRecord(raw) || !collector.sessions.has(sessionId)) return;
        if (method === "Network.requestWillBeSent" && typeof raw.requestId === "string" && isRecord(raw.request)) {
            rememberNetworkRecord(collector, {
                sessionId,
                requestId: raw.requestId,
                url: typeof raw.request.url === "string" ? raw.request.url : "",
                method: typeof raw.request.method === "string" ? raw.request.method : "GET",
                wallTime: typeof raw.wallTime === "number" ? raw.wallTime * 1000 : undefined,
                finished: false,
            });
        } else if (typeof raw.requestId === "string") {
            const record = collector.records.findLast(item => item.sessionId === sessionId && item.requestId === raw.requestId);
            if (!record) return;
            if (method === "Network.responseReceived" && isRecord(raw.response)) {
                const response = raw.response;
                record.response = {
                    status: typeof response.status === "number" ? response.status : 0,
                    statusText: typeof response.statusText === "string" ? response.statusText : "",
                    headers: isRecord(response.headers) ? Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {},
                    mimeType: typeof response.mimeType === "string" ? response.mimeType : "",
                };
            } else if (method === "Network.loadingFinished") record.finished = true;
        }
    });
    networkCollectors.set(key, collector);
    collector.ready = cdp.enableDomain("Network");
    try { await collector.ready; }
    catch (error: unknown) {
        collector.cleanup();
        networkCollectors.delete(key);
        throw error;
    }
}

export function getNetworkCollector(key: string): NetworkCollector | undefined {
    return networkCollectors.get(key);
}

/**
 * Bound a `Network.getResponseBody` result to `maxBodyBytes` source bytes. Returns undefined when
 * Chromium hands back an empty body for a response whose `content-length` says otherwise — a
 * response the page read as a Blob is not buffered for DevTools, and "" would misreport it.
 */
export function boundedResponseBody(
    body: string, base64Encoded: boolean, response: { mimeType: string; headers: Record<string, string> }, maxBodyBytes: number,
): { body: string; base64Encoded: boolean; truncated: boolean } | undefined {
    const bytes = base64Encoded ? Buffer.from(body, "base64") : Buffer.from(body, "utf8");
    const contentLength = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-length")?.[1];
    if (bytes.length === 0 && Number(contentLength) > 0) return undefined;
    const mimeType = response.mimeType;
    const truncated = bytes.length > maxBodyBytes;
    const bounded = truncated ? bytes.subarray(0, maxBodyBytes) : bytes;
    const binary = base64Encoded || !/^(?:text\/|application\/(?:[^;]+\+)?(?:json|xml)|application\/(?:javascript|x-javascript|ecmascript|x-www-form-urlencoded)|image\/svg\+xml)/i.test(mimeType);
    return { body: binary ? bounded.toString("base64") : bounded.toString("utf8"), base64Encoded: binary, truncated };
}

export function clearKey(key: string): void {
    networkCollectors.get(key)?.cleanup();
    networkCollectors.delete(key);
}

export function onTargetDetached(wc: WebContents): void {
    for (const [key, collector] of networkCollectors) {
        if (collector.wc !== wc) continue;
        collector.cleanup();
        networkCollectors.delete(key);
    }
}
