import { KeyedSerialQueue } from "../../shared/serial-queue";

/** Serializes catalog lifecycle work and per-folder Git operations. */
export class CatalogOperationQueue {
    private readonly roots = new KeyedSerialQueue();
    private readonly sources = new KeyedSerialQueue();

    runSource<T>(sourceKey: string, operation: () => Promise<T> | T): Promise<T> {
        return this.sources.run(sourceKey, operation);
    }

    runRootAndSource<T>(rootKey: string, sourceKey: string, operation: () => Promise<T> | T): Promise<T> {
        return this.roots.run(rootKey, () => this.sources.run(sourceKey, operation));
    }
}

export const catalogOperationQueue = new CatalogOperationQueue();
