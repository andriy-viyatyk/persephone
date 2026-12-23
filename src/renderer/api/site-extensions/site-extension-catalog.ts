import type { OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import type { CatalogKindReleaseResult, CatalogKindPublishResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";
import type { CatalogInstallResult } from "../catalog/catalog-item-kind";
import { catalogLifecycles } from "../catalog/catalog-lifecycles";
import { siteExtensionOnDemandCatalog } from "../catalog/on-demand-catalog";

export interface SiteExtensionCatalog {
    readonly kind: "siteExtension";
    search(query?: string): Promise<OnDemandCatalogSourceResult[]>;
    refresh(): Promise<OnDemandCatalogSourceResult[]>;
    install(id: string, options?: { sourceKey?: string; version?: string }): Promise<CatalogInstallResult>;
    update(id: string): Promise<CatalogInstallResult>;
    review(id: string, sourceKey: string): Promise<CatalogPublishFile[]>;
    publish(id: string): Promise<CatalogKindPublishResult | undefined>;
    release(id: string): Promise<CatalogKindReleaseResult | undefined>;
}

/** Site-extension catalog call-tree facade with confirmation-owned mutations. */
export const siteExtensionCatalog: SiteExtensionCatalog = {
    kind: "siteExtension",
    search: (query) => siteExtensionOnDemandCatalog.search(query),
    refresh: () => siteExtensionOnDemandCatalog.refresh(),
    install: (id, options) => catalogLifecycles.siteExtension.install(id, options),
    update: (id) => catalogLifecycles.siteExtension.update(id),
    review: (id, sourceKey) => catalogLifecycles.siteExtension.review(id, sourceKey),
    publish: (id) => catalogLifecycles.siteExtension.publish(id),
    release: (id) => catalogLifecycles.siteExtension.release(id),
};
