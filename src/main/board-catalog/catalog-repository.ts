import type { Catalog } from "../../shared/board/catalog-format";
import { parseCatalog } from "../../shared/board/catalog-format";
import { boardCatalogKind } from "../../shared/board/catalog-kind";
import { siteExtensionCatalogKind, toolsetCatalogKind } from "../../shared/catalog/catalog-kinds";
import { assertCatalogSourceKey, isValidCatalogBranch, type CatalogSource } from "../../shared/board/catalog-source";
import type { CatalogRepositorySnapshot, CatalogTag, CatalogManifestLocation } from "../catalog/catalog-repository";
import {
    CatalogRepository as CatalogRepositoryEngine,
} from "../catalog/catalog-repository";
import { boardBranchRef } from "./board-branch-ref";

export type { CatalogTag, CatalogManifestLocation };

export interface CatalogRepositoryData extends Omit<CatalogRepositorySnapshot, "catalog"> {
    catalog: Catalog;
}

const engine = new CatalogRepositoryEngine({
    assertSourceKey: assertCatalogSourceKey,
    isValidBranch: isValidCatalogBranch,
    branchRef: boardBranchRef,
    catalogKind: boardCatalogKind,
    catalogKinds: [boardCatalogKind, toolsetCatalogKind, siteExtensionCatalogKind],
    catalogEntryLabel: "board",
    maxManifestBytes: 4 * 1024 * 1024,
    parseCatalog: (text) => {
        const catalog = parseCatalog(text);
        return { schemaVersion: catalog.schemaVersion, entries: catalog.boards };
    },
});

/** Board policy composition over the shared git snapshot and manifest engine. */
export class CatalogRepository {
    preparePublishTip(key: string, source: CatalogSource): Promise<string> {
        return engine.preparePublishTip(key, source);
    }

    prepareBoardBranch(key: string, source: CatalogSource, branch: string): Promise<string> {
        return engine.prepareBranchTip(key, source, branch);
    }

    fetchObjectBlobs(key: string, objectIds: string[], worktreePath?: string): Promise<void> {
        return engine.fetchObjectBlobs(key, objectIds, worktreePath);
    }

    async refresh(key: string, source: CatalogSource, options: { deadlineMs?: number } = {}): Promise<CatalogRepositoryData> {
        const snapshot = await engine.refresh(key, source, options);
        return { ...snapshot, catalog: { schemaVersion: 1, boards: snapshot.catalog.entries } };
    }

    removeRepository(key: string): Promise<void> {
        return engine.removeRepository(key);
    }
}

export const catalogRepository = new CatalogRepository();
