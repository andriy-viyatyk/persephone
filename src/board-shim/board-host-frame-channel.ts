import {
    BOARD_TO_HOST_EVENTS_AFTER_LOAD, NO_REPLY, frameEvent, frameRequest, frameResponse, isBoardPortInit, readFrameEnvelope,
    type BoardPortInitMsg, type BoardToHostEvents, type BoardToHostRequests, type HostToBoardEvents, type HostToBoardRequests,
    type RequestParams, type RequestResult, type FrameResponseEnvelope,
} from "../ipc/board-bridge/frame-protocol";
import { PendingRequests, type RequestId } from "../shared/pending-requests";
import { fromWireError, toWireError } from "../shared/wire-error";
import { errMessage } from "../shared/utils";

export interface HostFrameChannelOptions {
    readonly targetOrigin: string;
    readonly acceptOrigin: string | undefined;
    readonly nextId?: () => number;
}
export interface HostFrameContext { readonly id?: RequestId; readonly ports: readonly MessagePort[] }
export interface HostRequestOptions { readonly postError?: (error: unknown) => Error }
type RequestHandler = (params: unknown, context: HostFrameContext) => unknown | Promise<unknown>;
type EventHandler = (payload: unknown, context: HostFrameContext) => void;
type PendingMeta = { method: keyof BoardToHostRequests };

// Requests and the events of BOARD_TO_HOST_EVENTS_AFTER_LOAD wait for the host's port init. The host sends it
// only after it has handled the frame's load (retiring what the previous generation registered), so a message
// sent earlier would be stamped with the old frame generation and cleared a moment later (the board's buttons
// flash and vanish). If no init arrives this long after the document loads, every waiting message is sent anyway.
const CHROME_INIT_FALLBACK_MS = 5000;

function ownKey(value: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(value, key); }
function objectPayload(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

/** Owns the shim's host-frame boundary, request correlation, and deferred outbound policy. */
export class HostFrameChannel {
    private readonly pending: PendingRequests<FrameResponseEnvelope, PendingMeta, number>;
    private readonly requestHandlers: Partial<Record<keyof HostToBoardRequests, RequestHandler>> = {};
    private readonly eventHandlers: Partial<Record<keyof HostToBoardEvents, EventHandler>> = {};
    private initHandler: ((init: BoardPortInitMsg, ports: readonly MessagePort[]) => void) | undefined;
    private chromeReady = false;
    private chromeFallbackTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly pendingDocumentMessages: Array<() => void> = [];
    private listening = false;

    constructor(private readonly options: HostFrameChannelOptions) {
        this.pending = new PendingRequests({ nextId: options.nextId });
    }

    listen(): void {
        if (this.listening) return;
        this.listening = true;
        // event.source is the load-bearing boundary: host messages must come from the embedding window.
        window.addEventListener("message", this.handleMessage);
        if (document.readyState === "complete") this.startChromeFallback();
        else window.addEventListener("load", this.startChromeFallback, { once: true });
    }

    request<M extends keyof BoardToHostRequests>(
        method: M,
        params: RequestParams<BoardToHostRequests, M>,
        options?: HostRequestOptions,
    ): Promise<RequestResult<BoardToHostRequests, M>> {
        return this.requestWithId(method, params, options).promise;
    }

    requestWithId<M extends keyof BoardToHostRequests>(
        method: M,
        params: RequestParams<BoardToHostRequests, M>,
        options?: HostRequestOptions,
    ): { id: number; promise: Promise<RequestResult<BoardToHostRequests, M>> } {
        const { id, promise } = this.pending.create(undefined, undefined, { meta: { method } });
        this.deliver(frameRequest(id, method, params), true, (error) => {
            const cloneError = (error as { name?: unknown } | null)?.name === "DataCloneError";
            this.pending.fail(id, options?.postError?.(error) ?? new Error(cloneError
                ? `The value cannot be sent to Persephone: ${errMessage(error)}`
                : "Persephone host is unavailable."));
        }, () => this.pending.has(id));
        return {
            id,
            promise: promise.then((response) => {
                if (response.ok === true) return response.value as RequestResult<BoardToHostRequests, M>;
                throw fromWireError(response.error);
            }),
        };
    }

    cancel(id: number, error: unknown): boolean {
        return this.pending.fail(id, error);
    }

    failPending(method: keyof BoardToHostRequests, error: unknown): number {
        return this.pending.failWhere((meta) => meta.method === method, error);
    }

    failAllPending(error: unknown): void {
        this.pending.failAll(error);
    }

    handle<M extends keyof HostToBoardRequests>(
        method: M,
        fn: (
            params: RequestParams<HostToBoardRequests, M>,
            context: HostFrameContext,
        ) => RequestResult<HostToBoardRequests, M> | Promise<RequestResult<HostToBoardRequests, M> | typeof NO_REPLY> | typeof NO_REPLY,
    ): void {
        this.requestHandlers[method] = fn as RequestHandler;
    }
    answer<M extends keyof HostToBoardRequests>(id: RequestId, work: Promise<RequestResult<HostToBoardRequests, M>>): void {
        void work.then(
            (value) => this.respond(id, { ok: true, value }),
            (error: unknown) => this.respond(id, { ok: false, error: toWireError(error) }),
        );
    }
    on<E extends keyof HostToBoardEvents>(name: E, fn: (payload: HostToBoardEvents[E], context: HostFrameContext) => void): void {
        this.eventHandlers[name] = fn as EventHandler;
    }
    onInit(fn: (init: BoardPortInitMsg, ports: readonly MessagePort[]) => void): void { this.initHandler = fn; }
    emit<E extends keyof BoardToHostEvents>(name: E, payload: BoardToHostEvents[E]): void {
        this.deliver(frameEvent(name, payload), BOARD_TO_HOST_EVENTS_AFTER_LOAD.has(name), (error) => {
            // "log" and "error" carry what the console mirror sends: reporting their failure would loop.
            if (name !== "log" && name !== "error") console.error(`persephone: "${name}" was not sent: ${errMessage(error)}`);
        });
    }

    private readonly startChromeFallback = (): void => {
        if (this.chromeReady || this.chromeFallbackTimer !== undefined) return;
        this.chromeFallbackTimer = setTimeout(this.releaseChrome, CHROME_INIT_FALLBACK_MS);
    };
    private readonly releaseChrome = (): void => {
        if (this.chromeFallbackTimer !== undefined) clearTimeout(this.chromeFallbackTimer);
        this.chromeFallbackTimer = undefined;
        this.chromeReady = true;
        for (const send of this.pendingDocumentMessages.splice(0)) send();
    };
    /** Sends now, or queues a copy until the init. A value that cannot be copied fails this message only. */
    private deliver(message: unknown, deferred: boolean, failed: (error: unknown) => void, wanted?: () => boolean): void {
        const post = (value: unknown): void => {
            if (wanted && !wanted()) return;
            try { this.send(value); } catch (error) { failed(error); }
        };
        if (!deferred || this.chromeReady) { post(message); return; }
        let copy: unknown;
        try { copy = structuredClone(message); } catch (error) { failed(error); return; }
        this.pendingDocumentMessages.push(() => post(copy));
    }
    private send(message: unknown): void { window.parent.postMessage(message, this.options.targetOrigin); }
    private respond(id: RequestId, result: { ok: true; value: unknown } | { ok: false; error: ReturnType<typeof toWireError> }): void {
        try {
            this.send(frameResponse(id, result));
        } catch (error) {
            try {
                const reason = new Error(`The board's answer cannot be sent: ${errMessage(error)}`);
                this.send(frameResponse(id, { ok: false, error: toWireError(reason) }));
            } catch {
                /* parent gone */
            }
        }
    }
    private readonly handleMessage = (event: MessageEvent): void => {
        if (event.source !== window.parent) return;
        if (this.options.acceptOrigin !== undefined && event.origin !== this.options.acceptOrigin) return;
        this.dispatch(event);
    };
    private dispatch(event: MessageEvent): void {
        if (isBoardPortInit(event.data)) {
            this.initHandler?.(event.data, event.ports);
            this.releaseChrome();
            return;
        }
        const envelope = readFrameEnvelope(event.data);
        if (!envelope) return;
        if (envelope.__persephone === "res") {
            if (typeof envelope.id === "number") this.pending.settle(envelope.id, envelope);
            return;
        }
        if (envelope.__persephone === "req") {
            const handlers = this.requestHandlers as Record<string, RequestHandler | undefined>;
            const handler = handlers[envelope.method];
            if (!ownKey(handlers, envelope.method) || !handler) {
                this.respond(envelope.id, { ok: false, error: toWireError(new Error("Unknown host request.")) });
                return;
            }
            const context: HostFrameContext = { id: envelope.id, ports: event.ports };
            void Promise.resolve()
                .then(() => handler(objectPayload(envelope.params), context))
                .then(
                    (value) => {
                        if (value !== NO_REPLY) this.respond(envelope.id, { ok: true, value });
                    },
                    (error: unknown) => this.respond(envelope.id, { ok: false, error: toWireError(error) }),
                );
            return;
        }
        const handlers = this.eventHandlers as Record<string, EventHandler | undefined>;
        const handler = handlers[envelope.name];
        if (!ownKey(handlers, envelope.name) || !handler) return;
        try {
            handler(objectPayload(envelope.payload), { ports: event.ports });
        } catch (error) {
            console.error("Board frame event handler failed:", error);
        }
    }
}
