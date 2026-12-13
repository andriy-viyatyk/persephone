import type { OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { toolsetOnDemandCatalog } from "../catalog/on-demand-catalog";
import { installToolsetFromCatalog, type CatalogInstallResult } from "./toolset-catalog-install";
import { updateToolsetFromCatalog } from "./toolset-catalog-updates";
import { uninstallToolsetFromCatalog, type ToolsetCatalogRemoveResult } from "./toolset-catalog-management";
import { reviewToolsetCatalogPublish, publishToolsetToCatalog, releaseToolsetFromCatalog } from "../catalog/catalog-publish-actions";
import type { CatalogKindReleaseResult, CatalogKindPublishResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";

export interface ToolsetCatalog {
    readonly kind: "toolset";
    search(query?: string): Promise<OnDemandCatalogSourceResult[]>;
    refresh(): Promise<OnDemandCatalogSourceResult[]>;
    install(id: string, options?: { sourceKey?: string; version?: string }): Promise<CatalogInstallResult>;
    update(id: string): Promise<CatalogInstallResult>;
    uninstall(id: string): Promise<ToolsetCatalogRemoveResult>;
    review(id: string, sourceKey: string): Promise<CatalogPublishFile[]>;
    publish(id: string): Promise<CatalogKindPublishResult | undefined>;
    release(id: string): Promise<CatalogKindReleaseResult | undefined>;
}
export const toolsetCatalog: ToolsetCatalog = {
    kind: "toolset",
    search: (query) => toolsetOnDemandCatalog.search(query),
    refresh: () => toolsetOnDemandCatalog.refresh(),
    install: (id, options) => installToolsetFromCatalog(id, options, updateToolsetFromCatalog),
    update: updateToolsetFromCatalog,
    uninstall: uninstallToolsetFromCatalog,
    review: reviewToolsetCatalogPublish,
    publish: publishToolsetToCatalog,
    release: releaseToolsetFromCatalog,
};
