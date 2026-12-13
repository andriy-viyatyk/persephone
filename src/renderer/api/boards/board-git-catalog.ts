import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { CatalogRefreshState } from "../../../shared/board/catalog-result";
import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import { TGlobalState } from "../../core/state/state";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";
import { adoptDefaultSource } from "./board-git-adoption";
import { errMessage } from "../../../shared/utils";
import { catalogSources } from "../catalog/catalog-sources";

interface CatalogMirrorState {
    results: Record<string, CatalogRefreshState>;
    loaded: boolean;
    sourceRevision: number;
}

class BoardGitCatalog {
    private readonly state = new TGlobalState<CatalogMirrorState>({ results: {}, loaded: false, sourceRevision: 0 });
    private started = false;
    private pulls = new Map<string, Promise<void>>();
    private adoptions = new Map<string, Promise<void>>();
    private pending = new Set<string>();

    private loading?: Promise<void>;

    /** Load once; the source-list and refresh events keep the mirror current afterwards. Re-syncing on every call
     *  fed back into the subscribers that call it (published list, toolbar, editor registry) and spun the renderer. */
    load(): Promise<void> {
        this.loading ??= this.loadOnce().catch((error: unknown) => { this.loading = undefined; throw error; });
        return this.loading;
    }

    /** Re-read the source list and every last result now; for actions that just changed a catalog (not for
     *  subscribers, which must not trigger it). */
    async sync(): Promise<void> {
        await this.load();
        await this.reloadSources();
        await Promise.all(catalogSources.getSources().map((source) => this.pull(source.key)));
    }

    private async loadOnce(): Promise<void> {
        this.start();
        await Promise.all([this.reloadSources(), boardInstallRegistry.load()]);
        const sources = catalogSources.getSources();
        await Promise.all(sources.map((source) => this.pull(source.key)));
        this.state.update((state) => { state.loaded = true; });
        const defaultSource = sources.find((source) => source.isDefault && source.enabled);
        const defaultState = defaultSource ? this.get(defaultSource.key) : undefined;
        if (defaultState?.result && !defaultState.lastError) this.adopt(defaultState.result);
    }

    private start(): void {
        if (this.started) return;
        this.started = true;
        catalogSources.subscribe(() => {
            const sources = catalogSources.getSources();
            const retained = new Set(sources.map((source) => source.key));
            this.state.update((state) => {
                state.sourceRevision = catalogSources.getRevision();
                state.results = Object.fromEntries(Object.entries(state.results).filter(([key]) => retained.has(key)));
            });
            if (!catalogSources.isLoaded()) return;
            void Promise.all(sources.map((source) => this.pull(source.key))).catch((error: unknown) => {
                console.error(`Git board source list handling failed: ${errMessage(error)}`);
            });
        });
        rendererEvents.eBoardCatalogRefreshed.subscribe(({ sourceKey }) => {
            void this.onRefreshed(sourceKey).catch((error: unknown) => {
                console.error(`Git board catalog refresh handling failed: ${errMessage(error)}`);
            });
        });
    }

    /** Re-read the source list now (TOCTOU re-check after an await). One IPC read; does not pull results. */
    async reloadSources(): Promise<void> {
        await catalogSources.reloadSources();
    }

    private async onRefreshed(sourceKey: string): Promise<void> {
        await this.pull(sourceKey);
        const state = this.get(sourceKey);
        if (this.isEnabledDefaultSource(sourceKey) && state?.result && !state.lastError) {
            const result = state.result;
            setTimeout(() => { void this.adopt(result); }, 0);
        }
    }

    private async adopt(result: NonNullable<CatalogRefreshState["result"]>): Promise<void> {
        const existing = this.adoptions.get(result.sourceKey);
        if (existing) return existing;
        const operation = this.adoptDefault(result).finally(() => this.adoptions.delete(result.sourceKey));
        this.adoptions.set(result.sourceKey, operation);
        return operation;
    }

    private async adoptDefault(result: NonNullable<CatalogRefreshState["result"]>): Promise<void> {
        if (!this.isEnabledDefaultSource(result.sourceKey) || !boardInstallRegistry.isLoaded()) return;
        try {
            await adoptDefaultSource(result, { loadRegistry: false, isAdoptable: (key) => this.confirmEnabledDefaultSource(key) });
        }
        catch (error) { console.error(`Git board adoption failed: ${errMessage(error)}`); }
    }

    private pull(key: string): Promise<void> {
        this.pending.add(key);
        const current = this.pulls.get(key);
        if (current) return current;
        const operation = (async () => {
            do {
                this.pending.delete(key);
                const revision = catalogSources.getRevision();
                const result = await api.getBoardCatalogLastResult(key);
                if (revision !== catalogSources.getRevision()) {
                    if (this.getSource(key)) this.pending.add(key);
                    continue;
                }
                if (!this.getSource(key)) continue;
                if (JSON.stringify(this.state.get().results[key]) === JSON.stringify(result)) continue;
                this.state.update((state) => {
                    state.results = { ...state.results, [key]: result };
                });
            } while (this.pending.has(key));
        })().finally(() => this.pulls.delete(key));
        this.pulls.set(key, operation);
        return operation;
    }

    get(sourceKey: string): CatalogRefreshState | undefined { return this.state.get().results[sourceKey]; }
    getSource(sourceKey: string): BoardCatalogSourceEntry | undefined { return catalogSources.getSources().find((source) => source.key === sourceKey); }
    getSources(): BoardCatalogSourceEntry[] { return catalogSources.getSources(); }
    getEnabledSources(): BoardCatalogSourceEntry[] {
        return catalogSources.getSources().filter((source) => source.enabled);
    }
    private defaultKey(): string | undefined { return catalogSources.getSources().find((source) => source.isDefault)?.key; }

    /** Owning source of an installed board: its `source` for a Git install, the default source for a ZIP install (no
     *  `source`). undefined when there is no entry or no default source is known. */
    owningSourceKey(installed: InstalledBoardEntry | undefined): string | undefined {
        if (!installed) return undefined;
        return installed.source ?? this.defaultKey();
    }
    /** True when the key names a known, enabled source. */
    isSourceEnabled(key: string | undefined): boolean {
        return !!key && !!this.getSource(key)?.enabled;
    }
    /** The source is the default one and enabled (the only source ZIP installs are adopted into). */
    isEnabledDefaultSource(key: string | undefined): boolean {
        const source = key ? this.getSource(key) : undefined;
        return !!source?.isDefault && source.enabled;
    }
    /** Re-read, then answer: use after an await when an earlier check may be stale. */
    async confirmSourceEnabled(key: string | undefined): Promise<boolean> {
        await this.reloadSources();
        return this.isSourceEnabled(key);
    }
    async confirmEnabledDefaultSource(key: string | undefined): Promise<boolean> {
        await this.reloadSources();
        return this.isEnabledDefaultSource(key);
    }
    async refresh(): Promise<void> {
        await Promise.all(this.getEnabledSources().map((source) => this.refreshSource(source.key)));
    }
    /** Refresh one source and land its result in the mirror at once (the main-process event then re-pulls the same state). */
    async refreshSource(key: string): Promise<void> {
        const revision = catalogSources.getRevision();
        const result = await api.refreshBoardCatalog(key);
        const source = this.getSource(key);
        if (revision !== catalogSources.getRevision() || !source?.enabled) return;
        this.state.update((state) => { state.results = { ...state.results, [key]: result }; });
        if (source.isDefault && !result.lastError && result.result) await this.adopt(result.result);
    }
    /** The sources with `lastRefreshedAt` / `lastError` taken from the pulled results. The source list itself only
     *  changes on the source-list event, but a refresh only updates `results`; entries without a pulled result keep the
     *  values the list call returned. Same mapping as main's `toSourceEntry`. */
    getSourceEntries(): BoardCatalogSourceEntry[] {
        const { results } = this.state.get();
        return catalogSources.getSources().map((source) => {
            const state = results[source.key];
            if (!state) return source;
            const entry: BoardCatalogSourceEntry = { ...source };
            delete entry.lastRefreshedAt;
            delete entry.lastError;
            if (state.result) entry.lastRefreshedAt = state.result.refreshedAt;
            if (state.lastError) entry.lastError = state.lastError;
            return entry;
        });
    }
    subscribe(listener: () => void): () => void { return this.state.subscribe(listener); }
}

export const boardGitCatalog = new BoardGitCatalog();
