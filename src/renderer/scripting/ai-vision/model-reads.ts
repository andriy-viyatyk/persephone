import { eventLog } from "./event-log";

/** The page models one agent call knows: those of its session and those it reads itself. */
export class ModelReads {
    private readonly read = new Set<string>();
    private readonly startSeq = eventLog.lastSeq;

    /** `known`: the pages whose `editor.app` the session read before this call. */
    constructor(private readonly known: ReadonlySet<string> = new Set()) {}

    note(pageId: string): void {
        this.read.add(pageId);
    }

    /** Adds what a kept call has read, for the reader of its result. */
    merge(other: ModelReads): void {
        for (const pageId of other.read) this.read.add(pageId);
    }

    /** The pages read in this call. */
    get ids(): string[] {
        return [...this.read];
    }

    /** Whether an event about this page's model, logged as `seq`, concerns the caller. */
    wants(pageId: string, seq: number): boolean {
        return this.known.has(pageId) || (this.read.has(pageId) && seq > this.startSeq);
    }
}
