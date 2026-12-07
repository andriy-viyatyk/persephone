import { createHash } from "node:crypto";
import { SerialQueue } from "../../shared/serial-queue";
import {
    catalogSourceIdentity,
    DEFAULT_CATALOG_SOURCE,
    normalizeCatalogSource,
    normalizeCatalogSourceInput,
    type CatalogSource,
    type CatalogSourceRecord,
} from "../../shared/board/catalog-source";
import { JsonFileStore } from "../json-file-store";

export type RegisteredCatalogSource = CatalogSourceRecord;

interface RegistryData {
    version: 2;
    sources: RegisteredCatalogSource[];
}

const KEY_PATTERN = /^[a-f0-9]{16}$/;
const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function catalogSourceKey(source: CatalogSource): string {
    return createHash("sha256").update(catalogSourceIdentity(source), "utf8").digest("hex").slice(0, 16);
}

function validateRegistry(raw: unknown, ctx: { markDirty(): void }): RegistryData | null {
    if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2) || !Array.isArray(raw.sources)) return null;
    const wasV1 = raw.version === 1;
    const sources: RegisteredCatalogSource[] = [];
    const identities = new Set<string>();
    const keys = new Set<string>();
    for (const entry of raw.sources) {
        if (!isRecord(entry) || typeof entry.key !== "string" || !KEY_PATTERN.test(entry.key)) return null;
        let source: CatalogSource;
        try { source = normalizeCatalogSource(entry); } catch { return null; }
        const identity = catalogSourceIdentity(source);
        const expectedKey = catalogSourceKey(source);
        if (entry.key !== expectedKey || identities.has(identity) || keys.has(entry.key)) return null;
        if (!wasV1 && (typeof entry.enabled !== "boolean"
            || (entry.name !== undefined && (typeof entry.name !== "string" || !entry.name || entry.name !== entry.name.trim())))) return null;
        identities.add(identity);
        keys.add(entry.key);
        sources.push({ ...source, key: entry.key, enabled: wasV1 ? true : entry.enabled as boolean,
            ...(!wasV1 && typeof entry.name === "string" ? { name: entry.name } : {}) });
    }
    if (!identities.has(DEFAULT_IDENTITY)) return null;
    if (wasV1) ctx.markDirty();
    return { version: 2, sources };
}

const store = new JsonFileStore<RegistryData>("board-catalog-sources.json", {
    validate: (raw, ctx) => validateRegistry(raw, ctx),
    defaultValue: () => ({ version: 2, sources: [] }),
});

/** Validated persistent catalog source registry. */
export class CatalogSourceRegistry {
    private readonly mutations = new SerialQueue();
    private loaded?: Promise<RegistryData>;

    async listSources(): Promise<RegisteredCatalogSource[]> {
        const data = await this.load();
        return data.sources.map((source) => ({ ...source }));
    }

    async registerSource(input: unknown): Promise<string> {
        const source = normalizeCatalogSourceInput(input);
        const key = catalogSourceKey(source);
        return this.mutations.run(async () => {
            const data = await this.load();
            this.assertUnique(data, source);
            const updated = { version: 2 as const, sources: [...data.sources, { ...source, key, enabled: true }] };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
            return key;
        });
    }

    /** Persist a source staged by CatalogService after its first refresh succeeds. */
    async commitStagedSource(input: RegisteredCatalogSource): Promise<RegisteredCatalogSource> {
        return this.mutations.run(async () => {
            const data = await this.load();
            const source = normalizeCatalogSourceInput(input);
            this.assertUnique(data, source);
            const key = catalogSourceKey(source);
            if (input.key !== key) throw new Error("Staged catalog source key is invalid.");
            const registered: RegisteredCatalogSource = { ...source, key, enabled: true };
            const updated = { version: 2 as const, sources: [...data.sources, registered] };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
            return { ...registered };
        });
    }

    async getSource(key: string): Promise<RegisteredCatalogSource | undefined> {
        if (!KEY_PATTERN.test(key)) return undefined;
        const source = (await this.load()).sources.find((entry) => entry.key === key);
        return source ? { ...source } : undefined;
    }

    async removeSource(key: string): Promise<void> {
        await this.mutations.run(async () => {
            const data = await this.load();
            const source = data.sources.find((entry) => entry.key === key);
            if (!source) throw new Error(`Catalog source ${key} is not registered.`);
            if (catalogSourceIdentity(source) === DEFAULT_IDENTITY) throw new Error("The default catalog source cannot be removed.");
            const updated = { version: 2 as const, sources: data.sources.filter((entry) => entry.key !== key) };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
        });
    }

    async setSourceEnabled(key: string, enabled: boolean): Promise<RegisteredCatalogSource> {
        if (typeof enabled !== "boolean") throw new TypeError("Enabled state must be a boolean.");
        return this.mutations.run(async () => {
            const data = await this.load();
            const index = data.sources.findIndex((entry) => entry.key === key);
            if (index < 0) throw new Error(`Catalog source ${key} is not registered.`);
            const sources = data.sources.map((entry, entryIndex) => entryIndex === index ? { ...entry, enabled } : entry);
            const updated = { version: 2 as const, sources };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
            return { ...sources[index] };
        });
    }

    async moveSource(key: string, direction: "up" | "down"): Promise<void> {
        if (direction !== "up" && direction !== "down") throw new TypeError("Move direction must be up or down.");
        await this.mutations.run(async () => {
            const data = await this.load();
            const index = data.sources.findIndex((entry) => entry.key === key);
            if (index < 0) throw new Error(`Catalog source ${key} is not registered.`);
            const target = index + (direction === "up" ? -1 : 1);
            if (target < 0 || target >= data.sources.length) throw new RangeError("Catalog source is already at that priority boundary.");
            const sources = [...data.sources];
            [sources[index], sources[target]] = [sources[target], sources[index]];
            const updated = { version: 2 as const, sources };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
        });
    }

    private assertUnique(data: RegistryData, source: CatalogSource): void {
        const identity = catalogSourceIdentity(source);
        if (identity === DEFAULT_IDENTITY) throw new Error("The default catalog source is already registered.");
        if (data.sources.some((entry) => catalogSourceIdentity(entry) === identity)) {
            throw new Error("This catalog source is already registered.");
        }
        const key = catalogSourceKey(source);
        if (data.sources.some((entry) => entry.key === key)) throw new Error(`Catalog source key collision for ${key}.`);
    }

    private load(): Promise<RegistryData> {
        this.loaded ??= this.loadStore();
        return this.loaded;
    }

    private async loadStore(): Promise<RegistryData> {
        const loaded = await store.load();
        if (loaded.status === "invalid") throw new Error("Catalog source registry is invalid; it was not replaced.");
        if (loaded.status === "missing") {
            const source = normalizeCatalogSource(DEFAULT_CATALOG_SOURCE);
            const seeded = { version: 2 as const, sources: [{ ...source, key: catalogSourceKey(source), enabled: true }] };
            await store.save(seeded);
            return seeded;
        }
        if (loaded.dirty) await store.save(loaded.value);
        return loaded.value;
    }
}

export const catalogSourceRegistry = new CatalogSourceRegistry();
