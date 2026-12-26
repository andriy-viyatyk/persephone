import type { OnDemandCatalogKind } from "../../../shared/catalog/catalog-result";
import { registerCatalogInstallKind } from "./catalog-install-kinds";
import { CatalogItemLifecycle } from "./catalog-item-lifecycle";
import { siteExtensionOnDemandCatalog, toolsetOnDemandCatalog } from "./on-demand-catalog";
import { siteExtensionCatalogItem } from "./site-extension-catalog-item";
import { toolsetCatalogItem } from "./toolset-catalog-item";

export const catalogLifecycles: Record<OnDemandCatalogKind, CatalogItemLifecycle> = {
    toolset: new CatalogItemLifecycle(toolsetCatalogItem, toolsetOnDemandCatalog),
    siteExtension: new CatalogItemLifecycle(siteExtensionCatalogItem, siteExtensionOnDemandCatalog),
};

for (const lifecycle of Object.values(catalogLifecycles)) {
    registerCatalogInstallKind({
        kind: lifecycle.kind,
        sourceDetachMessageKey: lifecycle.policy.messages.sourceDetach,
        listBySource: (sourceKey) => lifecycle.listBySource(sourceKey),
        detachBySource: (sourceKey, ids) => lifecycle.detachBySource(sourceKey, ids),
    });
}
