import type { NetworkLogEntry } from "../../ipc/browser-ipc";

const MAX_LOG_ENTRIES = 200;

export type NetworkRequestResult = Partial<Pick<NetworkLogEntry, "statusCode" | "statusLine" | "responseHeaders" | "fromCache" | "error">>;

/** The request log of one page: a ring buffer and the entries still waiting for a result. */
export class PageNetworkLog {
    readonly entries: NetworkLogEntry[] = [];
    private readonly pending = new Map<number, NetworkLogEntry>();

    /** `isPrivate` is decided when the log is created; a private log is never shown to agents. */
    constructor(readonly key: string, readonly isPrivate: boolean) {}

    add(entry: NetworkLogEntry, awaitsResult: boolean): void {
        if (this.entries.length >= MAX_LOG_ENTRIES) {
            const removed = this.entries.shift()!; // the buffer is full, so there is a first entry
            this.pending.delete(removed.id);
        }
        if (awaitsResult) this.pending.set(entry.id, entry);
        this.entries.push(entry);
    }

    complete(id: number, result: NetworkRequestResult): void {
        const entry = this.pending.get(id);
        if (!entry) return;
        Object.assign(entry, result);
        this.pending.delete(id);
    }
}
