import { codedError } from "../../shared/coded-error";

/** How long a caller waits for a starting window when it has no deadline of its own. */
export const WINDOW_READY_TIMEOUT_MS = 30_000;

export interface WindowReadyWait {
    signal?: AbortSignal;
    /** Without it the wait ends only when the window is ready or gone, or the signal aborts. */
    timeoutMs?: number;
}

/** Whether one window's renderer can take work, and the only way to wait for it. */
export class WindowReadiness {
    private status: "loading" | "ready" | "gone" = "loading";
    private goneMessage = "";
    private readonly waiters = new Set<(error?: unknown) => void>();

    get isReady(): boolean { return this.status === "ready"; }
    get isGone(): boolean { return this.status === "gone"; }

    markReady(): void {
        // A late report of a renderer that is gone says nothing; a new document calls `documentReplaced` first.
        if (this.status === "gone") return;
        this.status = "ready";
        this.settle();
    }

    /** A new document is loading in the window. */
    documentReplaced(): void {
        this.status = "loading";
    }

    /** The window closed, its renderer exited or its document failed to load. */
    markGone(message: string): void {
        this.status = "gone";
        this.goneMessage = message;
        this.settle(codedError("window-unavailable", message));
    }

    wait({ signal, timeoutMs }: WindowReadyWait = {}): Promise<void> {
        if (signal?.aborted) return Promise.reject(signal.reason ?? codedError("cancelled"));
        if (this.status === "ready") return Promise.resolve();
        if (this.status === "gone") return Promise.reject(codedError("window-unavailable", this.goneMessage));
        return new Promise<void>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const finish = (error?: unknown): void => {
                this.waiters.delete(finish);
                if (timer) clearTimeout(timer);
                signal?.removeEventListener("abort", onAbort);
                if (error === undefined) resolve();
                else reject(error);
            };
            const onAbort = (): void => finish(signal?.reason ?? codedError("cancelled"));
            this.waiters.add(finish);
            signal?.addEventListener("abort", onAbort, { once: true });
            if (timeoutMs !== undefined) {
                timer = setTimeout(() => finish(codedError("timeout", "The window did not become ready.")), timeoutMs);
            }
        });
    }

    private settle(error?: unknown): void {
        for (const finish of [...this.waiters]) finish(error);
    }
}
