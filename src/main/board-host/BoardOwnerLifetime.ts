import { codedError } from "../../shared/coded-error";
import { BoardOwnerScope } from "./BoardOwnerScope";
import type { BoardOwnerId } from "../../shared/board/board-ids";
import type { PageDescriptor } from "../../shared/persistence";
import { isBoardEditorId } from "../../shared/board/board-editor-id";

/**
 * Every board owner of the page moves, so its lifetime (busy jobs, page-owned channel sessions) is not
 * released by the source's disposal. The descriptor lists them, busy hidden handles included.
 */
export function boardOwnerIds(page: PageDescriptor): BoardOwnerId[] {
    return page.editors.filter((editor) => isBoardEditorId(editor.editorId)).map((editor) => editor.id);
}

// Maximum time for a page move, including target window readiness.
const BOARD_OWNER_MOVE_TIMEOUT_MS = 30_000;

interface OwnerRecord {
    /** The webContents that hosts the owner (its source window while in transit). */
    hostWcId: number | undefined;
    transfer?: BoardOwnerTransfer;
    /** Calls from the target that arrived before the move was confirmed. */
    deferred: Array<() => void>;
    deferredReap: boolean;
}

/** One cross-window move of a page's board owners. Obtained from `BoardOwnerLifetime.beginTransfer`. */
export class BoardOwnerTransfer {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly controller = new AbortController();
    private finished = false;

    public constructor(
        private readonly lifetime: BoardOwnerLifetime,
        public readonly ownerIds: readonly BoardOwnerId[],
    ) {
        this.timer = setTimeout(() => this.expire(), BOARD_OWNER_MOVE_TIMEOUT_MS);
    }

    /** Aborts when the deadline passes; pass it to the target request. */
    public get signal(): AbortSignal {
        return this.controller.signal;
    }

    /** The target reported which owners it restored: those rebind to it, the rest are released. */
    public confirm(targetWcId: number, restoredOwnerIds: readonly BoardOwnerId[]): void {
        if (!this.finish()) return;
        this.lifetime.completeTransfer(this, targetWcId, new Set(restoredOwnerIds));
    }

    /** The move failed (null result, request error or unavailable target): every owner is released. */
    public fail(): void {
        if (!this.finish()) return;
        this.lifetime.completeTransfer(this, undefined, new Set());
    }

    private expire(): void {
        if (!this.finish()) return;
        this.controller.abort(codedError("timeout", "The page move timed out."));
        this.lifetime.completeTransfer(this, undefined, new Set());
    }

    private finish(): boolean {
        if (this.finished) return false;
        this.finished = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        return true;
    }

    /** Stops the deadline without completing; used when the lifetime force-releases everything at quit. */
    public cancel(): void {
        this.finish();
    }
}

/**
 * Owns the lifetime of board owners in main: which window hosts each owner, the cross-window
 * hand-off, and release. An owner is a board editor instance id. Its lifetime ends exactly once with
 * `release`, whether or not it has a port or jobs. An owner's `BoardOwnerScope` holds what ends with
 * the owner; the scope table is on `BoardScope`.
 */
export class BoardOwnerLifetime {
    private readonly owners = new Map<BoardOwnerId, OwnerRecord>();
    private readonly scopes = new Map<BoardOwnerId, BoardOwnerScope>();

    /**
     * The scope of the owner's current lifetime. Created on first use, record or not (jobs may index before a bind); a later
     * release ends it, and the next call starts a new lifetime's scope.
     */
    public scopeOf(ownerId: BoardOwnerId): BoardOwnerScope {
        let scope = this.scopes.get(ownerId);
        if (!scope) {
            scope = new BoardOwnerScope(ownerId);
            this.scopes.set(ownerId, scope);
        }
        return scope;
    }

    /** Binds the owner to its host window. A moving owner keeps its source binding until confirmed. */
    public bind(ownerId: BoardOwnerId, hostWcId: number): void {
        const record = this.owners.get(ownerId);
        if (!record) {
            this.owners.set(ownerId, { hostWcId, deferred: [], deferredReap: false });
            return;
        }
        if (record.transfer) return;
        record.hostWcId = hostWcId;
    }

    /** True while an owner record exists (in transit included); false once the lifetime has been released. */
    public isBound(ownerId: BoardOwnerId): boolean {
        return this.owners.has(ownerId);
    }

    public isInTransit(ownerId: BoardOwnerId): boolean {
        return this.owners.get(ownerId)?.transfer !== undefined;
    }

    /**
     * Marks the owners as moving and starts the move deadline. Returns null when any owner is
     * already moving. Call before the source is told to give the page up.
     */
    public beginTransfer(ownerIds: readonly BoardOwnerId[], sourceWcId: number | undefined): BoardOwnerTransfer | null {
        if (ownerIds.some((ownerId) => this.isInTransit(ownerId))) return null;
        const transfer = new BoardOwnerTransfer(this, ownerIds);
        for (const ownerId of ownerIds) {
            const record = this.owners.get(ownerId);
            if (record) record.transfer = transfer;
            else this.owners.set(ownerId, { hostWcId: sourceWcId, transfer, deferred: [], deferredReap: false });
        }
        return transfer;
    }

    /** Settles a move; called by the transfer handle. */
    public completeTransfer(transfer: BoardOwnerTransfer, targetWcId: number | undefined, restored: ReadonlySet<BoardOwnerId>): void {
        for (const ownerId of transfer.ownerIds) {
            const record = this.owners.get(ownerId);
            if (!record || record.transfer !== transfer) continue;
            if (targetWcId === undefined || !restored.has(ownerId)) {
                this.release(ownerId);
                continue;
            }
            record.transfer = undefined;
            record.hostWcId = targetWcId;
            const deferred = record.deferred.splice(0);
            const reap = record.deferredReap;
            record.deferredReap = false;
            if (reap) {
                this.release(ownerId);
                continue;
            }
            for (const apply of deferred) apply();
        }
    }

    /**
     * Honors a whole-owner reap only from the owner's bound host. During a move, source calls are
     * ignored and target calls wait for the confirmation.
     */
    public reapFrom(senderId: number, ownerId: BoardOwnerId): void {
        const record = this.owners.get(ownerId);
        if (!record) {
            // No lifetime was ever bound: nothing to protect, subscribers may still wait on it.
            this.release(ownerId);
            return;
        }
        if (record.transfer) {
            if (senderId !== record.hostWcId) record.deferredReap = true;
            return;
        }
        if (record.hostWcId === senderId) this.release(ownerId);
    }

    /** Runs `apply` when the sender may change the owner's state now; defers it while the owner moves. */
    public applyFrom(senderId: number, ownerId: BoardOwnerId, apply: () => void): void {
        const record = this.owners.get(ownerId);
        if (!record) {
            apply();
            return;
        }
        if (record.transfer) {
            if (senderId !== record.hostWcId) record.deferred.push(apply);
            return;
        }
        if (record.hostWcId === senderId) apply();
    }

    /** Ends the owner's lifetime now, running its scope once. Used by moves, host loss and busy release. */
    public release(ownerId: BoardOwnerId): void {
        this.owners.delete(ownerId);
        const scope = this.scopes.get(ownerId);
        this.scopes.delete(ownerId);   // before dispose: a cleanup that calls release/scopeOf sees a clean slate
        scope?.dispose();
    }

    /** The host window is gone: release its owners, except those still moving out of it. */
    public releaseHost(hostWcId: number): void {
        for (const [ownerId, record] of [...this.owners]) {
            if (record.hostWcId === hostWcId && !record.transfer) this.release(ownerId);
        }
    }

    /** App quit: release every owner, moving or not. */
    public releaseAll(): void {
        for (const record of this.owners.values()) record.transfer?.cancel();
        const ownerIds = new Set([...this.owners.keys(), ...this.scopes.keys()]);
        for (const ownerId of ownerIds) this.release(ownerId);
    }
}

export const boardOwnerLifetime = new BoardOwnerLifetime();
