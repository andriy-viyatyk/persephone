import { TOneState } from "../../core/state/state";
import { BoardRoot } from "../../../shared/board/board-root";
import type { BoardOwnerId } from "../../../shared/board/board-ids";
import { api } from "../../../ipc/renderer/api";

/**
 * Reactive registry of the boards that are currently BUSY somewhere in this window
 *: a busy board's processes outlive its iframe, so the board may be running
 * invisibly (its model demoted off a page's main slot). The Boards panel reads this
 * to show a "running" indicator, keeping hidden busy boards discoverable.
 *
 * Maintained by `BoardEditorModel.setBusy`/`dispose` — keyed by the model id (the
 * owner), valued by the board root. Two instances of the same board can both be
 * busy; the exposed roots set de-duplicates.
 */

/** ownerId (BoardEditorModel id) → normalized board root. */
const busyOwners = new Map<string, string>();

const busyBoardsState = new TOneState<{ roots: string[] }>({ roots: [] });

function recompute(): void {
    busyBoardsState.update((s) => {
        s.roots = [...new Set(busyOwners.values())];
    });
}

/** Main owns the busy fact. A failed question (window closing) is "not busy" and never fails a restore. */
export function queryBoardOwnerBusy(ownerId: BoardOwnerId): Promise<boolean> {
    return api.isBoardOwnerBusy(ownerId).catch(() => false);
}

/** Record / clear an owner's busy flag. `boardRoot` is required only when `busy`. */
export function markBoardBusy(ownerId: string, boardRoot: string | undefined, busy: boolean): void {
    if (busy && boardRoot) {
        busyOwners.set(ownerId, BoardRoot.from(boardRoot).key);
    } else {
        if (!busyOwners.has(ownerId)) return;
        busyOwners.delete(ownerId);
    }
    recompute();
}

/** Framework-neutral subscription to normalized busy board roots. */
export function subscribeBusyBoardRoots(listener: () => void): () => void {
    return busyBoardsState.subscribe(listener, (s) => s.roots);
}

/** Non-reactive check (e.g. menu builders). */
export function isBoardRootBusy(boardRoot: string): boolean {
    const key = BoardRoot.from(boardRoot).key;
    return busyBoardsState.get().roots.includes(key);
}
