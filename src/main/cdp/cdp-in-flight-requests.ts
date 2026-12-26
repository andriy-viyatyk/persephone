/** The requests of a page that are not finished yet: what a `networkidle` navigation wait still waits for. */
import { isRecord } from "../../shared/utils";

interface Request { frameId?: string; received: number; expected?: number }

/** The `Content-Length` of a `Network.Response`, whatever the letter case of its name. */
function contentLength(response: unknown): number | undefined {
    if (!isRecord(response) || !isRecord(response.headers)) return undefined;
    const header = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-length");
    if (typeof header?.[1] !== "string") return undefined;
    const length = Number(header[1]);
    return Number.isFinite(length) && length >= 0 ? length : undefined;
}

export class InFlightRequests {
    private readonly requests = new Map<string, Request>();

    get idle(): boolean { return this.requests.size === 0; }

    clear(): void { this.requests.clear(); }

    /** `Network.requestWillBeSent`. False for a connection that stays open and is not counted. */
    started(requestId: string, raw: Record<string, unknown>): boolean {
        if (raw.type === "WebSocket" || raw.type === "EventSource") return false;
        this.requests.set(requestId, { frameId: typeof raw.frameId === "string" ? raw.frameId : undefined, received: 0 });
        return true;
    }

    /** `Network.responseReceived`. */
    responded(requestId: string, response: unknown): void {
        const request = this.requests.get(requestId);
        if (request) request.expected = contentLength(response);
    }

    /**
     * `Network.dataReceived`. A response that the page never reads gets no `loadingFinished`, so the request ends
     * when all the bytes that it announced are here. True when that happens.
     */
    received(requestId: string, encodedBytes: unknown): boolean {
        const request = this.requests.get(requestId);
        if (!request || typeof encodedBytes !== "number") return false;
        request.received += encodedBytes;
        if (request.expected === undefined || request.received < request.expected) return false;
        return this.requests.delete(requestId);
    }

    /** `Network.loadingFinished` / `Network.loadingFailed`. */
    ended(requestId: string): void { this.requests.delete(requestId); }

    /**
     * A child frame left the page's session. A cross-site frame moves to its own process after the response to its
     * document request, and the end of that request is then reported nowhere.
     */
    frameGone(frameId: string): void {
        for (const [requestId, request] of this.requests) {
            if (request.frameId === frameId) this.requests.delete(requestId);
        }
    }
}
