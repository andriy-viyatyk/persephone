import { getJobsBySinkIds, reapJobsBySinkId } from "../command-runner";
import type { BoardOwnerLifetime } from "./BoardOwnerLifetime";

interface OwnerSinks {
    sinkIds: Set<string>;
    unsubscribe: () => void;
}

export interface BoardJobRetentionCallbacks {
    hasLivePort(ownerId: string): boolean;
    removeOwnerWatches(ownerId: string): void;
}

/**
 * Owns job sink indexing and retention across board frame mounts. Which window hosts an owner and
 * when its lifetime ends belong to `BoardOwnerLifetime`; this class reacts to the release.
 */
export class BoardJobRetention {
    private readonly ownerSinks = new Map<string, OwnerSinks>();
    private readonly busyOwners = new Set<string>();

    public constructor(
        private readonly callbacks: BoardJobRetentionCallbacks,
        private readonly lifetime: BoardOwnerLifetime,
    ) {}

    public indexOwnerSink(ownerId: string, sinkId: string): void {
        let entry = this.ownerSinks.get(ownerId);
        if (!entry) {
            entry = {
                sinkIds: new Set(),
                unsubscribe: this.lifetime.onRelease(ownerId, () => this.releaseOwner(ownerId)),
            };
            this.ownerSinks.set(ownerId, entry);
        }
        entry.sinkIds.add(sinkId);
    }

    public getJobs(ownerId: string) {
        const entry = this.ownerSinks.get(ownerId);
        return entry ? getJobsBySinkIds(entry.sinkIds) : [];
    }

    public setBoardBusy(ownerId: string, busy: boolean): void {
        if (busy) {
            this.busyOwners.add(ownerId);
            return;
        }
        this.busyOwners.delete(ownerId);
        if (!this.callbacks.hasLivePort(ownerId)) this.lifetime.release(ownerId);
    }

    /** Removes the owner's watches, sinks and busy state when its lifetime ends. */
    private releaseOwner(ownerId: string): void {
        this.callbacks.removeOwnerWatches(ownerId);
        const entry = this.ownerSinks.get(ownerId);
        if (entry) {
            for (const sinkId of entry.sinkIds) reapJobsBySinkId(sinkId);
            entry.unsubscribe();
            this.ownerSinks.delete(ownerId);
        }
        this.busyOwners.delete(ownerId);
    }

    /** Port loss keeps jobs only while the owner is busy; a move keeps the busy flag, so moving needs no check. */
    public disposeSink(ownerId: string, sinkId: string): void {
        if (this.busyOwners.has(ownerId)) return;
        reapJobsBySinkId(sinkId);
        this.ownerSinks.get(ownerId)?.sinkIds.delete(sinkId);
    }

    public clearBusy(): void {
        this.busyOwners.clear();
    }
}
