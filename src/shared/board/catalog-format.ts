import { parseCatalogDocument, validateCatalogEntryPath, MAX_CATALOG_BYTES } from "../catalog/catalog-format";
import type { CatalogEntry } from "../catalog/catalog-format";
import { isSafeBoardId } from "./board-data-id";

export interface CatalogBoard {
    readonly id: string;
    readonly path: string;
}

export interface Catalog {
    readonly schemaVersion: 1;
    readonly boards: readonly CatalogBoard[];
}

export { MAX_CATALOG_BYTES };

/** Validate a catalog-relative board path with the same rules used by the catalog reader. */
export function validateCatalogBoardPath(id: string, value: unknown): string {
    return validateCatalogEntryPath(id, value, "board");
}

/** Parse and validate the board catalog while preserving its public shape and error labels. */
export function parseCatalog(text: string): Catalog {
    const parsed = parseCatalogDocument(text, { entriesKey: "boards", entryLabel: "board", isValidId: isSafeBoardId });
    return { schemaVersion: parsed.schemaVersion, boards: parsed.entries.map(toCatalogBoard) };
}

function toCatalogBoard(entry: CatalogEntry): CatalogBoard {
    return { id: entry.id, path: entry.path };
}
