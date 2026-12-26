import { createHash } from "node:crypto";
import {
    catalogSourceDisplayName,
    catalogSourceIdentity,
    DEFAULT_CATALOG_SOURCE,
    isCatalogSourceKey,
    normalizeCatalogSource,
    parseCatalogSource,
    type CatalogSource,
    type CatalogSourceRecord,
} from "../../shared/catalog/catalog-source";

/** The list file as it is stored: entries that cannot be read and unknown fields are written back. */
export interface SourceListDocument {
    version: number;
    sources: unknown[];
    [field: string]: unknown;
}

export interface SourceEntries {
    good: { index: number; record: CatalogSourceRecord }[];
    /** `shadowed`: a good entry names the same repository, so nothing is missing for the user. */
    skipped: { name?: string; shadowed: boolean }[];
}

const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function catalogSourceKey(source: CatalogSource): string {
    return createHash("sha256").update(catalogSourceIdentity(source), "utf8").digest("hex").slice(0, 16);
}

export function defaultSourceEntry(enabled = true): CatalogSourceRecord {
    const source = normalizeCatalogSource(DEFAULT_CATALOG_SOURCE);
    return { ...source, key: catalogSourceKey(source), enabled };
}

function identityOf(entry: unknown): string | undefined {
    const source = parseCatalogSource(entry);
    return source && catalogSourceIdentity(source);
}

/** The key and repository of an entry; version 1 has no other fields that count. */
function readSource(entry: unknown): (CatalogSource & { key: string }) | undefined {
    if (!isRecord(entry) || typeof entry.key !== "string" || !isCatalogSourceKey(entry.key)) return undefined;
    const source = parseCatalogSource(entry);
    return source && entry.key === catalogSourceKey(source) ? { ...source, key: entry.key } : undefined;
}

function readRecord(entry: unknown): CatalogSourceRecord | undefined {
    const source = readSource(entry);
    if (!source || !isRecord(entry)) return undefined;
    const { enabled, name } = entry;
    if (typeof enabled !== "boolean") return undefined;
    if (name !== undefined && (typeof name !== "string" || !name || name !== name.trim())) return undefined;
    return { ...source, enabled, ...(typeof name === "string" ? { name } : {}) };
}

/** `null` when the file as a whole is not a source list. */
export function parseSourceList(raw: unknown, ctx: { markDirty(): void }): SourceListDocument | null {
    if (!isRecord(raw)) return null;
    const { version, sources } = raw;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || !Array.isArray(sources)) return null;
    let document: SourceListDocument = { ...raw, version, sources };
    if (version === 1) {
        document = { ...document, version: 2, sources: sources.map(upgradeEntry) };
        ctx.markDirty();
    }
    if (!readSourceEntries(document).good.some(({ record }) => catalogSourceIdentity(record) === DEFAULT_IDENTITY)) {
        document = withDefaultEntry(document);
        ctx.markDirty();
    }
    return document;
}

function upgradeEntry(entry: unknown): unknown {
    if (!isRecord(entry) || !readSource(entry)) return entry;
    const upgraded: Record<string, unknown> = { ...entry, enabled: true };
    delete upgraded.name;
    return upgraded;
}

/** The default takes the place of its first unreadable entry, and keeps that entry's "disabled". */
function withDefaultEntry(document: SourceListDocument): SourceListDocument {
    const found = document.sources.findIndex((entry) => identityOf(entry) === DEFAULT_IDENTITY);
    const at = found < 0 ? document.sources.length : found;
    const old = document.sources[found];
    const sources = [...document.sources];
    sources.splice(at, 0, defaultSourceEntry(!(isRecord(old) && old.enabled === false)));
    return { ...document, sources };
}

export function readSourceEntries(document: SourceListDocument): SourceEntries {
    const good: SourceEntries["good"] = [];
    const identities = new Set<string>();
    const rest: unknown[] = [];
    document.sources.forEach((entry, index) => {
        const record = readRecord(entry);
        const identity = record && catalogSourceIdentity(record);
        if (!record || identities.has(identity as string)) {
            rest.push(entry);
            return;
        }
        identities.add(identity as string);
        good.push({ index, record });
    });
    const skipped = rest.map((entry) => {
        const source = parseCatalogSource(entry);
        // The stored name is not used: the parsed URL holds no user name or password.
        return source
            ? { name: catalogSourceDisplayName(source), shadowed: identities.has(catalogSourceIdentity(source)) }
            : { shadowed: false };
    });
    return { good, skipped };
}

/** The keys of every entry, readable or not: the folder of a listed key is never cleaned up. */
export function listedSourceKeys(document: SourceListDocument): Set<string> {
    const keys = new Set<string>();
    for (const entry of document.sources) {
        if (isRecord(entry) && typeof entry.key === "string" && isCatalogSourceKey(entry.key)) keys.add(entry.key);
        const source = parseCatalogSource(entry);
        if (source) keys.add(catalogSourceKey(source));
    }
    return keys;
}

export function appendSource(document: SourceListDocument, record: CatalogSourceRecord): SourceListDocument {
    return { ...document, sources: [...document.sources, record] };
}

/** Every entry of that repository goes, also an unreadable one: the user named it. */
export function removeRepositoryEntries(document: SourceListDocument, identity: string): SourceListDocument {
    return { ...document, sources: document.sources.filter((entry) => identityOf(entry) !== identity) };
}

export function patchSourceEntry(document: SourceListDocument, index: number, patch: Partial<CatalogSourceRecord>): SourceListDocument {
    const sources = document.sources.map((entry, at) => at === index && isRecord(entry) ? { ...entry, ...patch } : entry);
    return { ...document, sources };
}

export function swapSourceEntries(document: SourceListDocument, first: number, second: number): SourceListDocument {
    const sources = [...document.sources];
    [sources[first], sources[second]] = [sources[second], sources[first]];
    return { ...document, sources };
}
