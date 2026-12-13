import { api } from "../../../ipc/renderer/api";
import type { CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";
import { toolsetCatalogKind, siteExtensionCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { siteExtensionStore } from "../site-extensions";
import { registeredTools } from "../tools/registered-tools";
import { getInstalledToolsetCatalog } from "../tools/toolset-catalog-install";
import { getInstalledSiteExtensionCatalog } from "../site-extension-catalog-install";
import { showCatalogPublishDialog } from "../../components/catalog-publish/CatalogPublishDialog";

function findToolset(id: string) {
    const toolset = registeredTools.toolsets.find((entry) => entry.name === id || entry.root.split(/[\\/]/).at(-1) === id);
    if (!toolset?.valid || toolset.shadowed) throw new Error(`A valid registered toolset named "${id}" was not found.`);
    return { id: toolset.root.split(/[\\/]/).at(-1) ?? id, root: toolset.root };
}

export async function reviewToolsetCatalogPublish(id: string, sourceKey: string): Promise<CatalogPublishFile[]> {
    const item = findToolset(id);
    const request: CatalogKindPublishRequest = { kind: "toolset", id: item.id, sourceKey, root: item.root,
        path: toolsetCatalogKind.defaultPath(item.id), include: [], version: "0.1.0" };
    return api.listCatalogPublishFiles(request);
}

export async function publishToolsetToCatalog(id: string): Promise<CatalogKindPublishResult | undefined> {
    const item = findToolset(id);
    const result = await showCatalogPublishDialog({ kind: "toolset", id: item.id, root: item.root,
        path: toolsetCatalogKind.defaultPath(item.id), action: "publish", onChanged: () => registeredTools.refresh() });
    await registeredTools.refresh();
    return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" ? result : undefined;
}

export async function releaseToolsetFromCatalog(id: string): Promise<CatalogKindReleaseResult | undefined> {
    const record = getInstalledToolsetCatalog(id);
    if (!record) throw new Error(`Toolset catalog install not found: ${id}`);
    const result = await showCatalogPublishDialog({ kind: "toolset", id: record.id, root: record.root,
        path: record.path, action: "release", record, onChanged: () => registeredTools.refresh() });
    await registeredTools.refresh();
    return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" || result?.kind === "conflict" ? result : undefined;
}

async function findSiteExtension(id: string): Promise<{ id: string; root: string }> {
    const listing = (await siteExtensionStore.list()).find((entry) => entry.id === id);
    if (!listing || listing.status !== "valid") throw new Error(`A valid site extension named "${id}" was not found.`);
    const parent = await siteExtensionStore.getRoot();
    return { id, root: await siteExtensionStore.folderFor(id, parent) };
}

export async function reviewSiteExtensionCatalogPublish(id: string, sourceKey: string): Promise<CatalogPublishFile[]> {
    const item = await findSiteExtension(id);
    const request: CatalogKindPublishRequest = { kind: "siteExtension", id: item.id, sourceKey, root: item.root,
        path: siteExtensionCatalogKind.defaultPath(item.id), include: [], version: "0.1.0" };
    return api.listCatalogPublishFiles(request);
}

export async function publishSiteExtensionToCatalog(id: string): Promise<CatalogKindPublishResult | undefined> {
    const item = await findSiteExtension(id);
    const result = await showCatalogPublishDialog({ kind: "siteExtension", id: item.id, root: item.root,
        path: siteExtensionCatalogKind.defaultPath(item.id), action: "publish", onChanged: async () => { await siteExtensionStore.list(); } });
    await siteExtensionStore.list();
    return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" ? result : undefined;
}

export async function releaseSiteExtensionFromCatalog(id: string): Promise<CatalogKindReleaseResult | undefined> {
    const record = getInstalledSiteExtensionCatalog(id);
    if (!record) throw new Error(`Site-extension catalog install not found: ${id}`);
    const result = await showCatalogPublishDialog({ kind: "siteExtension", id: record.id, root: record.root,
        path: record.path, action: "release", record, onChanged: async () => { await siteExtensionStore.list(); } });
    await siteExtensionStore.list();
    return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" || result?.kind === "conflict" ? result : undefined;
}
