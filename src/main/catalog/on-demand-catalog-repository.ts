import { onDemandCatalogNamespace, parseSiteExtensionCatalog, parseToolsetCatalog, siteExtensionCatalogKind, toolsetCatalogKind } from "../../shared/catalog/catalog-kinds";
import { assertCatalogSourceKey, isValidCatalogBranch, type CatalogSource } from "../../shared/board/catalog-source";
import { CatalogRepository } from "./catalog-repository";
import type { CatalogRepositorySnapshot } from "./catalog-repository";
import { boardBranchRef, onDemandCatalogRef } from "../board-catalog/board-branch-ref";

const toolsetRepository = new CatalogRepository({
    assertSourceKey: assertCatalogSourceKey,
    isValidBranch: isValidCatalogBranch,
    branchRef: boardBranchRef,
    privateCatalogRef: onDemandCatalogRef,
    catalogKind: toolsetCatalogKind,
    catalogKinds: [toolsetCatalogKind],
    catalogEntryLabel: "toolset",
    maxManifestBytes: 4 * 1024 * 1024,
    parseCatalog: (text) => {
        const catalog = parseToolsetCatalog(text);
        return { schemaVersion: catalog.schemaVersion, entries: catalog.toolsets };
    },
});

const siteExtensionRepository = new CatalogRepository({
    assertSourceKey: assertCatalogSourceKey,
    isValidBranch: isValidCatalogBranch,
    branchRef: boardBranchRef,
    privateCatalogRef: onDemandCatalogRef,
    catalogKind: siteExtensionCatalogKind,
    catalogKinds: [siteExtensionCatalogKind],
    catalogEntryLabel: "site extension",
    maxManifestBytes: 4 * 1024 * 1024,
    parseCatalog: (text) => {
        const catalog = parseSiteExtensionCatalog(text);
        return { schemaVersion: catalog.schemaVersion, entries: catalog.siteExtensions };
    },
});

/** Composes the selected kind policy over the shared repository engine. */
export class OnDemandCatalogRepository {
    refresh(kind: "toolset" | "siteExtension", key: string, source: CatalogSource): Promise<CatalogRepositorySnapshot> {
        const namespace = onDemandCatalogNamespace[kind];
        const repository = kind === "toolset" ? toolsetRepository : siteExtensionRepository;
        return repository.refreshKind(key, source, namespace);
    }
}

export const onDemandCatalogRepository = new OnDemandCatalogRepository();
