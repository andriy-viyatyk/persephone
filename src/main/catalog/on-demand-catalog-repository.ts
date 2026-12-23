import { onDemandCatalogKinds, onDemandCatalogNamespace } from "../../shared/catalog/catalog-kinds";
import { parseCatalogDocument } from "../../shared/catalog/catalog-format";
import type { OnDemandCatalogKindDescription } from "../../shared/catalog/catalog-kind";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { assertCatalogSourceKey, isValidCatalogBranch, type CatalogSource } from "../../shared/catalog/catalog-source";
import { CatalogRepository } from "./catalog-repository";
import type { CatalogRepositorySnapshot } from "./catalog-repository";
import { catalogBranchRef, onDemandCatalogRef } from "./catalog-branch-ref";

function repositoryFor(kind: OnDemandCatalogKindDescription): CatalogRepository {
    return new CatalogRepository({
        assertSourceKey: assertCatalogSourceKey,
        isValidBranch: isValidCatalogBranch,
        branchRef: catalogBranchRef,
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

    preparePublishTip(kind: OnDemandCatalogKind, key: string, source: CatalogSource): Promise<string> {
        return repositories[kind].preparePublishTip(key, source);
    }

    prepareBranchTip(kind: OnDemandCatalogKind, key: string, source: CatalogSource, branch: string): Promise<string> {
        return repositories[kind].prepareBranchTip(key, source, branch);
    }

    fetchObjectBlobs(kind: OnDemandCatalogKind, key: string, objectIds: string[]): Promise<void> {
        return repositories[kind].fetchObjectBlobs(key, objectIds);
    }
}

export const onDemandCatalogRepository = new OnDemandCatalogRepository();
