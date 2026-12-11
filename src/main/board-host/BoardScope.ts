import { DisposableStore, type Cleanup } from "../../shared/disposable-store";
import { errMessage } from "../../shared/utils";

/**
 * Resource lifetimes in main for a board. Every resource registers its own disposal with the scope that owns it; no teardown list
 * lives anywhere else. A new resource MUST add a row here.
 *
 * | Scope                 | Ends when                                   | Resources                                                              |
 * |-----------------------|---------------------------------------------|------------------------------------------------------------------------|
 * | BoardConnectionScope  | the frame's port is disposed (reload, tab   | capability channels (detached), watches, service channels, browser     |
 * | (one board frame)     | close, page move, host loss, quit)          | sessions, TS projects, folder cursors, handshake watchdog              |
 * | BoardOwnerScope       | BoardOwnerLifetime.release(ownerId): page   | process jobs and sinks (BoardJobRetention), resumable channel owner    |
 * | (one board editor)    | close, move failure, host loss, quit, busy  | notifiers (PageChannelOwners)                                          |
 * |                       | cleared with no frame                       |                                                                        |
 */
export abstract class BoardScope {
    private readonly store = new DisposableStore();
    private readonly keys = new Set<string>();
    private disposed = false;

    protected constructor(private readonly scopeName: string) {}

    public get isDisposed(): boolean { return this.disposed; }

    /** Registers `cleanup`; the returned handle unregisters it without running it. On a disposed scope it runs now. */
    public add(cleanup: Cleanup, what: string): Cleanup {
        if (this.disposed) {
            this.runGuarded(cleanup, what);
            return () => undefined;
        }
        // Every stored cleanup is guarded, so store.dispose() never throws and teardown never stops half-way.
        // The store's own handle runs the cleanup early; disarm it first so the handle only unregisters.
        let armed = true;
        const release = this.store.add(() => {
            if (armed) this.runGuarded(cleanup, what);
        });
        return () => {
            armed = false;
            release();
        };
    }

    /** One cleanup per key per scope, for resources whose teardown is a single scope-wide call. */
    public addOnce(key: string, cleanup: Cleanup): void {
        if (this.keys.has(key)) return;
        this.keys.add(key);
        this.add(cleanup, key);
    }

    /** Runs the cleanups in registration order, once; a throwing cleanup is logged and the rest still run. */
    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.store.dispose();
    }

    private runGuarded(cleanup: Cleanup, what: string): void {
        try {
            cleanup();
        } catch (error: unknown) {
            console.warn(`[${this.scopeName}] ${what} cleanup failed: ${errMessage(error)}`);
        }
    }
}
