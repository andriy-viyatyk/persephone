import { createHmac, randomBytes } from "node:crypto";
import { errMessage } from "../../shared/utils";
import { boardOwnerLifetime, type BoardOwnerLifetime } from "../board-host/BoardOwnerLifetime";
import type { CapabilityRegistration } from "../capability/capability-registry";
import type { ResumeOwner } from "./ResumeOwner";
import type { BoardOwnerId } from "../../shared/board/board-ids";

interface OwnerState {
    stop: () => void;
    notifiers: Map<string, Map<string, () => void>>;
}

function runListener(listener: () => void): void {
    try { listener(); } catch (error) { console.error(`Owner release listener failed: ${errMessage(error)}`); }
}

/**
 * Derives the opaque owner key of a board page for one provider, and fans the page's release
 * (`BoardOwnerLifetime`) out to the providers that registered a notifier for it.
 */
export class PageChannelOwners {
    private readonly secret = randomBytes(32);
    private readonly states = new Map<string, OwnerState>();

    public constructor(private readonly lifetime: Pick<BoardOwnerLifetime, "scopeOf" | "isBound">) {}

    public ownerFor(input: { ownerId: BoardOwnerId; consumer: string; registration: Pick<CapabilityRegistration, "provider" | "id" | "version"> }): ResumeOwner {
        const { ownerId, consumer, registration } = input;
        // handlerKey is deliberately not part of the key: it changes on every declaration reload.
        const key = createHmac("sha256", this.secret)
            .update(JSON.stringify([ownerId, consumer, registration.provider, registration.id, registration.version]))
            .digest("base64url");
        return { key, onReleased: (notifierId, listener) => this.onReleased(ownerId, key, notifierId, listener) };
    }

    private onReleased(ownerId: BoardOwnerId, key: string, notifierId: string, listener: () => void): () => void {
        if (!this.lifetime.isBound(ownerId)) {
            // The owner was already released (an open racing the page close): notify without waiting.
            queueMicrotask(() => runListener(listener));
            return () => undefined;
        }
        let state = this.states.get(ownerId);
        if (!state) {
            const created: OwnerState = { stop: () => undefined, notifiers: new Map() };
            this.states.set(ownerId, created);
            created.stop = this.lifetime.scopeOf(ownerId).add(() => this.fire(ownerId, created), "page channel owners");
            state = created;
        }
        const owned = state;
        let byNotifier = owned.notifiers.get(key);
        if (!byNotifier) {
            byNotifier = new Map();
            owned.notifiers.set(key, byNotifier);
        }
        byNotifier.set(notifierId, listener);
        return () => {
            const current = owned.notifiers.get(key);
            if (current?.get(notifierId) !== listener) return;
            current.delete(notifierId);
            if (current.size === 0) owned.notifiers.delete(key);
            if (owned.notifiers.size === 0 && this.states.get(ownerId) === owned) {
                this.states.delete(ownerId);
                owned.stop();
            }
        };
    }

    private fire(ownerId: BoardOwnerId, state: OwnerState): void {
        if (this.states.get(ownerId) === state) this.states.delete(ownerId);
        const listeners = [...state.notifiers.values()].flatMap((byNotifier) => [...byNotifier.values()]);
        state.notifiers.clear();
        for (const listener of listeners) runListener(listener);
    }
}

export const pageChannelOwners = new PageChannelOwners(boardOwnerLifetime);
