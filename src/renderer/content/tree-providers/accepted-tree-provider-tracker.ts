import { BoardRoot } from "../../../shared/board/board-root";
import { Emitter } from "../../core/state/events";
import {
    acceptedBoardTreeProvider, MissingProviderError, ProviderUnavailableError, providerDeclarationFor,
    subscribeProviderAvailability, whenProviderDeclarationsReady, type AcceptedBoardTreeProvider,
} from "../registry";

export interface OwnerChange {
    readonly current: AcceptedBoardTreeProvider | undefined;
    readonly previous: AcceptedBoardTreeProvider | undefined;
}

/** Board refresh rebuilds ownership synchronously, so one microtask after the first availability signal sees the
 *  final owner. Phase 1 (every tracker's owner compare and `onOwnerChanged`) always completes before phase 2
 *  (the module-level settle listeners). The single registry subscription lives while any tracker or settle
 *  listener exists. */
const live = new Set<AcceptedTreeProviderTracker>();
const settleListeners = new Set<() => void>();
let stopRegistry: (() => void) | undefined;
let settleQueued = false;

function queueSettle(): void {
    if (settleQueued) return;
    settleQueued = true;
    queueMicrotask(runSettle);
}

function retainRegistry(): void {
    stopRegistry ??= subscribeProviderAvailability(queueSettle);
}

function releaseRegistry(): void {
    if (live.size > 0 || settleListeners.size > 0) return;
    stopRegistry?.();
    stopRegistry = undefined;
}

function runSettle(): void {
    settleQueued = false;
    for (const tracker of [...live]) tracker.settleOwner();
    for (const listener of [...settleListeners]) {
        try { listener(); } catch (error) { setTimeout(() => { throw error; }, 0); }
    }
}

/** Runs once per board-registry refresh, after every tracker has decided whether its owner changed. */
export function onAcceptedTreeOwnersSettled(listener: () => void): () => void {
    settleListeners.add(listener);
    retainRegistry();
    return () => {
        if (settleListeners.delete(listener)) releaseRegistry();
    };
}

function sameOwner(a: AcceptedBoardTreeProvider | undefined, b: AcceptedBoardTreeProvider | undefined): boolean {
    if (!a || !b) return a === b;
    return BoardRoot.tryFrom(a.boardRoot)?.equals(b.boardRoot) === true;
}

export class AcceptedTreeProviderTracker {
    private previous: AcceptedBoardTreeProvider | undefined;
    private readonly ownerChanged = new Emitter<OwnerChange>();
    private disposed = false;

    constructor(readonly type: string) {
        this.previous = acceptedBoardTreeProvider(type);
        live.add(this);
        retainRegistry();
    }

    get current(): AcceptedBoardTreeProvider | undefined { return acceptedBoardTreeProvider(this.type); }
    readonly onOwnerChanged = this.ownerChanged.event;

    isCurrent(root: string | BoardRoot): boolean {
        const current = this.current;
        return current !== undefined && BoardRoot.tryFrom(current.boardRoot)?.equals(root) === true;
    }

    /** Throws the same ProviderUnavailableError a request raises when the owner moved while it was in flight. */
    assertCurrent(accepted: AcceptedBoardTreeProvider): void {
        if (!this.isCurrent(accepted.boardRoot)) {
            throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
        }
    }

    /** Waits for declarations, then returns the accepted owner or throws exactly what requireAcceptedProvider threw. */
    async require(): Promise<AcceptedBoardTreeProvider> {
        await whenProviderDeclarationsReady();
        const declaration = providerDeclarationFor(this.type);
        if (!declaration || !declaration.trusted || !declaration.boardRoot) throw new MissingProviderError(this.type, declaration);
        if (declaration.tree !== true) throw new ProviderUnavailableError(this.type, declaration);
        const accepted = this.current;
        if (!accepted) throw new ProviderUnavailableError(this.type, declaration);
        return accepted;
    }

    /** @internal Phase 1 of the module-level settle; the only writer of `previous`. */
    settleOwner(): void {
        if (this.disposed) return;
        const current = this.current;
        const previous = this.previous;
        if (sameOwner(previous, current)) return;
        this.previous = current;
        this.ownerChanged.fire({ current, previous });
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        live.delete(this);
        this.ownerChanged.dispose();
        releaseRegistry();
    }
}
