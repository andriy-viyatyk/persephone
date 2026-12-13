import { selectNewerStableCatalogRelease } from "../../../shared/catalog/catalog-update";
import type { OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import { errMessage } from "../../../shared/utils";

export interface CatalogUpdateRecord { id: string; path: string; sourceKey: string; version: string; }
export interface CatalogUpdateCandidate<R extends CatalogUpdateRecord> { record: R; release: OnDemandCatalogRelease; sourceName: string; }
export function updateCandidate<R extends CatalogUpdateRecord>(record: R, sources: readonly OnDemandCatalogSourceResult[]): CatalogUpdateCandidate<R> | undefined {
    const source = sources.find((item) => item.sourceKey === record.sourceKey && !item.error);
    const entry = source?.entries.find((item) => item.id === record.id && item.path === record.path);
    if (!source || !entry?.stable) return undefined;
    const selected = selectNewerStableCatalogRelease(record.version,
        entry.releases.map((release) => ({ ...release, id: entry.id, manifest: { version: release.version } })), entry.stable.version, record.id);
    const release = selected && entry.releases.find((item) => item.tag === selected.tag);
    return release ? { record, release, sourceName: source.sourceName } : undefined;
}
export function catalogUpdateSurface<R extends CatalogUpdateRecord>(
    records: readonly R[], sources: readonly OnDemandCatalogSourceResult[],
): { updates: Map<string, CatalogUpdateCandidate<R>>; sourceNames: Map<string, string> } {
    const updates = new Map<string, CatalogUpdateCandidate<R>>();
    for (const record of records) {
        const candidate = updateCandidate(record, sources);
        if (candidate) updates.set(record.id, candidate);
    }
    return { updates, sourceNames: new Map(sources.map((source) => [source.sourceKey, source.sourceName])) };
}
export function sameRelease(left: OnDemandCatalogRelease, right: OnDemandCatalogRelease): boolean {
    return left.version === right.version && left.commit.toLowerCase() === right.commit.toLowerCase() && left.treeHash.toLowerCase() === right.treeHash.toLowerCase();
}

export async function updateCatalogItem<T>(policy: {
    switch(): Promise<T>;
    validate(result: T): Promise<void>;
    record(result: T): Promise<void>;
    refresh(): Promise<void>;
    rollback(result: T, error: unknown): Promise<void>;
}): Promise<T> {
    let result: T | undefined;
    try {
        result = await policy.switch();
        await policy.validate(result);
        await policy.record(result);
        await policy.refresh();
        return result;
    } catch (error) {
        if (result !== undefined) {
            try { await policy.rollback(result, error); }
            catch (rollbackError) { throw new Error(`${errMessage(error)} Rollback failed: ${errMessage(rollbackError)}`, { cause: rollbackError }); }
        }
        throw error;
    }
}
