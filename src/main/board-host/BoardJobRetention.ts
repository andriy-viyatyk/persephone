import { getJobsBySinkIds, reapJobsBySinkId } from "../processes/command-runner";
import type { BoardOwnerLifetime } from "./BoardOwnerLifetime";
import type { BoardFrameSessionId, BoardOwnerId } from "../../shared/board/board-ids";

interface OwnerSinks {
    sinkIds: Set<BoardFrameSessionId>;
}

export interface BoardJobRetentionCallbacks {
    hasLivePort(ownerId: BoardOwnerId): boolean;
}

/**
 * Owns job sink indexing and retention across board frame mounts. Which window hosts an owner and
 * when its lifetime ends belong to `BoardOwnerLifetime`; this class reacts to the release.
 */
export class BoardJobRetention {
    private readonly ownerSinks = new Map<BoardOwnerId, OwnerSinks>();
    private readonly busyOwners = new Set<BoardOwnerId>();

    public constructor(
        private readonly callbacks: BoardJobRetentionCallbacks,
        private readonly lifetime: BoardOwnerLifetime,
    ) {}

    public indexOwnerSink(ownerId: BoardOwnerId, sinkId: BoardFrameSessionId): void {
        let entry = this.ownerSinks.get(ownerId);
        if (!entry) {
            entry = { sinkIds: new Set() };
            this.ownerSinks.set(ownerId, entry);
            this.lifetime.scopeOf(ownerId).add(() => this.releaseOwner(ownerId), "board jobs");
        }
        entry.sinkIds.add(sinkId);
    }

    public getJobs(ownerId: BoardOwnerId) {
        const entry = this.ownerSinks.get(ownerId);
        return entry ? getJobsBySinkIds(entry.sinkIds) : [];
    }

    public isBusy(ownerId: BoardOwnerId): boolean {
        return this.busyOwners.has(ownerId);
    }

    /** Setting busy is always allowed; clearing it (which may release the owner) only from the owner's bound host window. */
    public setBoardBusy(senderId: number, ownerId: BoardOwnerId, busy: boolean): void {
        if (busy) {
            this.busyOwners.add(ownerId);
            return;
        }
        this.lifetime.applyFrom(senderId, ownerId, () => {
            this.busyOwners.delete(ownerId);
            if (!this.callbacks.hasLivePort(ownerId)) this.lifetime.release(ownerId);
        });
    }

    /** Removes the owner's sinks and busy state when its lifetime ends. */
    private releaseOwner(ownerId: BoardOwnerId): void {
        const entry = this.ownerSinks.get(ownerId);
        if (entry) {
            for (const sinkId of entry.sinkIds) reapJobsBySinkId(sinkId);
            this.ownerSinks.delete(ownerId);
        }
        this.busyOwners.delete(ownerId);
    }

    /** Port loss keeps jobs only while the owner is busy; a move keeps the busy flag, so moving needs no check. */
    public disposeSink(ownerId: BoardOwnerId, sinkId: BoardFrameSessionId): void {
        if (this.busyOwners.has(ownerId)) return;
        reapJobsBySinkId(sinkId);
        this.ownerSinks.get(ownerId)?.sinkIds.delete(sinkId);
    }

    public clearBusy(): void {
        this.busyOwners.clear();
    }
}
