import fs from "node:fs/promises";
import path from "node:path";
import { assertCatalogSourceKey, catalogSourceDisplayName, catalogSourceIdentity, DEFAULT_CATALOG_SOURCE, isCatalogSourceKey, normalizeCatalogSourceInput,
    type CatalogSource, type CatalogSourceInput } from "../../shared/board/catalog-source";
import type { CatalogRefreshState } from "../../shared/board/catalog-result";
import { CATALOG_SOURCE_UNAVAILABLE } from "../../shared/catalog/catalog-install";
import { codedError } from "../../shared/coded-error";
import { catalogInstallStore } from "../catalog/catalog-install-store";
import { coalescePendingCall } from "../core/coalesce-pending-call";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { catalogErrorCodeOf, redactCatalogErrorDetail } from "../../shared/board/catalog-error";
import { getDataFolder } from "../core/utils";
import { CatalogSourceRegistry, catalogSourceRegistry, catalogSourceKey, type RegisteredCatalogSource } from "./source-registry";
import { catalogResultStore } from "./result-store";
import { catalogRepository } from "./catalog-repository";
import { CatalogRefreshFlow } from "./refresh-flow";
import { catalogOperationQueue } from "./catalog-operation-queue";
import { openWindows } from "../windows/open-windows";
import type { AddCatalogSourceResult, BoardCatalogSourceEntry } from "../../shared/board/board-checkout";
import { GIT_PUSH_DEADLINE_MS } from "../git/git-runner";

const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);

/** A source that is mid-lifecycle. Absent = ready. `adding` keeps the staged object for ownership checks. */
type SourcePhase =
    | { readonly phase: "adding"; readonly identity: string; readonly staged: RegisteredCatalogSource }
    | { phase: "removing"; identity: string | undefined };     // identity is known only after the registry lookup

type SourceMessages = { missing?: string; busy?: string; disabled?: string };

/**
 * Source lifecycle state lives in `phases`. `refreshCalls` and `inFlight` stay separate: they are refresh-coalescing state
 * cleared when a refresh settles (`clearSettled`), not by a lifecycle transition.
 */
export class CatalogService {
    private readonly refreshFlow = new CatalogRefreshFlow(catalogRepository, catalogResultStore);
    private readonly refreshCalls = new Map<string, () => Promise<CatalogRefreshState>>();
    private readonly inFlight = new Map<string, Promise<CatalogRefreshState>>();
    private readonly removalQueue = new SerialQueue();
    private readonly lifecycleQueue = new SerialQueue();
    private readonly phases = new Map<string, SourcePhase>();
    private initialization?: Promise<void>;

    constructor(private readonly registry: CatalogSourceRegistry) {}

    listSources(): Promise<RegisteredCatalogSource[]> {
        return this.registry.listSources();
    }

    async initialize(): Promise<void> {
        this.initialization ??= this.initializeOnce();
        return this.initialization;
    }

    async listBoardCatalogSources(): Promise<BoardCatalogSourceEntry[]> {
        const sources = await this.registry.listSources();
        return Promise.all(sources.map(async (source) => this.toSourceEntry(source, await this.refreshFlow.getLastResult(source.key))));
    }

    /**
     * Disabled-source policy (one place):
     *  - A source being removed is never usable. A source being added is usable by operations that run after its add released
     *    the source lock (it may still be marked "adding" for an instant after it is registered), and unusable by lifecycle
     *    operations (`rejectAdding`: refresh, enable, move).
     *  - Disabling a source stops refreshing it (`refresh`) and adopting a release into an existing install (`adopt`).
     *    Boards already installed from it keep working, including operations that contact the remote (install, switch,
     *    listBranches, listCommits, status, discard, dropIndex, Publish, Push, Release and their file reviews).
     *    Relinking after a push calls `refreshWhileSourceLocked`, which refreshes the catalog, so it needs an enabled source.
     */
    async requireSource(key: string, requirement: { enabled: boolean; rejectAdding?: boolean; messages?: SourceMessages }): Promise<RegisteredCatalogSource> {
        const fallback = requirement.enabled
            ? `Catalog source ${key} is disabled, not registered, or is being removed.`
            : `Catalog source ${key} is not registered or is being removed.`;
        const messages = requirement.messages ?? {};
        const phase = this.phases.get(key)?.phase;
        if (phase === "removing" || (phase === "adding" && requirement.rejectAdding)) throw codedError(CATALOG_SOURCE_UNAVAILABLE, messages.busy ?? fallback);
        const source = await this.registry.getSource(key);
        if (!source) throw codedError(CATALOG_SOURCE_UNAVAILABLE, messages.missing ?? fallback);
        if (requirement.enabled && !source.enabled) throw codedError(CATALOG_SOURCE_UNAVAILABLE, messages.disabled ?? fallback);
        return source;
    }

    async addSource(input: CatalogSourceInput): Promise<AddCatalogSourceResult> {
        try { await this.initialize(); }
        catch (error) { return this.addFailure(error); }
        let staged: RegisteredCatalogSource;
        try { staged = await this.reserveNewSource(input); }
        catch (error) { return this.addFailure(error); }
        try {
            return await catalogOperationQueue.runSource(staged.key, async () => {
                try {
                    const state = await this.refreshStagedSourceWhileLocked(staged);
                    if (state.lastError) throw Object.assign(new Error(state.lastError.message), { catalogErrorCode: state.lastError.code });
                    if (!state.result) throw new Error("The initial catalog refresh returned no result.");
                    const entry = this.toSourceEntry(staged, state);
                    const registered = await this.registry.commitStagedSource(staged);
                    this.broadcastSourcesChanged();
                    return { ok: true, source: { ...entry, isDefault: false, key: registered.key } };
                } catch (error) {
                    return this.rollbackStagedAdd(staged, error);
                }
            });
        } finally {
            await this.lifecycleQueue.run(async () => {
                const entry = this.phases.get(staged.key);
                if (entry?.phase === "adding" && entry.staged === staged) this.phases.delete(staged.key);
            });
        }
    }

    async removeSource(key: string): Promise<void> {
        assertCatalogSourceKey(key);
        if (key === catalogSourceKey(DEFAULT_CATALOG_SOURCE)) throw new Error("The default catalog source cannot be removed.");
        await this.lifecycleQueue.run(async () => {
            if (this.phases.get(key)?.phase === "adding") throw new Error("This catalog source is being added.");
            this.phases.set(key, { phase: "removing", identity: undefined });
        });
        await this.removalQueue.run(async () => {
            try {
                const source = await this.registry.getSource(key);
                if (!source) throw new Error(`Catalog source ${key} is not registered.`);
                if (catalogSourceIdentity(source) === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)) throw new Error("The default catalog source cannot be removed.");
                this.phases.set(key, { phase: "removing", identity: catalogSourceIdentity(source) });
                await this.inFlight.get(key)?.catch((): undefined => undefined);
                await catalogOperationQueue.runSource(key, async () => {
                    await catalogInstallStore.removeSource(key);
                    await fs.rm(this.sourceDirectory(key), { recursive: true, force: true });
                    await this.registry.removeSource(key);
                    catalogResultStore.clear(key);
                    this.refreshCalls.delete(key);
                    this.inFlight.delete(key);
                });
                this.broadcastSourcesChanged();
            } catch (error) {
                const detail = redactCatalogErrorDetail(errMessage(error));
                throw new Error(`Could not remove catalog source ${key}: ${detail}`, { cause: error });
            } finally {
                this.phases.delete(key);
            }
        });
    }

    async setSourceEnabled(key: string, enabled: boolean): Promise<void> {
        if (!isCatalogSourceKey(key) || typeof enabled !== "boolean") throw new TypeError("Invalid catalog enable operation.");
        await this.lifecycleQueue.run(() => this.requireSource(key, LIFECYCLE_PRE_LOCK(key)));
        await catalogOperationQueue.runSource(key, async () => {
            await this.requireSource(key, LIFECYCLE_IN_LOCK(key));
            await this.registry.setSourceEnabled(key, enabled);
            this.broadcastSourcesChanged();
        });
    }

    async moveSource(key: string, direction: "up" | "down"): Promise<void> {
        if (!isCatalogSourceKey(key) || (direction !== "up" && direction !== "down")) throw new TypeError("Invalid catalog move operation.");
        await this.lifecycleQueue.run(() => this.requireSource(key, LIFECYCLE_PRE_LOCK(key)));
        await catalogOperationQueue.runSource(key, async () => {
            await this.requireSource(key, LIFECYCLE_IN_LOCK(key));
            await this.registry.moveSource(key, direction);
            this.broadcastSourcesChanged();
        });
    }

    async refresh(sourceKey?: string): Promise<CatalogRefreshState> {
        const key = sourceKey ?? sourceKeyForDefault(await this.registry.listSources());
        const source = await this.requireSource(key, {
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
        const current = await this.requireSource(key, { enabled: true, messages: { busy: text, missing: text, disabled: text } });
        if (source && !sameSource(source, current)) throw new Error(text);
        const state = await this.refreshFlow.refresh(key, current);
        this.broadcastRefreshed(key);
        return state;
    }

    async getLastResult(sourceKey?: string): Promise<CatalogRefreshState> {
        const sources = await this.registry.listSources();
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

    private async initializeOnce(): Promise<void> {
        const sources = await this.registry.listSources();
        await this.cleanupOrphanSourceDirectories(sources);
    }

    private async cleanupOrphanSourceDirectories(sources: RegisteredCatalogSource[]): Promise<void> {
        const registered = new Set(sources.map((source) => source.key));
        const parent = path.join(getDataFolder(), "board-sources");
        let entries;
        try { entries = await fs.readdir(parent, { withFileTypes: true }); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            const detail = redactCatalogErrorDetail(errMessage(error));
            throw new Error(`Could not enumerate catalog source folders: ${detail}`, { cause: error });
        }
        for (const entry of entries) {
            if (!entry.isDirectory() || !isCatalogSourceKey(entry.name) || registered.has(entry.name)) continue;
            const directory = path.resolve(parent, entry.name);
            if (path.dirname(directory) !== path.resolve(parent)) continue;
            await this.removalQueue.run(async () => fs.rm(directory, { recursive: true, force: true }));
            console.info(`Removed orphan board catalog source directory ${entry.name}: ${directory}`);
            catalogResultStore.clear(entry.name);
        }
    }

    private async reserveNewSource(input: CatalogSourceInput): Promise<RegisteredCatalogSource> {
        const source = normalizeCatalogSourceInput(input);
        const identity = catalogSourceIdentity(source);
        const key = catalogSourceKey(source);
        return this.lifecycleQueue.run(async () => {
            if (this.isRemoving(key, identity)) throw new Error("This catalog source is being removed.");
            const registered = await this.registry.listSources();
            if (this.isAdding(identity) || registered.some((entry) => catalogSourceIdentity(entry) === identity)) {
                throw new Error("This catalog source is already registered or being added.");
            }
            if (registered.some((entry) => entry.key === key)) throw new Error(`Catalog source key collision for ${key}.`);
            const staged: RegisteredCatalogSource = { ...source, key, enabled: true };
            this.phases.set(key, { phase: "adding", identity, staged });
            return staged;
        });
    }

    private async refreshStagedSourceWhileLocked(staged: RegisteredCatalogSource): Promise<CatalogRefreshState> {
        const entry = this.phases.get(staged.key);
        if (entry?.phase !== "adding" || entry.staged !== staged) {
            throw new Error("The staged catalog source is not owned by this add operation.");
        }
        return this.refreshFlow.refresh(staged.key, staged, { deadlineMs: GIT_PUSH_DEADLINE_MS });
    }

    private async rollbackStagedAdd(staged: RegisteredCatalogSource, originalError: unknown): Promise<AddCatalogSourceResult> {
        const message = redactCatalogErrorDetail(errMessage(originalError));
        const code = catalogErrorCodeOf(originalError, message);
        let cleanupError: string | undefined;
        try {
            const existing = await this.registry.getSource(staged.key);
            if (existing) throw new Error("The staged key is registered; its data was preserved to protect that source.");
            catalogResultStore.clear(staged.key);
            await fs.rm(this.sourceDirectory(staged.key), { recursive: true, force: true });
        } catch (error) {
            cleanupError = redactCatalogErrorDetail(errMessage(error));
            console.error(`Could not roll back added catalog source ${staged.key}: ${cleanupError}`);
        }
        return { ok: false, code, message: cleanupError
            ? `${message} Rollback failed: ${cleanupError}`
            : message };
    }

    private addFailure(error: unknown): AddCatalogSourceResult {
        const message = redactCatalogErrorDetail(errMessage(error));
        return { ok: false, code: catalogErrorCodeOf(error, message), message };
    }

    private toSourceEntry(source: RegisteredCatalogSource, state: CatalogRefreshState): BoardCatalogSourceEntry {
        return {
            key: source.key, url: source.url, branch: source.branch,
            isDefault: catalogSourceIdentity(source) === DEFAULT_IDENTITY,
            ...(source.name ? { name: source.name } : {}), enabled: source.enabled,
            displayName: catalogSourceDisplayName(source, source.name),
            ...(state.result ? { lastRefreshedAt: state.result.refreshedAt } : {}),
            ...(state.lastError ? { lastError: state.lastError } : {}),
        };
    }

    private isRemoving(key: string, identity: string): boolean {
        return this.phases.get(key)?.phase === "removing"
            || [...this.phases.values()].some((entry) => entry.phase === "removing" && entry.identity === identity);
    }

    private isAdding(identity: string): boolean {
        return [...this.phases.values()].some((entry) => entry.phase === "adding" && entry.identity === identity);
    }

    private sourceDirectory(key: string): string {
        return path.join(getDataFolder(), "board-sources", key);
    }

    private broadcastRefreshed(key: string): void {
        try { openWindows.send("eBoardCatalogRefreshed", { sourceKey: key }); }
        catch (error) { console.warn(`Could not broadcast refreshed board catalog ${key}: ${redactCatalogErrorDetail(errMessage(error))}`); }
    }

    private broadcastSourcesChanged(): void {
        try { openWindows.send("eBoardCatalogSourcesChanged", {}); }
        catch (error) { console.warn(`Could not broadcast board catalog source changes: ${redactCatalogErrorDetail(errMessage(error))}`); }
    }

    private clearSettled(key: string, call: (() => Promise<CatalogRefreshState>) | undefined, promise: Promise<CatalogRefreshState>): void {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
        if (this.refreshCalls.get(key) === call) this.refreshCalls.delete(key);
    }
}

function sameSource(left: CatalogSource, right: CatalogSource): boolean {
    return left.url === right.url && left.branch === right.branch;
}

const LIFECYCLE_PRE_LOCK = (key: string) => ({
    enabled: false, rejectAdding: true,
    messages: { busy: "Catalog source is being added or removed.", missing: `Catalog source ${key} is not registered.` },
});
const LIFECYCLE_IN_LOCK = (key: string) => ({
    enabled: false,
    messages: { busy: "Catalog source is being removed.", missing: `Catalog source ${key} is not registered.` },
});

function sourceKeyForDefault(sources: Awaited<ReturnType<CatalogSourceRegistry["listSources"]>>): string {
    const identity = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
    const source = sources.find((entry) => catalogSourceIdentity(entry) === identity);
    return source?.key ?? catalogSourceKey(DEFAULT_CATALOG_SOURCE);
}

export const boardCatalogService = new CatalogService(catalogSourceRegistry);
