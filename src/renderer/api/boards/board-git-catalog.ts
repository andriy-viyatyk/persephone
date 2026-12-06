import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { CatalogRefreshState } from "../../../shared/board/catalog-result";
import { DEFAULT_CATALOG_SOURCE, catalogSourceIdentity } from "../../../shared/board/catalog-source";
import { TGlobalState } from "../../core/state/state";
import { boardInstallRegistry } from "./board-install-registry";
import { adoptDefaultSource } from "./board-git-adoption";
import { errMessage } from "../../../shared/utils";

// A plain record, not a Map: TGlobalState drafts with Immer, which has no MapSet plugin loaded.
type CatalogMirrorState = { results: Record<string, CatalogRefreshState>; loaded: boolean };

class BoardGitCatalog {
    private readonly state = new TGlobalState<CatalogMirrorState>({ results: {}, loaded: false });
    private started = false;
    private pulls = new Map<string, Promise<void>>();
    private pending = new Set<string>();
    private defaultKey?: string;

    async load(): Promise<void> {
        this.start();
        const sources = await api.listBoardCatalogSources();
        this.defaultKey = sources.find((source) =>
            catalogSourceIdentity(source) === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE))?.key;
        await Promise.all(sources.map((source) => this.pull(source.key)));
        this.state.update((state) => { state.loaded = true; });
        // The startup refresh can finish before this window subscribes, so adopt from the last good result too.
        // Adoption is local (hashing only) and idempotent.
        const result = this.defaultKey ? this.get(this.defaultKey)?.result : undefined;
        if (result) {
            void adoptDefaultSource(result).catch((error: unknown) => {
                console.error(`Git board adoption failed: ${errMessage(error)}`);
            });
        }
    }

    private start(): void {
        if (this.started) return;
        this.started = true;
        rendererEvents.eBoardCatalogRefreshed.subscribe(({ sourceKey }) => {
            void this.onRefreshed(sourceKey).catch((error: unknown) => {
                console.error(`Git board catalog refresh handling failed: ${errMessage(error)}`);
            });
        });
    }

    private async onRefreshed(sourceKey: string): Promise<void> {
        await this.pull(sourceKey);
        const result = this.get(sourceKey)?.result;
        try {
            if (result && (sourceKey === this.defaultKey
                || catalogSourceIdentity(result.source) === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE))) {
                await adoptDefaultSource(result);
            }
        } finally {
            await boardInstallRegistry.load();
        }
    }

    private pull(key: string): Promise<void> {
        this.pending.add(key);
        const current = this.pulls.get(key);
        if (current) return current;
        const operation = (async () => {
            do {
                this.pending.delete(key);
                const result = await api.getBoardCatalogLastResult(key);
                this.state.update((state) => {
                    state.results = { ...state.results, [key]: result };
                });
            } while (this.pending.has(key));
        })().finally(() => this.pulls.delete(key));
        this.pulls.set(key, operation);
        return operation;
    }

    get(sourceKey: string): CatalogRefreshState | undefined { return this.state.get().results[sourceKey]; }
    getDefaultKey(): string | undefined { return this.defaultKey; }
    subscribe(listener: () => void): () => void { return this.state.subscribe(listener, (state) => state.results); }
}

export const boardGitCatalog = new BoardGitCatalog();
