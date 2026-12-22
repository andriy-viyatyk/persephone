import { selectNewerStableCatalogRelease } from "../../../shared/catalog/catalog-update";
import type { CatalogInstallRecord } from "../../../shared/catalog/catalog-install";
import type { OnDemandCatalogEntry, OnDemandCatalogRelease, OnDemandCatalogSourceResult } from "../../../shared/catalog/catalog-result";
import type { CatalogUpdateCandidate } from "./catalog-item-kind";

export interface CatalogInstallSelection { source: OnDemandCatalogSourceResult; entry: OnDemandCatalogEntry; release: OnDemandCatalogRelease; }
export interface CatalogInstallOptions { sourceKey?: string; version?: string; }

export function releaseFor(entry: OnDemandCatalogEntry, version?: string): OnDemandCatalogRelease | undefined {
    if (!version || version === "stable") return entry.stable;
    return entry.releases.find((release) => release.version === version);
}

export function selectCatalogInstall(
    sources: readonly OnDemandCatalogSourceResult[], id: string, options: CatalogInstallOptions = {},
): CatalogInstallSelection | undefined {
    const keys = options.sourceKey ? [options.sourceKey] : sources.map((source) => source.sourceKey);
    for (const key of keys) {
        const source = sources.find((item) => item.sourceKey === key);
        if (!source || source.error) continue;
        const entry = source.entries.find((item) => item.id === id && (options.sourceKey !== undefined || item.primarySourceKey === key));
        const release = entry && releaseFor(entry, options.version);
        if (entry && release) return { source, entry, release };
    }
    return undefined;
}

export function updateCandidate(record: CatalogInstallRecord, sources: readonly OnDemandCatalogSourceResult[]): CatalogUpdateCandidate | undefined {
    const source = sources.find((item) => item.sourceKey === record.sourceKey && !item.error);
    const entry = source?.entries.find((item) => item.id === record.id && item.path === record.path);
    if (!source || !entry?.stable) return undefined;
    const selected = selectNewerStableCatalogRelease(record.version,
        entry.releases.map((release) => ({ ...release, id: entry.id, manifest: { version: release.version } })), entry.stable.version, record.id);
    const release = selected && entry.releases.find((item) => item.tag === selected.tag);
    return release ? { record, release, sourceName: source.sourceName } : undefined;
}
