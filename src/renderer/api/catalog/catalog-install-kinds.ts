import { siteExtensionCatalogKind, toolsetCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { siteExtensionStore } from "../site-extensions";
import { siteExtensionTrust } from "../site-extension-trust";
import type { CatalogKindId } from "../../../shared/catalog/catalog-kind";
import type { t } from "../../../shared/i18n/t";
import { fpIsInside, fpJoin, fpNormalizeForCompare } from "../../core/utils/file-path";
import { fs } from "../fs";
import { toolsTrust } from "../tools/tools-trust";

export type CatalogInstallDetachMessageKey = Parameters<typeof t>[0];

export interface CatalogInstallKindHandler {
    kind: CatalogKindId;
    sourceDetachMessageKey: CatalogInstallDetachMessageKey;
    listBySource(sourceKey: string): Promise<string[]>;
    detachBySource(sourceKey: string, ids: readonly string[]): Promise<void>;
}

const catalogInstallKindHandlers = new Map<CatalogKindId, CatalogInstallKindHandler>();

export function registerCatalogInstallKind(handler: CatalogInstallKindHandler): void {
    if (catalogInstallKindHandlers.has(handler.kind)) throw new Error(`Catalog install kind already registered: ${handler.kind}`);
    catalogInstallKindHandlers.set(handler.kind, handler);
}

export async function listRegisteredCatalogInstallsBySource(sourceKey: string): Promise<{ kind: CatalogKindId; ids: readonly string[]; messageKey: CatalogInstallDetachMessageKey }[]> {
    const installed = await Promise.all([...catalogInstallKindHandlers.values()].map(async (handler) => ({
        kind: handler.kind,
        ids: (await handler.listBySource(sourceKey)).sort(),
        messageKey: handler.sourceDetachMessageKey,
    })));
    return installed.filter((entry) => entry.ids.length > 0);
}

export async function detachRegisteredCatalogInstallsBySource(
    sourceKey: string, installed: readonly { kind: CatalogKindId; ids: readonly string[] }[],
): Promise<void> {
    for (const item of installed) {
        const handler = catalogInstallKindHandlers.get(item.kind);
        if (!handler) throw new Error(`Catalog install kind is not registered: ${item.kind}`);
        await handler.detachBySource(sourceKey, item.ids);
    }
}

/** Resolve only the registered site-extension install and trust owners. */
export async function resolveSiteExtensionCatalogInstallTarget(id: string): Promise<{ parent: string; root: string }> {
    if (siteExtensionCatalogKind.installParent.kind !== "siteExtensionsSetting"
        || siteExtensionCatalogKind.registration.kind !== "siteExtensionTrust") {
        throw new Error("Site-extension catalog installation is not registered.");
    }
    const parent = await siteExtensionStore.getRoot();
    return { parent, root: await siteExtensionStore.folderFor(id, parent) };
}

export async function registerSiteExtensionCatalogPermissions(
    id: string, hosts: string[], fetchHosts: string[], requestRules: Parameters<typeof siteExtensionTrust.trust>[3],
): Promise<void> {
    if (siteExtensionCatalogKind.registration.kind !== "siteExtensionTrust") throw new Error("Site-extension trust is not registered.");
    await siteExtensionTrust.trust(id, hosts, fetchHosts, requestRules);
}

/** Resolve a toolset target below the app-owned data/tools parent. */
export async function resolveToolsetCatalogInstallTarget(id: string): Promise<{ parent: string; root: string }> {
    if (toolsetCatalogKind.installParent.kind !== "userDataTools" || toolsetCatalogKind.registration.kind !== "toolsTrust"
        || !toolsetCatalogKind.isValidId(id)) throw new Error("Invalid toolset catalog install target.");
    const parent = await fs.resolveDataPath("tools");
    const root = fpJoin(parent, id);
    if (!fpIsInside(parent, root, { allowSame: false }) || fpNormalizeForCompare(root) !== fpNormalizeForCompare(fpJoin(parent, id))) {
        throw new Error("Toolset catalog target is outside the tools folder.");
    }
    return { parent, root };
}

export async function registerToolsetCatalogRoot(root: string): Promise<void> {
    if (toolsetCatalogKind.registration.kind !== "toolsTrust") throw new Error("Toolset registration is not configured.");
    await toolsTrust.trust(root);
}
