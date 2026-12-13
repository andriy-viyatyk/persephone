export interface CatalogEntry {
    readonly id: string;
    readonly path: string;
}

export interface ParsedCatalog {
    readonly schemaVersion: 1;
    readonly entries: readonly CatalogEntry[];
}

export type CatalogDocument = ParsedCatalog;

export interface CatalogFormatPolicy {
    readonly entriesKey: string;
    readonly entryLabel: string;
    readonly isValidId: (id: string) => boolean;
}

export const MAX_CATALOG_BYTES = 1024 * 1024;
export const MAX_CATALOG_ENTRIES = 10_000;

/** A safe catalog identity that can be used as one portable path segment. */
export function isSafeCatalogSegment(id: string): boolean {
    return /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/.test(id);
}

/** Validate a catalog-relative path and require its final segment to equal the entry id. */
export function validateCatalogEntryPath(id: string, value: unknown, entryLabel: string): string {
    if (typeof value !== "string" || value.length === 0 || value.length > 1024) {
        throw new TypeError(`Catalog ${entryLabel} "${id}" has an invalid path length or type.`);
    }
    if (value.startsWith("/") || value.includes("\\") || value.includes(":") || hasControlCharacter(value)) {
        throw new TypeError(`Catalog ${entryLabel} "${id}" path contains a forbidden character or is absolute.`);
    }
    const segments = value.split("/");
    if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
        throw new TypeError(`Catalog ${entryLabel} "${id}" path contains an empty or relative segment.`);
    }
    if (segments[segments.length - 1] !== id) {
        throw new TypeError(`Catalog ${entryLabel} "${id}" path must end with its exact id.`);
    }
    return value;
}

/** Parse a bounded catalog while keeping kind-specific labels and entry policy with its adapter. */
export function parseCatalogDocument(text: string, policy: CatalogFormatPolicy): ParsedCatalog {
    if (new TextEncoder().encode(text).byteLength > MAX_CATALOG_BYTES) {
        throw new TypeError("Catalog exceeds the 1 MiB size limit.");
    }

    let value: unknown;
    try {
        value = JSON.parse(text) as unknown;
    } catch {
        throw new TypeError("Catalog must contain valid JSON.");
    }

    if (!isRecord(value)) throw new TypeError("Catalog must be a JSON object.");
    if (value.schemaVersion !== 1) throw new TypeError("Catalog schemaVersion must be exactly 1.");
    const rawEntries = value[policy.entriesKey];
    if (!Array.isArray(rawEntries)) throw new TypeError(`Catalog ${policy.entriesKey} must be an array.`);
    if (rawEntries.length > MAX_CATALOG_ENTRIES) {
        throw new TypeError(`Catalog has more than ${MAX_CATALOG_ENTRIES} ${policy.entriesKey}.`);
    }

    const ids = new Set<string>();
    const paths = new Set<string>();
    const entries: CatalogEntry[] = rawEntries.map((entry: unknown, index: number) => {
        if (!isRecord(entry)) throw new TypeError(`Catalog ${policy.entryLabel} at index ${index} must be an object.`);
        const { id, path } = entry;
        if (typeof id !== "string" || !policy.isValidId(id) || id.length > 255) {
            throw new TypeError(`Catalog ${policy.entryLabel} at index ${index} has an invalid id.`);
        }
        const validatedPath = validateCatalogEntryPath(id, path, policy.entryLabel);
        if (ids.has(id)) throw new TypeError(`Catalog contains duplicate ${policy.entryLabel} id "${id}".`);
        if (paths.has(validatedPath)) throw new TypeError(`Catalog contains duplicate ${policy.entryLabel} path "${validatedPath}".`);
        ids.add(id);
        paths.add(validatedPath);
        return { id, path: validatedPath };
    });

    return { schemaVersion: 1, entries };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
    return Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    });
}
