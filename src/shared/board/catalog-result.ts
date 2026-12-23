import type { NormalizedBoardManifest } from "./board-manifest-schema";
import type { CatalogSource } from "../catalog/catalog-source";
import type { CatalogErrorCode } from "../catalog/catalog-error";

export interface CatalogRelease {
    id: string;
    version: string;
    tag: string;
    commit: string;
    treeHash?: string;
    manifestBlobId?: string;
    date?: string;
    subject?: string;
    body?: string;
    manifest?: NormalizedBoardManifest;
    error?: string;
}

export interface CatalogBoardResult {
    id: string;
    path: string;
    releases: CatalogRelease[];
    newestStable?: string;
    newestPrerelease?: string;
}

export interface CatalogRefreshResult {
    sourceKey: string;
    source: CatalogSource;
    refreshedAt: string;
    branchCommit: string;
    boards: CatalogBoardResult[];
    tagCommits: Record<string, string>;
    movedTags: { tag: string; previousCommit: string; commit: string }[];
    deletedTags: { tag: string; previousCommit: string }[];
}

export interface CatalogRefreshState {
    result?: CatalogRefreshResult;
    lastError?: { at: string; message: string; code: CatalogErrorCode };
}
