import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { CatalogRefreshState } from "../../../shared/board/catalog-result";
import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import { TGlobalState } from "../../core/state/state";
import { boardInstallRegistry } from "./board-install-registry";
import { adoptDefaultSource } from "./board-git-adoption";
import { errMessage } from "../../../shared/utils";

interface CatalogMirrorState {
    sources: BoardCatalogSourceEntry[];
    results: Record<string, CatalogRefreshState>;
    loaded: boolean;
}

class BoardGitCatalog {
    private readonly state = new TGlobalState<CatalogMirrorState>({ sources: [], results: {}, loaded: false });
    private started = false;
    private pulls = new Map<string, Promise<void>>();
    private adoptions = new Map<string, Promise<void>>();
    private pending = new Set<string>();
    private sourceRevision = 0;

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
        await this.syncSources();
        await Promise.all(this.state.get().sources.map((source) => this.pull(source.key)));
    }

    private async loadOnce(): Promise<void> {
        this.start();
        await Promise.all([this.syncSources(), boardInstallRegistry.load()]);
        const sources = this.state.get().sources;
        await Promise.all(sources.map((source) => this.pull(source.key)));
        this.state.update((state) => { state.loaded = true; });
        const defaultSource = sources.find((source) => source.isDefault && source.enabled);
        const defaultState = defaultSource ? this.get(defaultSource.key) : undefined;
        if (defaultState?.result && !defaultState.lastError) this.adopt(defaultState.result);
    }

    private start(): void {
        if (this.started) return;
        this.started = true;
        rendererEvents.eBoardCatalogSourcesChanged.subscribe(() => {
            void this.syncSources().then(() => Promise.all(
                this.state.get().sources.map((source) => this.pull(source.key)),
            )).catch((error: unknown) => {
                console.error(`Git board source list handling failed: ${errMessage(error)}`);
            });
        });
        rendererEvents.eBoardCatalogRefreshed.subscribe(({ sourceKey }) => {
            void this.onRefreshed(sourceKey).catch((error: unknown) => {
                console.error(`Git board catalog refresh handling failed: ${errMessage(error)}`);
            });
        });
    }

    private async syncSources(): Promise<void> {
        const sources = await api.listBoardCatalogSources();
        const current = this.state.get();
        // An unchanged list must not notify: subscribers reload on change, and a notification per load fans out.
        if (JSON.stringify(current.sources) === JSON.stringify(sources)) return;
        const retained = new Set(sources.map((source) => source.key));
        const results: Record<string, CatalogRefreshState> = {};
        for (const [key, value] of Object.entries(current.results)) {
            if (retained.has(key)) results[key] = value;
        }
        this.sourceRevision++;
        this.state.update((state) => {
            state.sources = sources;
            state.results = results;
        });
    }

    private async onRefreshed(sourceKey: string): Promise<void> {
        await this.pull(sourceKey);
        const source = this.getSource(sourceKey);
        const state = this.get(sourceKey);
        if (source?.isDefault && source.enabled && state?.result && !state.lastError) {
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
        const source = this.getSource(result.sourceKey);
        if (!source?.isDefault || !source.enabled || !boardInstallRegistry.isLoaded()) return;
        try { await adoptDefaultSource(result, false); }
        catch (error) { console.error(`Git board adoption failed: ${errMessage(error)}`); }
    }

    private pull(key: string): Promise<void> {
        this.pending.add(key);
        const current = this.pulls.get(key);
        if (current) return current;
        const operation = (async () => {
            do {
                this.pending.delete(key);
                const revision = this.sourceRevision;
                const result = await api.getBoardCatalogLastResult(key);
                if (revision !== this.sourceRevision) {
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
    getSource(sourceKey: string): BoardCatalogSourceEntry | undefined {
        return this.state.get().sources.find((source) => source.key === sourceKey);
    }
    getSources(): BoardCatalogSourceEntry[] { return this.state.get().sources; }
    getEnabledSources(): BoardCatalogSourceEntry[] {
        return this.state.get().sources.filter((source) => source.enabled);
    }
    getDefaultKey(): string | undefined { return this.state.get().sources.find((source) => source.isDefault)?.key; }
    async refresh(): Promise<void> {
        const sources = this.getEnabledSources();
        await Promise.all(sources.map(async (source) => {
            const revision = this.sourceRevision;
            const result = await api.refreshBoardCatalog(source.key);
            if (revision !== this.sourceRevision || !this.getSource(source.key)?.enabled) return;
            this.state.update((state) => { state.results = { ...state.results, [source.key]: result }; });
            if (source.isDefault && !result.lastError && result.result) await this.adopt(result.result);
        }));
    }
    subscribe(listener: () => void): () => void { return this.state.subscribe(listener); }
}

export const boardGitCatalog = new BoardGitCatalog();
