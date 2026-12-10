import { isSafeBoardId } from "./board-data-id";

export interface CatalogBoard {
    readonly id: string;
    readonly path: string;
}

export interface Catalog {
    readonly schemaVersion: 1;
    readonly boards: readonly CatalogBoard[];
}

export const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_CATALOG_BOARDS = 10_000;

/** Validate a catalog-relative board path with the same rules used by the catalog reader. */
export function validateCatalogBoardPath(id: string, value: unknown): string {
    if (typeof value !== "string" || value.length === 0 || value.length > 1024) {
        throw new TypeError(`Catalog board "${id}" has an invalid path length or type.`);
    }
    if (value.startsWith("/") || value.includes("\\") || value.includes(":") || hasControlCharacter(value)) {
        throw new TypeError(`Catalog board "${id}" path contains a forbidden character or is absolute.`);
    }
    const segments = value.split("/");
    if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
        throw new TypeError(`Catalog board "${id}" path contains an empty or relative segment.`);
    }
    if (segments[segments.length - 1] !== id) {
        throw new TypeError(`Catalog board "${id}" path must end with its exact id.`);
    }
    return value;
}

/** Parse and validate the complete catalog document, throwing on the first invalid value. */
export function parseCatalog(text: string): Catalog {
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
    if (!Array.isArray(value.boards)) throw new TypeError("Catalog boards must be an array.");
    if (value.boards.length > MAX_CATALOG_BOARDS) {
        throw new TypeError(`Catalog has more than ${MAX_CATALOG_BOARDS} boards.`);
    }

    const ids = new Set<string>();
    const paths = new Set<string>();
    const boards: CatalogBoard[] = value.boards.map((entry: unknown, index: number) => {
        if (!isRecord(entry)) throw new TypeError(`Catalog board at index ${index} must be an object.`);
        const { id, path } = entry;
        if (typeof id !== "string" || !isSafeBoardId(id) || id.length > 255) {
            throw new TypeError(`Catalog board at index ${index} has an invalid id.`);
        }
        const validatedPath = validateCatalogBoardPath(id, path);
        if (ids.has(id)) throw new TypeError(`Catalog contains duplicate board id "${id}".`);
        if (paths.has(validatedPath)) throw new TypeError(`Catalog contains duplicate board path "${validatedPath}".`);
        ids.add(id);
        paths.add(validatedPath);
        return { id, path: validatedPath };
    });

    return { schemaVersion: 1, boards };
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
