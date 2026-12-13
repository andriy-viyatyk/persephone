import type { OnDemandCatalogSourceResult } from "../../shared/catalog/catalog-result";
import { siteExtensionOnDemandCatalog } from "./catalog/on-demand-catalog";
import { installSiteExtensionFromCatalog, type CatalogInstallResult } from "./site-extension-catalog-install";
import { updateSiteExtensionFromCatalog } from "./site-extension-catalog-updates";
import { reviewSiteExtensionCatalogPublish, publishSiteExtensionToCatalog, releaseSiteExtensionFromCatalog } from "./catalog/catalog-publish-actions";
import type { CatalogKindReleaseResult, CatalogKindPublishResult, CatalogPublishFile } from "../../shared/catalog/catalog-publish";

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
    install: (id, options) => installSiteExtensionFromCatalog(id, options, updateSiteExtensionFromCatalog),
    update: (id) => updateSiteExtensionFromCatalog(id),
    review: reviewSiteExtensionCatalogPublish,
    publish: publishSiteExtensionToCatalog,
    release: releaseSiteExtensionFromCatalog,
};
