import type { SiteExtensionRequestRule } from "../site-extension-request-rules";

export type OnDemandCatalogKind = "toolset" | "siteExtension";

export interface ToolsetCatalogSummary {
    kind: "toolset";
    name: string;
    description: string;
    tools: { name: string; description: string }[];
    envNames: string[];
}

export interface SiteExtensionCatalogSummary {
    kind: "siteExtension";
    name: string;
    description: string;
    hosts: string[];
    fetchHosts: string[];
    requestRules: SiteExtensionRequestRule[];
}

export type CatalogManifestSummary = ToolsetCatalogSummary | SiteExtensionCatalogSummary;

export interface OnDemandCatalogRelease {
    tag: string;
    version: string;
    commit: string;
    treeHash: string;
    summary: CatalogManifestSummary;
}

export interface OnDemandCatalogEntry {
    id: string;
    path: string;
    name: string;
    description: string;
    primarySourceKey: string;
    sourceCount: number;
    stable?: OnDemandCatalogRelease;
    prerelease?: OnDemandCatalogRelease;
    releases: OnDemandCatalogRelease[];
    releaseErrors: { tag: string; version: string; error: string }[];
    tagCommits: Record<string, string>;
}

export interface OnDemandCatalogSourceResult {
    sourceKey: string;
    sourceName: string;
    /** null means the source failed before its catalog file could be inspected. */
    catalogPresent: boolean | null;
    loadedAt: string;
    entries: OnDemandCatalogEntry[];
    error: { code: string; message: string } | null;
}

/** Annotate duplicate ids in enabled source order, counting only successful sources. */
export function annotateCatalogDuplicates(
    results: OnDemandCatalogSourceResult[],
): OnDemandCatalogSourceResult[] {
    const owners = new Map<string, { primarySourceKey: string; sourceCount: number }>();
    for (const result of results) {
        if (result.error) continue;
        for (const entry of result.entries) {
            const owner = owners.get(entry.id);
            if (owner) owner.sourceCount += 1;
            else owners.set(entry.id, { primarySourceKey: result.sourceKey, sourceCount: 1 });
        }
    }
    return results.map((result) => ({
        ...result,
        entries: result.entries.map((entry) => {
            const owner = owners.get(entry.id);
            return { ...entry, primarySourceKey: owner?.primarySourceKey ?? result.sourceKey, sourceCount: owner?.sourceCount ?? 1 };
        }),
    }));
}
