import fs from "node:fs/promises";
import { assertCatalogSourceKey, catalogSourceDisplayName, catalogSourceIdentity, DEFAULT_CATALOG_SOURCE, isCatalogSourceKey, normalizeCatalogSourceInput,
    type AddCatalogSourceResult, type CatalogSourceEntry, type CatalogSourceInput } from "../../shared/catalog/catalog-source";
import { CATALOG_SOURCE_UNAVAILABLE } from "../../shared/catalog/catalog-install";
import { codedError } from "../../shared/coded-error";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { catalogErrorCodeOf, redactCatalogErrorDetail } from "../../shared/catalog/catalog-error";
import { openWindows } from "../windows/open-windows";
import { catalogInstallStore } from "./catalog-install-store";
import { catalogOperationQueue } from "./catalog-operation-queue";
import {
    claimSourceFolderForAdd,
    deleteSourceFolder,
    isSourceFolderDisposable,
    keepSourceFolder,
    markSourceFolderForRemoval,
    sourceFoldersRoot,
} from "./catalog-source-folder";
import { CatalogSourceRegistry, catalogSourceRegistry, catalogSourceKey, type RegisteredCatalogSource } from "./catalog-source-registry";

const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);

/** A source that is mid-lifecycle. Absent = ready. `adding` keeps the staged object for ownership checks. */
type SourcePhase =
    | { readonly phase: "adding"; readonly identity: string; readonly staged: RegisteredCatalogSource }
    | { phase: "removing"; identity: string | undefined };     // identity is known only after the registry lookup

type SourceMessages = { missing?: string; busy?: string; disabled?: string };

/** The last refresh of a source, as the source list shows it. */
export type CatalogSourceState = Pick<CatalogSourceEntry, "lastRefreshedAt" | "lastError">;

/**
 * The refreshed catalog that belongs to a source. The layer above supplies it (`BoardCatalogResults`), because a new
 * source is accepted only after its first refresh, and this folder does not know what a refresh reads.
 */
export interface CatalogSourceContent {
    getState(key: string): Promise<CatalogSourceState>;
    /** First refresh of a source that is not registered yet. The caller holds the source lock. */
    refreshStaged(staged: RegisteredCatalogSource): Promise<CatalogSourceState>;
    /** The running refresh of a source, if any; never rejects. */
    settled(key: string): Promise<void> | undefined;
    /** Drop what is kept in memory for a source that is not registered. */
    forget(key: string): void;
}

/** The repositories of every catalog kind: the registered list and the lifecycle of one source, which lives in `phases`. */
export class CatalogSourceService {
    private readonly removalQueue = new SerialQueue();
    private readonly lifecycleQueue = new SerialQueue();
    private readonly phases = new Map<string, SourcePhase>();
    private initialization?: Promise<void>;
    private connectedContent?: CatalogSourceContent;

    constructor(private readonly registry: CatalogSourceRegistry) {}

    connectContent(content: CatalogSourceContent): void {
        this.connectedContent = content;
    }

    listSources(): Promise<RegisteredCatalogSource[]> {
        return this.registry.listSources();
    }

    async initialize(): Promise<void> {
        this.initialization ??= this.initializeOnce().catch((error: unknown) => {
            this.initialization = undefined; // a failed initialization is not cached
            throw error;
        });
        return this.initialization;
    }

    async listSourceEntries(): Promise<CatalogSourceEntry[]> {
        const sources = await this.registry.listSources();
        return Promise.all(sources.map(async (source) => this.toSourceEntry(source, await this.content.getState(source.key))));
    }

    /**
     * Disabled-source policy (one place):
     *  - A source being removed is never usable. A source being added is usable by operations that run after its add released
     *    the source lock (it may still be marked "adding" for an instant after it is registered), and unusable by lifecycle
     *    operations (`rejectAdding`: refresh, enable, move).
     *  - Disabling a source stops refreshing it (`BoardCatalogResults.refresh`) and adopting a release into an existing install (`adopt`).
     *    Boards already installed from it keep working, including operations that contact the remote (install, switch,
     *    listBranches, listCommits, status, discard, dropIndex, Publish, Push, Release and their file reviews).
     *    Relinking after a push refreshes the repository also when it is disabled (`relink` of
     *    `BoardCatalogResults.refreshWhileSourceLocked`); it stays disabled.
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
                let made = false;
                try {
                    made = await claimSourceFolderForAdd(staged.key, (await this.registry.listedKeys()).has(staged.key));
                    const state = await this.refreshStagedSourceWhileLocked(staged);
                    if (state.lastError) throw Object.assign(new Error(state.lastError.message), { catalogErrorCode: state.lastError.code });
                    if (!state.lastRefreshedAt) throw new Error("The initial catalog refresh returned no result.");
                    const entry = this.toSourceEntry(staged, state);
                    const registered = await this.registry.commitStagedSource(staged);
                    await keepSourceFolder(staged.key).catch(warnFolder(staged.key)); // the add is stored; it stays a success
                    this.broadcastSourcesChanged();
                    return { ok: true, source: { ...entry, isDefault: false, key: registered.key } };
                } catch (error) {
                    return this.rollbackStagedAdd(staged, made, error);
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
                await this.content.settled(key);
                await catalogOperationQueue.runSource(key, async () => {
                    await catalogInstallStore.removeSource(key);
                    await markSourceFolderForRemoval(key);
                    try { await this.registry.removeSource(key); }
                    catch (error) {
                        await keepSourceFolder(key).catch(warnFolder(key));
                        throw error;
                    }
                    this.content.forget(key);
                    // Unlisted and marked: what cannot be deleted now is deleted at the next start.
                    await deleteSourceFolder(key).catch(warnFolder(key));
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

    private get content(): CatalogSourceContent {
        if (!this.connectedContent) throw new Error("No catalog content is connected to the catalog sources.");
        return this.connectedContent;
    }

    private async initializeOnce(): Promise<void> {
        await this.registry.listSources(); // a list that cannot be read stops the cleanup
        await this.cleanupOrphanSourceDirectories();
    }

    private async cleanupOrphanSourceDirectories(): Promise<void> {
        let entries;
        try { entries = await fs.readdir(sourceFoldersRoot(), { withFileTypes: true }); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            const detail = redactCatalogErrorDetail(errMessage(error));
            throw new Error(`Could not enumerate catalog source folders: ${detail}`, { cause: error });
        }
        for (const entry of entries) {
            const key = entry.name;
            if (!entry.isDirectory() || !isCatalogSourceKey(key)) continue;
            await catalogOperationQueue.runSource(key, async () => {
                if (this.phases.has(key)) return;
                if ((await this.registry.listedKeys()).has(key)) return keepSourceFolder(key);
                if (!await isSourceFolderDisposable(key)) return;
                await deleteSourceFolder(key);
                console.info(`Removed orphan board catalog source folder ${key}.`);
                this.content.forget(key);
            }).catch(warnFolder(key)); // one folder that cannot be deleted does not fail adding a repository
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

    private async refreshStagedSourceWhileLocked(staged: RegisteredCatalogSource): Promise<CatalogSourceState> {
        const entry = this.phases.get(staged.key);
        if (entry?.phase !== "adding" || entry.staged !== staged) {
            throw new Error("The staged catalog source is not owned by this add operation.");
        }
        return this.content.refreshStaged(staged);
    }

    private async rollbackStagedAdd(staged: RegisteredCatalogSource, made: boolean, originalError: unknown): Promise<AddCatalogSourceResult> {
        const message = redactCatalogErrorDetail(errMessage(originalError));
        const code = catalogErrorCodeOf(originalError, message);
        let cleanupError: string | undefined;
        try {
            const existing = await this.registry.getSource(staged.key);
            if (existing) throw new Error("The staged key is registered; its data was preserved to protect that source.");
            this.content.forget(staged.key);
            if (made) await deleteSourceFolder(staged.key); // a folder that was there holds installed indexes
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

    private toSourceEntry(source: RegisteredCatalogSource, state: CatalogSourceState): CatalogSourceEntry {
        return {
            key: source.key, url: source.url, branch: source.branch,
            isDefault: catalogSourceIdentity(source) === DEFAULT_IDENTITY,
            ...(source.name ? { name: source.name } : {}), enabled: source.enabled,
            displayName: catalogSourceDisplayName(source, source.name),
            ...(state.lastRefreshedAt ? { lastRefreshedAt: state.lastRefreshedAt } : {}),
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

    private broadcastSourcesChanged(): void {
        try { openWindows.send("eCatalogSourcesChanged", {}); }
        catch (error) { console.warn(`Could not broadcast board catalog source changes: ${redactCatalogErrorDetail(errMessage(error))}`); }
    }
}

const warnFolder = (key: string) => (error: unknown): void => {
    console.warn(`Could not update catalog source folder ${key}: ${redactCatalogErrorDetail(errMessage(error))}`);
};

const LIFECYCLE_PRE_LOCK = (key: string) => ({
    enabled: false, rejectAdding: true,
    messages: { busy: "Catalog source is being added or removed.", missing: `Catalog source ${key} is not registered.` },
});
const LIFECYCLE_IN_LOCK = (key: string) => ({
    enabled: false,
    messages: { busy: "Catalog source is being removed.", missing: `Catalog source ${key} is not registered.` },
});

export const catalogSourceService = new CatalogSourceService(catalogSourceRegistry);
