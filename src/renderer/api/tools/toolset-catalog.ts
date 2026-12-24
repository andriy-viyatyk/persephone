import type { OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import type { CatalogKindReleaseResult, CatalogKindPublishResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";
import type { CatalogInstallResult } from "../catalog/catalog-item-kind";
import { catalogLifecycles } from "../catalog/catalog-lifecycles";
import { toolsetOnDemandCatalog } from "../catalog/on-demand-catalog";

export type ToolsetCatalogRemoveResult = { removed: true; id: string; folderKept?: boolean } | { removed: false; reason: "cancelled" };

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
    install: (id, options) => catalogLifecycles.toolset.install(id, options),
    update: (id) => catalogLifecycles.toolset.update(id),
    uninstall: async (id) => {
        const result = await catalogLifecycles.toolset.uninstall(id);
        if (result.removed !== true) return result;
        return { removed: true, id: result.id, ...(result.folderKept ? { folderKept: true } : {}) };
    },
    review: (id, sourceKey) => catalogLifecycles.toolset.review(id, sourceKey),
    publish: (id) => catalogLifecycles.toolset.publish(id),
    release: (id) => catalogLifecycles.toolset.release(id),
};
