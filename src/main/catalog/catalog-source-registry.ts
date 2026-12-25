import path from "node:path";
import { SerialQueue } from "../../shared/serial-queue";
import {
    catalogSourceIdentity,
    DEFAULT_CATALOG_SOURCE,
    isCatalogSourceKey,
    normalizeCatalogSourceInput,
    type CatalogSource,
    type CatalogSourceRecord,
} from "../../shared/catalog/catalog-source";
import { getDataFolder } from "../core/utils";
import { dataFileNotices } from "../storage/data-file-notices";
import { JsonFileStore } from "../storage/json-file-store";
import { keepAllSourceFolders } from "./catalog-source-folder";
import {
    appendSource,
    catalogSourceKey,
    defaultSourceEntry,
    listedSourceKeys,
    parseSourceList,
    patchSourceEntry,
    readSourceEntries,
    removeRepositoryEntries,
    swapSourceEntries,
    type SourceListDocument,
} from "./catalog-source-list";

export { catalogSourceKey };

export type RegisteredCatalogSource = CatalogSourceRecord;

const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
const LIST_FILE = "board-catalog-sources.json";

const store = new JsonFileStore<SourceListDocument>(LIST_FILE, {
    validate: parseSourceList,
    defaultValue: () => ({ version: 2, sources: [] }),
    notice: "main.dataResetCatalogSources",
});

/** Validated persistent catalog source registry. */
export class CatalogSourceRegistry {
    private readonly mutations = new SerialQueue();
    private loaded?: Promise<SourceListDocument>;

    async listSources(): Promise<RegisteredCatalogSource[]> {
        return readSourceEntries(await this.load()).good.map(({ record }) => record);
    }

    /** The keys of every entry in the file, also of those that are skipped. */
    async listedKeys(): Promise<Set<string>> {
        return listedSourceKeys(await this.load());
    }

    /** Persist a source staged by CatalogSourceService after its first refresh succeeds. */
    async commitStagedSource(input: RegisteredCatalogSource): Promise<RegisteredCatalogSource> {
        return this.mutations.run(async () => {
            const data = await this.load();
            const source = normalizeCatalogSourceInput(input);
            this.assertUnique(await this.listSources(), source);
            const key = catalogSourceKey(source);
            if (input.key !== key) throw new Error("Staged catalog source key is invalid.");
            const registered: RegisteredCatalogSource = { ...source, key, enabled: true };
            await this.save(appendSource(data, registered));
            return { ...registered };
        });
    }

    async getSource(key: string): Promise<RegisteredCatalogSource | undefined> {
        if (!isCatalogSourceKey(key)) return undefined;
        return (await this.listSources()).find((entry) => entry.key === key);
    }

    async removeSource(key: string): Promise<void> {
        await this.mutations.run(async () => {
            const data = await this.load();
            const source = (await this.listSources()).find((entry) => entry.key === key);
            if (!source) throw new Error(`Catalog source ${key} is not registered.`);
            const identity = catalogSourceIdentity(source);
            if (identity === DEFAULT_IDENTITY) throw new Error("The default catalog source cannot be removed.");
            await this.save(removeRepositoryEntries(data, identity));
        });
    }

    async setSourceEnabled(key: string, enabled: boolean): Promise<RegisteredCatalogSource> {
        if (typeof enabled !== "boolean") throw new TypeError("Enabled state must be a boolean.");
        return this.mutations.run(async () => {
            const data = await this.load();
            const entry = readSourceEntries(data).good.find(({ record }) => record.key === key);
            if (!entry) throw new Error(`Catalog source ${key} is not registered.`);
            await this.save(patchSourceEntry(data, entry.index, { enabled }));
            return { ...entry.record, enabled };
        });
    }

    async moveSource(key: string, direction: "up" | "down"): Promise<void> {
        if (direction !== "up" && direction !== "down") throw new TypeError("Move direction must be up or down.");
        await this.mutations.run(async () => {
            const data = await this.load();
            const { good } = readSourceEntries(data);
            const position = good.findIndex(({ record }) => record.key === key);
            if (position < 0) throw new Error(`Catalog source ${key} is not registered.`);
            const target = position + (direction === "up" ? -1 : 1);
            if (target < 0 || target >= good.length) throw new RangeError("Catalog source is already at that priority boundary.");
            await this.save(swapSourceEntries(data, good[position].index, good[target].index));
        });
    }

    private assertUnique(sources: RegisteredCatalogSource[], source: CatalogSource): void {
        const identity = catalogSourceIdentity(source);
        if (identity === DEFAULT_IDENTITY) throw new Error("The default catalog source is already registered.");
        if (sources.some((entry) => catalogSourceIdentity(entry) === identity)) {
            throw new Error("This catalog source is already registered.");
        }
        const key = catalogSourceKey(source);
        if (sources.some((entry) => entry.key === key)) throw new Error(`Catalog source key collision for ${key}.`);
    }

    private async save(data: SourceListDocument): Promise<void> {
        await store.save(data);
        this.loaded = Promise.resolve(data);
    }

    private load(): Promise<SourceListDocument> {
        this.loaded ??= this.loadStore().catch((error: unknown) => {
            this.loaded = undefined; // a failed load is not cached
            throw error;
        });
        return this.loaded;
    }

    private async loadStore(): Promise<SourceListDocument> {
        const loaded = await store.load();
        if (loaded.status === "locked") throw new Error("Catalog source registry could not be read.");
        if (loaded.status !== "ok") {
            const seeded: SourceListDocument = { version: 2, sources: [defaultSourceEntry()] };
            await keepAllSourceFolders(); // a reset list proves nothing about ownership
            await store.save(seeded);
            return seeded;
        }
        if (loaded.dirty) await store.save(loaded.value);
        this.reportSkipped(loaded.value);
        return loaded.value;
    }

    private reportSkipped(data: SourceListDocument): void {
        const { skipped } = readSourceEntries(data);
        const lost = skipped.filter((entry) => !entry.shadowed);
        if (skipped.length > lost.length) {
            console.warn(`Skipped ${skipped.length - lost.length} duplicate entries of the repository list.`);
        }
        if (!lost.length) return;
        const names = [...new Set(lost.flatMap((entry) => entry.name ? [entry.name] : []))];
        const params = { copy: path.join(getDataFolder(), LIST_FILE), count: lost.length };
        if (names.length) {
            dataFileNotices.report("main.dataCatalogRepositoriesUnreadable", { ...params, repositories: names.join(", ") });
        } else {
            dataFileNotices.report("main.dataCatalogEntriesUnreadable", params);
        }
    }
}

export const catalogSourceRegistry = new CatalogSourceRegistry();
