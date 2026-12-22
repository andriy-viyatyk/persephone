import type { CatalogKindId } from "../../../shared/catalog/catalog-kind";
import type { t } from "../../../shared/i18n/t";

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
