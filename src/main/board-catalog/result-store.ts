import { JsonFileStore } from "../json-file-store";
import type { CatalogBoardResult, CatalogRefreshResult, CatalogRefreshState } from "../../shared/board/catalog-result";
import { parseCatalogSource } from "../../shared/board/catalog-source";
import { classifyCatalogError, redactCatalogErrorDetail, type CatalogErrorCode } from "../../shared/board/catalog-error";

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

function validateState(raw: unknown, expectedKey: string, ctx: { markDirty(): void }): CatalogRefreshState | null {
    if (!isRecord(raw)) return null;
    if (raw.result !== undefined && !validResult(raw.result, expectedKey)) return null;
    if (raw.lastError !== undefined && (!isRecord(raw.lastError) || !isIsoTimestamp(raw.lastError.at)
        || typeof raw.lastError.message !== "string"
        || (raw.lastError.code !== undefined && !isCatalogErrorCode(raw.lastError.code)))) return null;
    let lastError: CatalogRefreshState["lastError"];
    if (isRecord(raw.lastError)) {
        const message = redactCatalogErrorDetail(raw.lastError.message as string);
        const code = raw.lastError.code as CatalogErrorCode | undefined ?? classifyCatalogError(message);
        lastError = { at: raw.lastError.at as string, message, code };
        if (raw.lastError.code === undefined || message !== raw.lastError.message) ctx.markDirty();
    }
    return {
        ...(raw.result ? { result: raw.result as CatalogRefreshResult } : {}),
        ...(lastError ? { lastError } : {}),
    };
}

function isCatalogErrorCode(value: unknown): value is CatalogErrorCode {
    return value === "sign-in-failed" || value === "repository-not-found" || value === "branch-not-found"
        || value === "invalid-catalog" || value === "network" || value === "other";
}

function storeFor(key: string): JsonFileStore<CatalogRefreshState> {
    if (!KEY_PATTERN.test(key)) throw new TypeError("Invalid catalog source key.");
    let store = stores.get(key);
    if (!store) {
        store = new JsonFileStore<CatalogRefreshState>(`board-sources/${key}/refresh.json`, {
            validate: (raw, ctx) => validateState(raw, key, ctx),
            defaultValue: () => ({}),
        });
        stores.set(key, store);
    }
    return store;
}

export class CatalogResultStore {
    load(key: string): Promise<CatalogRefreshState> {
        return storeFor(key).load().then(async (loaded) => {
            if (loaded.status === "invalid") throw new Error(`Catalog refresh state for ${key} is invalid.`);
            if (loaded.dirty) await storeFor(key).save(loaded.value);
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
