import type { CatalogRefreshState } from "../../shared/board/catalog-result";
import { redactCatalogErrorDetail } from "../../shared/catalog/catalog-error";
import { catalogSourceIdentity, DEFAULT_CATALOG_SOURCE, type CatalogSource } from "../../shared/catalog/catalog-source";
import { errMessage } from "../../shared/utils";
import { catalogOperationQueue } from "../catalog/catalog-operation-queue";
import { catalogSourceKey, type RegisteredCatalogSource } from "../catalog/catalog-source-registry";
import { catalogSourceService, type CatalogSourceContent, type CatalogSourceService, type CatalogSourceState } from "../catalog/catalog-source-service";
import { coalescePendingCall } from "../core/coalesce-pending-call";
import { GIT_PUSH_DEADLINE_MS } from "../git/git-runner";
import { openWindows } from "../windows/open-windows";
import { boardCatalogRepository } from "./board-catalog-repository";
import { CatalogRefreshFlow } from "./refresh-flow";
import { catalogResultStore } from "./result-store";

/**
 * The board catalog of every source: refresh, last result and release lookup. `refreshCalls` and `inFlight` are
 * refresh-coalescing state, cleared when a refresh settles (`clearSettled`), not by a change of the source.
 */
export class BoardCatalogResults implements CatalogSourceContent {
    private readonly refreshFlow = new CatalogRefreshFlow(boardCatalogRepository, catalogResultStore);
    private readonly refreshCalls = new Map<string, () => Promise<CatalogRefreshState>>();
    private readonly inFlight = new Map<string, Promise<CatalogRefreshState>>();

    constructor(private readonly sources: CatalogSourceService) {}

    async refresh(sourceKey?: string): Promise<CatalogRefreshState> {
        const key = sourceKey ?? sourceKeyForDefault(await this.sources.listSources());
        const source = await this.sources.requireSource(key, {
            enabled: false, rejectAdding: true,
            messages: { missing: `Catalog source ${key} is not registered.`, busy: `Catalog source ${key} is being added or removed.` },
        });

        let call = this.refreshCalls.get(key);
        if (!call) {
            call = coalescePendingCall(() => catalogOperationQueue.runSource(key, () => this.refreshWhileSourceLocked(key, source)));
            this.refreshCalls.set(key, call);
        }
        const promise = call();
        if (!this.inFlight.has(key)) {
            this.inFlight.set(key, promise);
            void promise.then(() => this.clearSettled(key, call, promise), () => this.clearSettled(key, call, promise));
        }
        return promise;
    }

    /** Refresh a registered source when the caller already owns its source lock. */
    async refreshWhileSourceLocked(key: string, source?: CatalogSource): Promise<CatalogRefreshState> {
        const text = `Catalog source ${key} is disabled, being removed, or is not registered.`;
        const current = await this.sources.requireSource(key, { enabled: true, messages: { busy: text, missing: text, disabled: text } });
        if (source && !sameSource(source, current)) throw new Error(text);
        const state = await this.refreshFlow.refresh(key, current);
        this.broadcastRefreshed(key);
        return state;
    }

    async getLastResult(sourceKey?: string): Promise<CatalogRefreshState> {
        const sources = await this.sources.listSources();
        const key = sourceKey ?? sourceKeyForDefault(sources);
        if (!sources.some((source) => source.key === key)) throw new Error(`Catalog source ${key} is not registered.`);
        return this.refreshFlow.getLastResult(key);
    }

    async resolveRelease(sourceKey: string, id: string, version: string): Promise<{ tag: string; commit: string; treeHash?: string } | undefined> {
        const state = await this.getLastResult(sourceKey);
        for (const board of state.result?.boards ?? []) {
            if (board.id !== id) continue;
            const release = board.releases.find((entry) => entry.version === version && !entry.error && !!entry.treeHash);
            if (!release) return undefined;
            return { tag: release.tag, commit: release.commit, ...(release.treeHash ? { treeHash: release.treeHash } : {}) };
        }
        return undefined;
    }

    async getState(key: string): Promise<CatalogSourceState> {
        return sourceState(await this.refreshFlow.getLastResult(key));
    }

    async refreshStaged(staged: RegisteredCatalogSource): Promise<CatalogSourceState> {
        return sourceState(await this.refreshFlow.refresh(staged.key, staged, { deadlineMs: GIT_PUSH_DEADLINE_MS }));
    }

    settled(key: string): Promise<void> | undefined {
        return this.inFlight.get(key)?.then((): void => undefined, (): void => undefined);
    }

    forget(key: string): void {
        catalogResultStore.clear(key);
        this.refreshCalls.delete(key);
        this.inFlight.delete(key);
    }

    private broadcastRefreshed(key: string): void {
        try { openWindows.send("eBoardCatalogRefreshed", { sourceKey: key }); }
        catch (error) { console.warn(`Could not broadcast refreshed board catalog ${key}: ${redactCatalogErrorDetail(errMessage(error))}`); }
    }

    private clearSettled(key: string, call: (() => Promise<CatalogRefreshState>) | undefined, promise: Promise<CatalogRefreshState>): void {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
        if (this.refreshCalls.get(key) === call) this.refreshCalls.delete(key);
    }
}

function sourceState(state: CatalogRefreshState): CatalogSourceState {
    return {
        ...(state.result ? { lastRefreshedAt: state.result.refreshedAt } : {}),
        ...(state.lastError ? { lastError: state.lastError } : {}),
    };
}

function sameSource(left: CatalogSource, right: CatalogSource): boolean {
    return left.url === right.url && left.branch === right.branch;
}

function sourceKeyForDefault(sources: RegisteredCatalogSource[]): string {
    const identity = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
    const source = sources.find((entry) => catalogSourceIdentity(entry) === identity);
    return source?.key ?? catalogSourceKey(DEFAULT_CATALOG_SOURCE);
}

export const boardCatalogResults = new BoardCatalogResults(catalogSourceService);
catalogSourceService.connectContent(boardCatalogResults);
