import type { ITreeProvider } from "../../api/types/io.tree";
import { isWatchable, type ClassifiedTreeWatchBatch } from "../../content/tree-providers/tree-provider-capabilities";
import type { ProviderTreeStore, TreeOperation } from "./provider-tree-store";
import type { TreeProviderNode } from "./tree-provider-node";

interface ProviderTreeWatchOptions {
    getProvider: () => ITreeProvider;
    rebuild: () => Promise<void>;
    publish: (tree: TreeProviderNode) => void;
}

/** Owns provider-level watch wiring and serial refreshes for one tree view. */
export class ProviderTreeWatchController {
    private watchSubscription?: () => void;

    constructor(private readonly store: ProviderTreeStore, private readonly options: ProviderTreeWatchOptions) {}

    subscribe(provider: ITreeProvider): void {
        this.watchSubscription?.();
        this.watchSubscription = undefined;
        if (isWatchable(provider)) this.watchSubscription = provider.watch(batch => { void this.queue(batch); });
    }

    queue(batch?: ClassifiedTreeWatchBatch, isWatchCurrent: () => boolean = () => true): Promise<void> {
        const provider = this.options.getProvider();
        return this.store.enqueueWatch(provider, async (operation: TreeOperation, currentBatch) => {
            if (!isWatchCurrent()) return;
            const original = this.store.snapshot;
            if (!original) {
                await this.options.rebuild();
                return;
            }
            try {
                const result = await this.store.refreshWatchBatch(
                    original,
                    currentBatch,
                    () => operation.isCurrent() && this.store.snapshot === original && isWatchCurrent(),
                );
                if (!isWatchCurrent()) return;
                if (!result) {
                    await this.options.rebuild();
                    return;
                }
                if (!result.shouldPublish) return;
                this.options.publish(result.tree);
            } catch {
                await this.options.rebuild();
            }
        }, batch);
    }

    dispose(): void {
        this.watchSubscription?.();
        this.watchSubscription = undefined;
    }
}
