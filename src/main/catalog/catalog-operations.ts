import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { CATALOG_CANCELLED } from "../../shared/catalog/catalog-error";
import { codedError } from "../../shared/coded-error";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

/** A catalog change that its caller can cancel until it starts to change files. */
export interface CatalogOperation {
    readonly signal: AbortSignal;
    /** From here Cancel does nothing. Throws when the operation was cancelled before. */
    commit(): void;
}

class CatalogOperations {
    private readonly running = new Map<string, () => void>();

    /** A cancel before `commit()` rejects at once, also while `work` still waits in a queue. */
    run<T>(webContents: WebContents, operationId: string | undefined, work: (operation: CatalogOperation) => Promise<T>): Promise<T> {
        const key = `${webContents.id}:${operationId ?? randomUUID()}`;
        const controller = new AbortController();
        const { signal } = controller;
        let committed = false;
        let cancel = (): void => undefined;
        const cancelled = new Promise<never>((_resolve, reject) => {
            cancel = () => {
                if (committed || signal.aborted) return;
                const reason = codedError(CATALOG_CANCELLED, "The operation was cancelled.");
                controller.abort(reason);
                reject(reason);
            };
        });
        this.running.set(key, cancel);
        const stopWatching = onWebContentsGone(webContents, () => cancel(),
            { events: ["destroyed", "render-process-gone", "did-navigate"], repeat: true });
        const done = work({ signal, commit: () => { signal.throwIfAborted(); committed = true; } }).finally(() => {
            stopWatching();
            this.running.delete(key);
        });
        return Promise.race([done, cancelled]);
    }

    /** Only an operation of the calling window is found. */
    cancel(webContents: WebContents, operationId: string): void {
        this.running.get(`${webContents.id}:${operationId}`)?.();
    }
}

export const catalogOperations = new CatalogOperations();
