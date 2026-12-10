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

/** Match a complete release tag to a listed board id and strict SemVer version. */
export function parseCatalogReleaseTag(
    tag: string,
    catalogIds: readonly string[],
): CatalogReleaseTag | undefined {
    for (const id of catalogIds) {
        const prefix = formatCatalogReleaseTag(id, "");
        if (!tag.startsWith(prefix)) continue;
        const version = tag.slice(prefix.length);
        const parsed = parseStrictSemVer(version);
        if (!parsed || parsed.build.length > 0) continue;
        return { id, version, tag };
    }
    return undefined;
}

/** Select the highest valid stable and prerelease independently for every listed board. */
export function selectLatestCatalogReleases(
    tags: readonly string[],
    catalogIds: readonly string[],
): ReadonlyMap<string, LatestCatalogReleases> {
    const selected = new Map<string, LatestCatalogReleases>();
    for (const id of catalogIds) selected.set(id, {});

    for (const tag of tags) {
        const release = parseCatalogReleaseTag(tag, catalogIds);
        if (!release) continue;
        const latest = selected.get(release.id);
        if (!latest) continue;

        const parsed = parseStrictSemVer(release.version);
        if (!parsed) continue;
        const kind = parsed.prerelease.length === 0 ? "stable" : "prerelease";
        const current = latest[kind];
        if (!current || compareVersions(current.version, release.version) > 0) {
            latest[kind] = release;
        }
    }

    return selected;
}

/** The published tag for a board release: `<id>-v<version>`. The inverse of {@link parseCatalogReleaseTag}. */
export function formatCatalogReleaseTag(id: string, version: string): string {
    return `${id}-v${version}`;
}
