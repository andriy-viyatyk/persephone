import { api } from "../../../ipc/renderer/api";
import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { stringRule, validateCallArguments } from "ai-vision";
import { TGlobalState } from "../../core/state/state";
import { catalogSources } from "./catalog-sources";

export interface OnDemandCatalogState {
    loaded: boolean;
    loading: boolean;
    sources: OnDemandCatalogSourceResult[];
}

const SEARCH_ARGUMENTS = [stringRule("query", 'catalog.search("manifest")', { required: false })] as const;

/** One renderer-session cache for one catalog kind. No catalog result is persisted. */
export class OnDemandCatalog {
    readonly state = new TGlobalState<OnDemandCatalogState>({ loaded: false, loading: false, sources: [] });
    private generation = 0;
    private cachedRevision = -1;
    private loadingGeneration = -1;
    private loading?: Promise<void>;

    constructor(readonly kind: OnDemandCatalogKind) {
        catalogSources.subscribe(() => {
            this.generation += 1;
            this.cachedRevision = -1;
            this.state.set({ loaded: false, loading: false, sources: [] });
        });
    }

    load(): Promise<void> {
        if (this.state.get().loaded && this.cachedRevision === catalogSources.getRevision()) return Promise.resolve();
        if (this.loading && this.loadingGeneration === this.generation) return this.loading;
        const generation = this.generation;
        this.loadingGeneration = generation;
        const operation = this.loadOnce(generation).finally(() => {
            if (this.loading === operation) {
                this.loading = undefined;
                if (this.generation === generation) this.state.update((state) => { state.loading = false; });
            }
        });
        this.loading = operation;
        return operation;
    }

    async refresh(): Promise<OnDemandCatalogSourceResult[]> {
        await catalogSources.load();
        this.generation += 1;
        this.cachedRevision = -1;
        this.state.set({ loaded: false, loading: false, sources: [] });
        await this.load();
        return this.state.get().sources;
    }

    async search(query?: unknown): Promise<OnDemandCatalogSourceResult[]> {
        const [validQuery] = validateCallArguments("catalog.search", [query], SEARCH_ARGUMENTS);
        await this.load();
        const normalized = validQuery?.trim().toLocaleLowerCase();
        if (!normalized) return this.state.get().sources;
        return this.state.get().sources.map((source) => ({
            ...source,
            entries: source.entries.filter((entry) => matchesQuery(entry, normalized)),
        }));
    }

    subscribe(listener: () => void): () => void { return this.state.subscribe(listener); }

    private async loadOnce(generation: number): Promise<void> {
        await catalogSources.load();
        if (generation !== this.generation) return this.load();
        const revision = catalogSources.getRevision();
        if (this.state.get().loaded && this.cachedRevision === revision) return;
        this.state.update((state) => { state.loading = true; });
        try {
            const sources = await api.loadOnDemandCatalog(this.kind);
            if (generation !== this.generation || revision !== catalogSources.getRevision()) return this.load();
            this.state.set({ loaded: true, loading: true, sources });
            this.cachedRevision = revision;
        } catch (error) {
            if (generation === this.generation) {
                this.state.update((state) => { state.loaded = false; state.sources = []; });
            }
            throw error;
        }
    }
}

function matchesQuery(entry: OnDemandCatalogEntry, query: string): boolean {
    return [entry.id, entry.name, entry.description].some((value) => value.toLocaleLowerCase().includes(query));
}

export const toolsetOnDemandCatalog = new OnDemandCatalog("toolset");
export const siteExtensionOnDemandCatalog = new OnDemandCatalog("siteExtension");
