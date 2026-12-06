import { createHash } from "node:crypto";
import { SerialQueue } from "../../shared/serial-queue";
import {
    catalogSourceIdentity,
    DEFAULT_CATALOG_SOURCE,
    normalizeCatalogSource,
    type CatalogSource,
} from "../../shared/board/catalog-source";
import { JsonFileStore } from "../json-file-store";

export interface RegisteredCatalogSource extends CatalogSource {
    readonly key: string;
}

interface RegistryData {
    version: 1;
    sources: RegisteredCatalogSource[];
}

const KEY_PATTERN = /^[a-f0-9]{16}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sourceKey(source: CatalogSource): string {
    return createHash("sha256").update(catalogSourceIdentity(source), "utf8").digest("hex").slice(0, 16);
}

function validateRegistry(raw: unknown): RegistryData | null {
    if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.sources)) return null;
    const sources: RegisteredCatalogSource[] = [];
    const identities = new Set<string>();
    const keys = new Set<string>();
    for (const entry of raw.sources) {
        if (!isRecord(entry) || typeof entry.key !== "string" || !KEY_PATTERN.test(entry.key)) return null;
        let source: CatalogSource;
        try { source = normalizeCatalogSource(entry); } catch { return null; }
        const identity = catalogSourceIdentity(source);
        const expectedKey = sourceKey(source);
        if (entry.key !== expectedKey || identities.has(identity) || keys.has(entry.key)) return null;
        identities.add(identity);
        keys.add(entry.key);
        sources.push({ ...source, key: entry.key });
    }
    const defaultIdentity = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);
    if (!identities.has(defaultIdentity)) return null;
    return { version: 1, sources };
}

const store = new JsonFileStore<RegistryData>("board-catalog-sources.json", {
    validate: (raw) => validateRegistry(raw),
    defaultValue: () => ({ version: 1, sources: [] }),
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
        const source = normalizeCatalogSource(input);
        const identity = catalogSourceIdentity(source);
        if (identity === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)) {
            throw new Error("The default catalog source is already registered.");
        }
        return this.mutations.run(async () => {
            const data = await this.load();
            const key = sourceKey(source);
            const collision = data.sources.find((entry) => entry.key === key);
            if (collision && catalogSourceIdentity(collision) !== identity) {
                throw new Error(`Catalog source key collision for ${key}.`);
            }
            if (collision) return key;
            const updated = { version: 1 as const, sources: [...data.sources, { ...source, key }] };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
            return key;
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
            if (catalogSourceIdentity(source) === catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)) {
                throw new Error("The default catalog source cannot be removed.");
            }
            const updated = { version: 1 as const, sources: data.sources.filter((entry) => entry.key !== key) };
            await store.save(updated);
            this.loaded = Promise.resolve(updated);
        });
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
            const seeded = { version: 1 as const, sources: [{ ...source, key: sourceKey(source) }] };
            await store.save(seeded);
            return seeded;
        }
        return loaded.value;
    }
}

export const catalogSourceRegistry = new CatalogSourceRegistry();
