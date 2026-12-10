export type WriteSessionState = "starting" | "open" | "busy" | "aborting" | "committed" | "aborted";

export interface WriteSessionLifecycleOptions {
    /** Start in `starting` (the host: a handle does not exist yet). Default `open`. */
    starting?: boolean;
    /** Session-level signal: aborting it aborts the session. Listener is removed on settle. */
    signal?: AbortSignal;
    /** Releases the session's resources. Called at most once, never after a successful commit. */
    cleanup: () => Promise<unknown> | unknown;
    /** Called exactly once, after commit succeeded or cleanup finished (or `discard`). */
    onSettled?: () => void;
}

/**
 * A signal scoped to one operation (the host's per-request signal). When given: an abort that
 * arrives while the operation runs, or a signal that is already aborted when it finishes, wins
 * over the operation's success. `run` then waits for the cleanup; `commit` also throws
 * `cancelledMessage`.
 */
export interface WriteSessionRequest {
    signal: AbortSignal;
    cancelledMessage?: string;
}

const ignore = (): undefined => undefined;

/**
 * State machine shared by every chunked-write session: one operation at a time, abort that awaits the
 * running operation, cleanup run once, settle once. Sessions keep their own I/O and error texts.
 */
export class WriteSessionLifecycle {
    private current: WriteSessionState;
    private running?: Promise<void>;
    private cleanupPromise?: Promise<void>;
    private abortRequested = false;
    private settled = false;
    private readonly onSignalAbort = (): void => { void this.abort().catch(ignore); };

    constructor(private readonly options: WriteSessionLifecycleOptions) {
        this.current = options.starting ? "starting" : "open";
        options.signal?.addEventListener("abort", this.onSignalAbort, { once: true });
        if (options.signal?.aborted) this.onSignalAbort();
    }

    get state(): WriteSessionState { return this.current; }
    /** Idle and not aborted: a new operation may start. */
    get isOpen(): boolean { return this.current === "open"; }
    /** An operation is running (stays true while an abort waits for it). */
    get isBusy(): boolean { return this.running !== undefined; }

    /** Runs one non-final operation. A failure aborts the session and rethrows the original error. */
    run(operation: () => Promise<unknown> | unknown, request?: WriteSessionRequest): Promise<void> {
        return this.execute(operation, false, request);
    }

    /** Runs the final operation. Success settles the session; failure aborts it and rethrows. */
    commit(operation: () => Promise<unknown> | unknown, request?: WriteSessionRequest): Promise<void> {
        return this.execute(operation, true, request);
    }

    /**
     * Idempotent and memoized. Waits for the running operation (no polling), then runs `cleanup`
     * unless that operation was a commit that succeeded. In `starting` it only records the request:
     * the owner reads it from `finishStart()` once the handle exists.
     */
    abort(): Promise<void> {
        if (this.current === "committed" || this.current === "aborted") return this.cleanupPromise ?? Promise.resolve();
        this.abortRequested = true;
        if (this.current === "starting") return Promise.resolve();
        if (this.cleanupPromise) return this.cleanupPromise;
        this.current = "aborting";
        this.cleanupPromise = this.drainAndCleanUp();
        return this.cleanupPromise;
    }

    /** `starting` -> `open`. Returns whether an abort was requested while starting. */
    finishStart(): boolean {
        if (this.current === "starting") this.current = "open";
        return this.abortRequested;
    }

    /** Ends a session that never got its resources (`starting` only): settles without cleanup. */
    discard(): void {
        if (this.current !== "starting") return;
        this.current = "aborted";
        this.settle();
    }

    private async drainAndCleanUp(): Promise<void> {
        await this.running; // also yields once, so `cleanupPromise` is assigned before `cleanup` runs
        if (this.current === "committed") return;
        try {
            await this.options.cleanup();
        } finally {
            this.current = "aborted";
            this.settle();
        }
    }

    private async execute(
        operation: () => Promise<unknown> | unknown,
        final: boolean,
        request?: WriteSessionRequest,
    ): Promise<void> {
        if (this.current !== "open") throw new Error("Provider write session is not open.");
        this.current = "busy";
        let finishRunning: () => void = ignore;
        this.running = new Promise<void>((resolve) => { finishRunning = resolve; });
        const onRequestAbort = (): void => { void this.abort().catch(ignore); };
        request?.signal.addEventListener("abort", onRequestAbort, { once: true });
        try {
            await Promise.resolve().then(operation);
        } catch (error: unknown) {
            request?.signal.removeEventListener("abort", onRequestAbort);
            this.running = undefined;
            finishRunning(); // before abort(): the abort must not wait for this very operation
            await this.abort().catch(ignore);
            throw error;
        }
        request?.signal.removeEventListener("abort", onRequestAbort);
        const abortWins = request !== undefined && (request.signal.aborted || this.abortRequested);
        if (final && !abortWins) {
            this.current = "committed";
            this.settle();
        } else if (this.current === "busy") {
            this.current = "open";
        }
        this.running = undefined;
        finishRunning(); // wakes an abort that waited; it sees `committed` and skips cleanup
        if (!abortWins || request === undefined) return;
        await this.abort();
        if (final) throw new Error(request.cancelledMessage ?? "Provider write was cancelled.");
    }

    private settle(): void {
        if (this.settled) return;
        this.settled = true;
        this.options.signal?.removeEventListener("abort", this.onSignalAbort);
        this.options.onSettled?.();
    }
}
