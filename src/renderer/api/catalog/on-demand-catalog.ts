import { api } from "../../../ipc/renderer/api";
import type { OnDemandCatalogEntry, OnDemandCatalogKind, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { annotateCatalogDuplicates } from "../../../shared/catalog/catalog-result";
import { stringRule, validateCallArguments } from "ai-vision";
import { errMessage } from "../../../shared/utils";
import { TGlobalState } from "../../core/state/state";
import { catalogSources } from "./catalog-sources";

export interface OnDemandCatalogState {
    loaded: boolean;
    loading: boolean;
    sources: OnDemandCatalogSourceResult[];
    /** Why the last load failed. */
    error?: string;
}

const SEARCH_ARGUMENTS = [stringRule("query", 'catalog.search("manifest")', { required: false })] as const;

/** One renderer-session cache for one catalog kind. No catalog result is persisted. */
export class OnDemandCatalog {
    readonly state = new TGlobalState<OnDemandCatalogState>({ loaded: false, loading: false, sources: [] });
    private generation = 0;
    private cachedRevision = -1;
    private loadingGeneration = -1;
    private loading?: Promise<void>;
    /** Single repositories read while a full load ran; they are newer than what that load returns. */
    private readonly newer = new Map<string, OnDemandCatalogSourceResult>();

    constructor(readonly kind: OnDemandCatalogKind) {
        catalogSources.subscribe(() => {
            this.generation += 1;
            this.cachedRevision = -1;
            this.newer.clear();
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

    /** Read one repository again, for a caller that changed it: no other repository can hold it up. */
    async refreshSource(sourceKey: string): Promise<void> {
        await catalogSources.load();
        if (!catalogSources.getSources().some((source) => source.key === sourceKey && source.enabled)) return;
        const revision = catalogSources.getRevision();
        const result = await api.loadOnDemandCatalogSource(this.kind, sourceKey);
        if (revision !== catalogSources.getRevision()) return;
        if (this.loading) this.newer.set(sourceKey, result);
        this.state.update((state) => { state.sources = withSources(state.sources, [result]); });
    }

    async search(query?: unknown): Promise<OnDemandCatalogSourceResult[]> {
        const [validQuery] = validateCallArguments("catalog.search", [query], SEARCH_ARGUMENTS);
        await this.load();
        return filterCatalogSources(this.state.get().sources, validQuery);
    }

    /** For change notifications: fills the cache after a reset, and never retries a failed load. */
    loadAfterReset(): Promise<void> {
        const { loaded, loading, error } = this.state.get();
        if (loaded || loading || error !== undefined) return Promise.resolve();
        return this.load().catch((): undefined => undefined);
    }

    subscribe(listener: () => void): () => void { return this.state.subscribe(listener); }

    private async loadOnce(generation: number): Promise<void> {
        try {
            await catalogSources.load();
            if (generation !== this.generation) return this.load();
            const revision = catalogSources.getRevision();
            if (this.state.get().loaded && this.cachedRevision === revision) return;
            this.state.update((state) => { state.loading = true; state.error = undefined; });
            const sources = await api.loadOnDemandCatalog(this.kind);
            if (generation !== this.generation || revision !== catalogSources.getRevision()) return this.load();
            this.state.set({ loaded: true, loading: true, sources: withSources(sources, [...this.newer.values()]) });
            this.newer.clear();
            this.cachedRevision = revision;
        } catch (error) {
            if (generation === this.generation) {
                this.state.set({ loaded: false, loading: false, sources: [], error: errMessage(error) });
            }
            throw error;
        }
    }
}

/** Replace or insert these repositories, keeping the source order. */
function withSources(current: OnDemandCatalogSourceResult[], results: OnDemandCatalogSourceResult[]): OnDemandCatalogSourceResult[] {
    if (!results.length) return current;
    const byKey = new Map([...current, ...results].map((source) => [source.sourceKey, source]));
    const order = catalogSources.getSources().map((source) => source.key);
    return annotateCatalogDuplicates([...byKey.values()].sort((left, right) => order.indexOf(left.sourceKey) - order.indexOf(right.sourceKey)));
}

export function filterCatalogSources(sources: OnDemandCatalogSourceResult[], query?: string): OnDemandCatalogSourceResult[] {
    const normalized = query?.trim().toLocaleLowerCase();
    if (!normalized) return sources;
    return sources.map((source) => ({ ...source, entries: source.entries.filter((entry) => matchesQuery(entry, normalized)) }));
}

function matchesQuery(entry: OnDemandCatalogEntry, query: string): boolean {
    return [entry.id, entry.name, entry.description].some((value) => value.toLocaleLowerCase().includes(query));
}

export const toolsetOnDemandCatalog = new OnDemandCatalog("toolset");
export const siteExtensionOnDemandCatalog = new OnDemandCatalog("siteExtension");
