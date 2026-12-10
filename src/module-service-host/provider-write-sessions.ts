import { MAX_OPEN_PROVIDER_WRITES } from "../shared/board-pipe-constants";
import { WriteSessionLifecycle } from "../shared/write-session-lifecycle";
import type { RendererLease } from "./renderer-lease";

export interface ProviderWriteImplementation {
    writeBegin(config: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeChunk(handle: unknown, data: Uint8Array, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeCommit(handle: unknown, context: { signal: AbortSignal }): Promise<unknown> | unknown;
    writeAbort(handle: unknown): Promise<unknown> | unknown;
}

interface Session {
    readonly id: string;
    readonly lease: RendererLease;
    readonly type: string;
    readonly config: Record<string, unknown>;
    readonly implementation: ProviderWriteImplementation;
    readonly lifecycle: WriteSessionLifecycle;
    handle?: unknown;
}

/** Owns provider write IDs and cross-lease access checks; the lifecycle owns state, operations and cleanup. */
export class ProviderWriteSessions {
    private readonly sessions = new Map<string, Session>();

    async begin(
        lease: RendererLease,
        id: string,
        type: string,
        config: Record<string, unknown>,
        implementation: ProviderWriteImplementation,
        signal: AbortSignal,
    ): Promise<void> {
        if (this.sessions.size >= MAX_OPEN_PROVIDER_WRITES) throw new Error("Provider write service is busy (16 open sessions).");
        if (this.sessions.has(id)) throw new Error("Duplicate provider write ID.");
        const session: Session = {
            id, lease, type, config, implementation,
            lifecycle: new WriteSessionLifecycle({
                starting: true,
                cleanup: () => implementation.writeAbort(session.handle),
                onSettled: () => { this.sessions.delete(id); },
            }),
        };
        this.sessions.set(id, session);
        const onAbort = (): void => { void session.lifecycle.abort().catch((): undefined => undefined); };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
            session.handle = await implementation.writeBegin(config, { signal });
            const cancelRequested = session.lifecycle.finishStart();
            if (cancelRequested || signal.aborted) {
                await session.lifecycle.abort();
                throw new Error("Provider write begin was cancelled.");
            }
        } catch (error: unknown) {
            if (session.lifecycle.state === "starting") session.lifecycle.discard();
            else await session.lifecycle.abort();
            throw error;
        } finally {
            signal.removeEventListener("abort", onAbort);
        }
    }

    async chunk(lease: RendererLease, id: string, type: string, data: Uint8Array, signal: AbortSignal): Promise<void> {
        const session = this.require(lease, id, type);
        await session.lifecycle.run(() => session.implementation.writeChunk(session.handle, data, { signal }), { signal });
    }

    async commit(lease: RendererLease, id: string, type: string, signal: AbortSignal): Promise<void> {
        const session = this.require(lease, id, type);
        await session.lifecycle.commit(
            () => session.implementation.writeCommit(session.handle, { signal }),
            { signal, cancelledMessage: "Provider write commit was cancelled." },
        );
    }

    async abort(lease: RendererLease, id: string, type?: string): Promise<void> {
        const session = this.sessions.get(id);
        if (!session) throw new Error("Unknown provider write ID.");
        if (session.lease !== lease || (type !== undefined && session.type !== type)) throw new Error("Unknown provider write ID.");
        await session.lifecycle.abort();
    }

    async closeLease(lease: RendererLease): Promise<void> {
        const owned = [...this.sessions.values()].filter(session => session.lease === lease);
        await Promise.all(owned.map(session => session.lifecycle.abort()));
    }

    private require(lease: RendererLease, id: string, type: string): Session {
        const session = this.sessions.get(id);
        if (!session || session.lease !== lease || session.type !== type || !session.lifecycle.isOpen) {
            throw new Error("Unknown, busy, or terminated provider write ID.");
        }
        return session;
    }
}
