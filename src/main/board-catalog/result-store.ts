import { JsonFileStore } from "../json-file-store";
import type { CatalogBoardResult, CatalogRefreshResult, CatalogRefreshState } from "../../shared/board/catalog-result";
import { parseCatalogSource } from "../../shared/board/catalog-source";

const KEY_PATTERN = /^[a-f0-9]{16}$/;
const stores = new Map<string, JsonFileStore<CatalogRefreshState>>();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoTimestamp(value: unknown): value is string {
    if (typeof value !== "string") return false;
    try { return new Date(value).toISOString() === value; } catch { return false; }
}

function validRelease(value: unknown): boolean {
    return isRecord(value) && typeof value.id === "string" && typeof value.version === "string"
        && typeof value.tag === "string" && typeof value.commit === "string"
        && (value.treeHash === undefined || typeof value.treeHash === "string")
        && (value.manifestBlobId === undefined || typeof value.manifestBlobId === "string")
        && (value.date === undefined || typeof value.date === "string")
        && (value.subject === undefined || typeof value.subject === "string")
        && (value.body === undefined || typeof value.body === "string")
        && (value.error === undefined || typeof value.error === "string")
        && (value.manifest === undefined || isRecord(value.manifest));
}

function validBoard(value: unknown): value is CatalogBoardResult {
    return isRecord(value) && typeof value.id === "string" && typeof value.path === "string"
        && Array.isArray(value.releases) && value.releases.every(validRelease)
        && (value.newestStable === undefined || typeof value.newestStable === "string")
        && (value.newestPrerelease === undefined || typeof value.newestPrerelease === "string");
}

function validResult(value: unknown, expectedKey: string): value is CatalogRefreshResult {
    return isRecord(value) && value.sourceKey === expectedKey
        && parseCatalogSource(value.source) !== undefined && isIsoTimestamp(value.refreshedAt)
        && typeof value.branchCommit === "string"
        && Array.isArray(value.boards) && value.boards.every(validBoard)
        && isRecord(value.tagCommits) && Object.entries(value.tagCommits).every(([tag, commit]) => tag.length > 0 && typeof commit === "string")
        && Array.isArray(value.movedTags) && value.movedTags.every((entry) => isRecord(entry)
            && typeof entry.tag === "string" && typeof entry.previousCommit === "string" && typeof entry.commit === "string")
        && Array.isArray(value.deletedTags) && value.deletedTags.every((entry) => isRecord(entry)
            && typeof entry.tag === "string" && typeof entry.previousCommit === "string");
}

function validateState(raw: unknown, expectedKey: string): CatalogRefreshState | null {
    if (!isRecord(raw)) return null;
    if (raw.result !== undefined && !validResult(raw.result, expectedKey)) return null;
    if (raw.lastError !== undefined && (!isRecord(raw.lastError) || !isIsoTimestamp(raw.lastError.at)
        || typeof raw.lastError.message !== "string")) return null;
    return {
        ...(raw.result ? { result: raw.result as CatalogRefreshResult } : {}),
        ...(raw.lastError ? { lastError: raw.lastError as CatalogRefreshState["lastError"] } : {}),
    };
}

function storeFor(key: string): JsonFileStore<CatalogRefreshState> {
    if (!KEY_PATTERN.test(key)) throw new TypeError("Invalid catalog source key.");
    let store = stores.get(key);
    if (!store) {
        store = new JsonFileStore<CatalogRefreshState>(`board-sources/${key}/refresh.json`, {
            validate: (raw) => validateState(raw, key),
            defaultValue: () => ({}),
        });
        stores.set(key, store);
    }
    return store;
}

export class CatalogResultStore {
    load(key: string): Promise<CatalogRefreshState> {
        return storeFor(key).load().then((loaded) => {
            if (loaded.status === "invalid") throw new Error(`Catalog refresh state for ${key} is invalid.`);
            return loaded.value;
        });
    }

    save(key: string, value: CatalogRefreshState): Promise<void> {
        return storeFor(key).save(value);
    }

    clear(key: string): void {
        stores.delete(key);
    }
}

export const catalogResultStore = new CatalogResultStore();
