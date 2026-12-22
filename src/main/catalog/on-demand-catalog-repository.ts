import { onDemandCatalogKinds, onDemandCatalogNamespace } from "../../shared/catalog/catalog-kinds";
import { parseCatalogDocument } from "../../shared/catalog/catalog-format";
import type { OnDemandCatalogKindDescription } from "../../shared/catalog/catalog-kind";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { assertCatalogSourceKey, isValidCatalogBranch, type CatalogSource } from "../../shared/board/catalog-source";
import { CatalogRepository } from "./catalog-repository";
import type { CatalogRepositorySnapshot } from "./catalog-repository";
import { boardBranchRef, onDemandCatalogRef } from "../board-catalog/board-branch-ref";

function repositoryFor(kind: OnDemandCatalogKindDescription): CatalogRepository {
    return new CatalogRepository({
        assertSourceKey: assertCatalogSourceKey,
        isValidBranch: isValidCatalogBranch,
        branchRef: boardBranchRef,
        privateCatalogRef: onDemandCatalogRef,
        catalogKind: kind,
        catalogEntryLabel: kind.label,
        maxManifestBytes: 4 * 1024 * 1024,
        parseCatalog: (text) => parseCatalogDocument(text, { entriesKey: kind.entriesKey, entryLabel: kind.label, isValidId: kind.isValidId }),
    });
}

const repositories: Record<OnDemandCatalogKind, CatalogRepository> = {
    toolset: repositoryFor(onDemandCatalogKinds.toolset),
    siteExtension: repositoryFor(onDemandCatalogKinds.siteExtension),
};

/** Composes the selected kind policy over the shared repository engine. */
export class OnDemandCatalogRepository {
    refresh(kind: OnDemandCatalogKind, key: string, source: CatalogSource): Promise<CatalogRepositorySnapshot> {
        return repositories[kind].refreshKind(key, source, onDemandCatalogNamespace[kind]);
    }
}

export const onDemandCatalogRepository = new OnDemandCatalogRepository();
