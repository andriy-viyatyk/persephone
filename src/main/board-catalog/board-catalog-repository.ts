import type { Catalog } from "../../shared/board/catalog-format";
import { parseCatalog } from "../../shared/board/catalog-format";
import { boardCatalogKind } from "../../shared/board/catalog-kind";
import { assertCatalogSourceKey, isValidCatalogBranch, type CatalogSource } from "../../shared/catalog/catalog-source";
import { CatalogRepository } from "../catalog/catalog-repository";
import type { CatalogRepositorySnapshot, CatalogTag, CatalogManifestLocation } from "../catalog/catalog-repository";
import { catalogBranchRef } from "../catalog/catalog-branch-ref";

export type { CatalogTag, CatalogManifestLocation };

export interface BoardCatalogRepositoryData extends Omit<CatalogRepositorySnapshot, "catalog"> {
    catalog: Catalog;
}

const engine = new CatalogRepository({
    assertSourceKey: assertCatalogSourceKey,
    isValidBranch: isValidCatalogBranch,
    branchRef: catalogBranchRef,
    catalogKind: boardCatalogKind,
    catalogEntryLabel: "board",
    maxManifestBytes: 4 * 1024 * 1024,
    parseCatalog: (text) => {
        const catalog = parseCatalog(text);
        return { schemaVersion: catalog.schemaVersion, entries: catalog.boards };
    },
});

/** Board policy composition over the shared git snapshot and manifest engine. */
export class BoardCatalogRepository {
    preparePublishTip(key: string, source: CatalogSource): Promise<string> {
        return engine.preparePublishTip(key, source);
    }

    prepareBranchTip(key: string, source: CatalogSource, branch: string): Promise<string> {
        return engine.prepareBranchTip(key, source, branch);
    }

    fetchObjectBlobs(key: string, objectIds: string[], worktreePath?: string): Promise<void> {
        return engine.fetchObjectBlobs(key, objectIds, worktreePath);
    }

    async refresh(key: string, source: CatalogSource, options: { deadlineMs?: number } = {}): Promise<BoardCatalogRepositoryData> {
        const snapshot = await engine.refresh(key, source, options);
        return { ...snapshot, catalog: { schemaVersion: 1, boards: snapshot.catalog.entries } };
    }

    removeRepository(key: string): Promise<void> {
        return engine.removeRepository(key);
    }
}

export const boardCatalogRepository = new BoardCatalogRepository();
