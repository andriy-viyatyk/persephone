import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import { TGlobalState } from "../../core/state/state";

interface CatalogSourcesState {
    sources: BoardCatalogSourceEntry[];
    revision: number;
    loaded: boolean;
}

/** Shared source ordering, equality and revision owner for board and on-demand catalog mirrors. */
export class CatalogSources {
    private readonly state = new TGlobalState<CatalogSourcesState>({ sources: [], revision: 0, loaded: false });
    private started = false;
    private readRevision = 0;
    private loading?: Promise<void>;

    load(): Promise<void> {
        this.start();
        if (this.state.get().loaded) return Promise.resolve();
        if (this.loading) return this.loading;
        return this.reloadSources();
    }

    reloadSources(): Promise<void> {
        this.start();
        const requestRevision = ++this.readRevision;
        const operation = api.listBoardCatalogSources().then((sources) => {
            if (requestRevision !== this.readRevision) return;
            const current = this.state.get();
            if (current.loaded && JSON.stringify(current.sources) === JSON.stringify(sources)) return;
            this.state.update((state) => {
                state.sources = sources;
                state.loaded = true;
                state.revision += 1;
            });
        }).finally(() => {
            if (this.loading === operation) this.loading = undefined;
        });
        this.loading = operation;
        return operation;
    }

    private start(): void {
        if (this.started) return;
        this.started = true;
        rendererEvents.eBoardCatalogSourcesChanged.subscribe(() => {
            this.state.update((state) => {
                state.loaded = false;
                state.revision += 1;
            });
            void this.reloadSources().catch((error: unknown) => console.error("Catalog source list handling failed:", error));
        });
    }

    getSources(): BoardCatalogSourceEntry[] { return this.state.get().sources; }
    getRevision(): number { return this.state.get().revision; }
    isLoaded(): boolean { return this.state.get().loaded; }
    subscribe(listener: () => void): () => void { return this.state.subscribe(listener); }
}

export const catalogSources = new CatalogSources();

/** The repository's name, also when it is disabled; the key when it is not registered. */
export function catalogSourceName(key: string): string {
    return catalogSources.getSources().find((source) => source.key === key)?.displayName ?? key;
}
