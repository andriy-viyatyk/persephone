import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { catalogSourceIdentity, DEFAULT_CATALOG_SOURCE, normalizeCatalogSource, type CatalogSource } from "../../shared/board/catalog-source";
import type { CatalogRefreshState } from "../../shared/board/catalog-result";
import { coalescePendingCall } from "../coalesce-pending-call";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { getDataFolder } from "../utils";
import { CatalogSourceRegistry, catalogSourceRegistry, type RegisteredCatalogSource } from "./source-registry";
import { catalogResultStore } from "./result-store";
import { catalogRepository } from "./catalog-repository";
import { CatalogRefreshFlow } from "./refresh-flow";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { openWindows } from "../open-windows";
import type { BoardCatalogSourceEntry } from "../../shared/board/board-checkout";

function sourceKey(source: CatalogSource): string {
    return createHash("sha256").update(catalogSourceIdentity(source), "utf8").digest("hex").slice(0, 16);
}

export class CatalogService {
    private readonly refreshFlow = new CatalogRefreshFlow(catalogRepository, catalogResultStore);
    private readonly refreshCalls = new Map<string, () => Promise<CatalogRefreshState>>();
    private readonly inFlight = new Map<string, Promise<CatalogRefreshState>>();
    private readonly removing = new Map<string, string>();
    private readonly removalQueue = new SerialQueue();

    constructor(private readonly registry: CatalogSourceRegistry) {}

    listSources(): Promise<RegisteredCatalogSource[]> {
        return this.registry.listSources();
    }

    async listBoardCatalogSources(): Promise<BoardCatalogSourceEntry[]> {
        const defaultIdentity = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
        return (await this.registry.listSources()).map(({ key, url, branch }) => ({
            key,
            url,
            branch,
            isDefault: catalogSourceIdentity({ url, branch }) === defaultIdentity,
        }));
    }

    async assertSourceAvailable(key: string): Promise<void> {
        if (this.removing.has(key) || !await this.registry.getSource(key)) throw new Error(`Catalog source ${key} is not registered or is being removed.`);
    }

    async registerSource(input: unknown): Promise<string> {
        const source = normalizeCatalogSource(input);
        const identity = catalogSourceIdentity(source);
        if (this.removing.has(sourceKey(source)) || [...this.removing.values()].includes(identity)) {
            throw new Error("This catalog source is being removed.");
        }
        return this.registry.registerSource(source);
    }

    async removeSource(key: string): Promise<void> {
        if (key === sourceKey(DEFAULT_CATALOG_SOURCE)) throw new Error("The default catalog source cannot be removed.");
        this.removing.set(key, "");
        await this.removalQueue.run(async () => {
            try {
                const source = await this.registry.getSource(key);
                if (!source) throw new Error(`Catalog source ${key} is not registered.`);
                if (catalogSourceIdentity(source) === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)) {
                    throw new Error("The default catalog source cannot be removed.");
                }
                this.removing.set(key, catalogSourceIdentity(source));
                await this.inFlight.get(key)?.catch((): undefined => undefined);
                await catalogOperationQueue.runSource(key, async () => {
                    const sourceDirectory = path.join(getDataFolder(), "board-sources", key);
                    await fs.rm(sourceDirectory, { recursive: true, force: true });
                    await this.registry.removeSource(key);
                    catalogResultStore.clear(key);
                    this.refreshCalls.delete(key);
                    this.inFlight.delete(key);
                });
            } catch (error) {
                throw new Error(`Could not remove catalog source ${key}: ${errMessage(error)}`, { cause: error });
            } finally {
                this.removing.delete(key);
            }
        });
    }

    async refresh(sourceKey?: string): Promise<CatalogRefreshState> {
        const sources = await this.registry.listSources();
        const key = sourceKey ?? sourceKeyForDefault(sources);
        const source = sources.find((entry) => entry.key === key);
        if (!source) throw new Error(`Catalog source ${key} is not registered.`);
        if (this.removing.has(key)) throw new Error(`Catalog source ${key} is being removed.`);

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

    /** Refresh a source when the caller already owns its source lock. */
    async refreshWhileSourceLocked(key: string, source?: CatalogSource): Promise<CatalogRefreshState> {
        const current = await this.registry.getSource(key);
        const registered = source ?? current;
        if (this.removing.has(key) || !registered || !current || registered.url !== current.url || registered.branch !== current.branch) {
            throw new Error(`Catalog source ${key} is being removed or is not registered.`);
        }
        const state = await this.refreshFlow.refresh(key, registered);
        if (state.result && !state.lastError) {
            try { openWindows.send("eBoardCatalogRefreshed", { sourceKey: key }); }
            catch (error) { console.warn(`Could not broadcast refreshed board catalog ${key}: ${errMessage(error)}`); }
        }
        return state;
    }

    async getLastResult(sourceKey?: string): Promise<CatalogRefreshState> {
        const sources = await this.registry.listSources();
        const key = sourceKey ?? sourceKeyForDefault(sources);
        if (!sources.some((source) => source.key === key)) throw new Error(`Catalog source ${key} is not registered.`);
        return this.refreshFlow.getLastResult(key);
    }

    resolveRelease(id: string, version: string): Promise<{ tag: string; commit: string; treeHash?: string } | undefined>;
    resolveRelease(sourceKey: string | undefined, id: string, version: string): Promise<{ tag: string; commit: string; treeHash?: string } | undefined>;
    async resolveRelease(
        sourceKeyOrId: string | undefined,
        idOrVersion: string,
        maybeVersion?: string,
    ): Promise<{ tag: string; commit: string; treeHash?: string } | undefined> {
        const sourceKey = maybeVersion === undefined ? undefined : sourceKeyOrId;
        const id = maybeVersion === undefined ? sourceKeyOrId : idOrVersion;
        const version = maybeVersion === undefined ? idOrVersion : maybeVersion;
        const state = await this.getLastResult(sourceKey);
        for (const board of state.result?.boards ?? []) {
            if (board.id !== id) continue;
            const release = board.releases.find((entry) => entry.version === version && !entry.error && !!entry.treeHash);
            if (!release) return undefined;
            return { tag: release.tag, commit: release.commit, ...(release.treeHash ? { treeHash: release.treeHash } : {}) };
        }
        return undefined;
    }

    private clearSettled(key: string, call: (() => Promise<CatalogRefreshState>) | undefined, promise: Promise<CatalogRefreshState>): void {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
        if (this.refreshCalls.get(key) === call) this.refreshCalls.delete(key);
    }
}

function sourceKeyForDefault(sources: Awaited<ReturnType<CatalogSourceRegistry["listSources"]>>): string {
    const identity = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
    const source = sources.find((entry) => catalogSourceIdentity(entry) === identity);
    if (source) return source.key;
    return sourceKey(DEFAULT_CATALOG_SOURCE);
}

export const boardCatalogService = new CatalogService(catalogSourceRegistry);
