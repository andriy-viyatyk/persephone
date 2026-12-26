import { DisposableStore, type Cleanup } from "../../shared/disposable-store";
import { errMessage } from "../../shared/utils";

/**
 * A group of resources that end together. The end value tells each cleanup why. Whoever creates a resource registers its
 * disposal here; no teardown list lives anywhere else.
 */
export class ResourceScope<TEnd = void> {
    private readonly store = new DisposableStore();
    private readonly keys = new Set<string>();
    private ended: { value: TEnd } | undefined;

    constructor(private readonly scopeName: string) {}

    public get isDisposed(): boolean { return this.ended !== undefined; }

    /** Registers `cleanup`; the returned handle unregisters it without running it. On a disposed scope it runs now. */
    public add(cleanup: (end: TEnd) => void, what: string): Cleanup {
        if (this.ended) {
            this.runGuarded(cleanup, this.ended.value, what);
            return () => undefined;
        }
        // Every stored cleanup is guarded, so store.dispose() never throws and teardown never stops half-way.
        // The store's own handle runs the cleanup early; disarm it first so the handle only unregisters.
        let armed = true;
        const release = this.store.add(() => {
            if (armed && this.ended) this.runGuarded(cleanup, this.ended.value, what);
        });
        return () => {
            armed = false;
            release();
        };
    }

    /** One cleanup per key per scope, for resources whose teardown is a single scope-wide call. */
    public addOnce(key: string, cleanup: (end: TEnd) => void): void {
        if (this.keys.has(key)) return;
        this.keys.add(key);
        this.add(cleanup, key);
    }

    /** Runs the cleanups in registration order, once; a throwing cleanup is logged and the rest still run. */
    public dispose(end: TEnd): void {
        if (this.ended) return;
        this.ended = { value: end };
        this.store.dispose();
    }

    private runGuarded(cleanup: (end: TEnd) => void, end: TEnd, what: string): void {
        try {
            cleanup(end);
        } catch (error: unknown) {
            console.warn(`[${this.scopeName}] ${what} cleanup failed: ${errMessage(error)}`);
        }
    }
}
