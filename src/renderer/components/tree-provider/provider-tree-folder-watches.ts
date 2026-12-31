import type { ITreeProvider } from "../../api/types/io.tree";
import { isFolderWatchable, type ClassifiedTreeWatchBatch } from "../../content/tree-providers/tree-provider-capabilities";
import type { TreeProviderNode } from "./tree-provider-node";
import { treeItemListPath } from "./tree-provider-path";

interface FolderWatch {
    path: string;
    dispose: () => void;
    active: boolean;
    pending: boolean;
    flushing: boolean;
    pendingBatch?: ClassifiedTreeWatchBatch;
}

/** Watches the folders whose content the tree shows. */
export class ProviderTreeFolderWatches {
    private provider: ITreeProvider | undefined;
    private readonly active = new Map<string, FolderWatch>();

    constructor(private readonly onChange: (batch: ClassifiedTreeWatchBatch, isCurrent: () => boolean) => Promise<void>) {}

    reconcile(
        provider: ITreeProvider,
        tree: TreeProviderNode | null,
        isOpen: (folder: TreeProviderNode) => boolean,
    ): void {
        if (this.provider !== provider) {
            this.clear();
            this.provider = provider;
        }
        if (!isFolderWatchable(provider)) {
            this.clear();
            return;
        }

        const desired = new Map<string, string>();
        const rootPath = provider.rootPath;
        if (!tree) {
            desired.set(rootPath, rootPath);
        } else {
            const walk = (node: TreeProviderNode): void => {
                if (!node.data.isDirectory || !isOpen(node)) return;
                desired.set(node.data.href, treeItemListPath(provider, node.data));
                node.items?.forEach(walk);
            };
            walk(tree);
        }

        for (const [href, watch] of this.active) {
            if (desired.get(href) === watch.path) continue;
            watch.active = false;
            watch.dispose();
            this.active.delete(href);
        }
        for (const [href, path] of desired) {
            if (this.active.has(href)) continue;
            const watch: FolderWatch = { path, dispose: (): void => undefined, active: true, pending: false, flushing: false };
            watch.dispose = provider.watchFolder(href, path, batch => {
                if (this.active.get(href) !== watch || !watch.active) return;
                if (watch.flushing) {
                    watch.pending = true;
                    watch.pendingBatch = batch;
                    return;
                }
                watch.flushing = true;
                void this.flush(href, watch, batch);
            });
            this.active.set(href, watch);
        }
    }

    dispose(): void {
        this.clear();
        this.provider = undefined;
    }

    private async flush(href: string, watch: FolderWatch, batch: ClassifiedTreeWatchBatch): Promise<void> {
        try {
            do {
                watch.pending = false;
                if (this.active.get(href) !== watch || !watch.active) return;
                await this.onChange(batch, () => this.active.get(href) === watch && watch.active);
                batch = watch.pendingBatch ?? { relist: [{ href }] };
                watch.pendingBatch = undefined;
            } while (watch.pending && this.active.get(href) === watch && watch.active);
        } finally {
            watch.flushing = false;
        }
    }

    private clear(): void {
        for (const watch of this.active.values()) {
            watch.active = false;
            watch.dispose();
        }
        this.active.clear();
    }
}
