import { compareVersions, parseStrictSemVer } from "../version-utils";

export interface CatalogReleaseTag {
    readonly id: string;
    readonly version: string;
    readonly tag: string;
}

export interface LatestCatalogReleases {
    stable?: CatalogReleaseTag;
    prerelease?: CatalogReleaseTag;
}

export type CatalogTagFormatter = (id: string, version: string) => string;

/** Match complete kind-specific tags only for IDs listed in that kind's catalog. */
export function parseKindCatalogReleaseTag(
    tag: string,
    catalogIds: readonly string[],
    formatTag: CatalogTagFormatter,
): CatalogReleaseTag | undefined {
    for (const id of catalogIds) {
        const prefix = formatTag(id, "");
        if (!tag.startsWith(prefix)) continue;
        const version = tag.slice(prefix.length);
        const parsed = parseStrictSemVer(version);
        if (!parsed || parsed.build.length > 0) continue;
        return { id, version, tag };
    }
    return undefined;
}

/** Select stable and prerelease independently for every listed ID. */
export function selectLatestKindCatalogReleases(
    tags: readonly string[],
    catalogIds: readonly string[],
    formatTag: CatalogTagFormatter,
): ReadonlyMap<string, LatestCatalogReleases> {
    const selected = new Map<string, LatestCatalogReleases>();
    for (const id of catalogIds) selected.set(id, {});

    for (const tag of tags) {
        const release = parseKindCatalogReleaseTag(tag, catalogIds, formatTag);
        if (!release) continue;
        const latest = selected.get(release.id);
        if (!latest) continue;
        const parsed = parseStrictSemVer(release.version);
        if (!parsed) continue;
        const kind = parsed.prerelease.length === 0 ? "stable" : "prerelease";
        const current = latest[kind];
        if (!current || compareVersions(current.version, release.version) > 0) latest[kind] = release;
    }
    return selected;
}
