import { moduleService } from "../../api/module-service/module-service";
import type { ClassifiedTreeWatchBatch } from "./tree-provider-capabilities";
import type { AcceptedTreeProviderTracker } from "./accepted-tree-provider-tracker";

interface FolderIntent {
    href: string;
    path: string;
    generation: number;
    unsubscribe?: () => void;
    notify: (batch: ClassifiedTreeWatchBatch) => void;
}

let nextExplorerId = 1;

/** Owns board service watch intents for one Explorer instance. */
export class BoardTreeWatches {
    private readonly explorerId = nextExplorerId++;
    private readonly intents = new Map<number, FolderIntent>();
    private readonly unsubscribeOwner: () => void;
    private disposed = false;
    private nextSubscriptionId = 1;
    private nextIntentId = 1;

    constructor(
        private readonly type: string,
        private readonly config: Record<string, unknown>,
        private readonly tracker: AcceptedTreeProviderTracker,
    ) {
        this.unsubscribeOwner = tracker.onOwnerChanged(({ current }) => this.restartIntents(current !== undefined));
    }

    watch(href: string, path: string, notify: (batch: ClassifiedTreeWatchBatch) => void): () => void {
        const key = this.nextIntentId++;
        const intent: FolderIntent = { href, path, generation: 1, notify };
        this.intents.set(key, intent);
        void this.start(intent, key);
        let done = false;
        return () => {
            if (done) return;
            done = true;
            if (this.intents.get(key) !== intent) return;
            intent.generation++;
            intent.unsubscribe?.();
            this.intents.delete(key);
        };
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.unsubscribeOwner();
        for (const intent of this.intents.values()) {
            intent.generation++;
            intent.unsubscribe?.();
        }
        this.intents.clear();
    }

    private start = async (intent: FolderIntent, key: number): Promise<void> => {
        const generation = intent.generation;
        try {
            const accepted = await this.tracker.require();
            if (this.disposed || this.intents.get(key) !== intent || intent.generation !== generation) return;
            if (!this.tracker.isCurrent(accepted.boardRoot)) return;
            const subscriptionId = `tree-folder:${this.explorerId}:${this.nextSubscriptionId++}`;
            intent.unsubscribe = moduleService.subscribeProvider(
                accepted.boardRoot,
                {
                    kind: "provider",
                    operation: "watchSubscribe",
                    type: this.type,
                    config: this.config,
                    subscriptionId,
                    treePath: intent.path,
                },
                () => {
                    if (this.intents.get(key) === intent && intent.generation === generation) {
                        intent.notify({ relist: [{ href: intent.href }] });
                    }
                },
                () => {
                    if (this.intents.get(key) === intent && intent.generation === generation) {
                        intent.notify({ relist: [{ href: intent.href }] });
                    }
                },
            );
        } catch {
            // Watch is optional. Listing remains available when no accepted service can watch.
        }
    };

    private restartIntents(hasOwner: boolean): void {
        if (this.disposed) return;
        for (const [key, intent] of this.intents) {
            intent.generation++;
            intent.unsubscribe?.();
            intent.unsubscribe = undefined;
            if (hasOwner) void this.start(intent, key);
        }
    }
}
