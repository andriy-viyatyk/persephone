import {
    parseKindCatalogReleaseTag,
    selectLatestKindCatalogReleases,
} from "../catalog/catalog-release";
import type { LatestCatalogReleases as KindLatestCatalogReleases } from "../catalog/catalog-release";

export interface CatalogReleaseTag {
    readonly id: string;
    readonly version: string;
    readonly tag: string;
}

export interface LatestCatalogReleases extends Readonly<KindLatestCatalogReleases> {}

/** Match a complete release tag to a listed board id and strict SemVer version. */
export function parseCatalogReleaseTag(
    tag: string,
    catalogIds: readonly string[],
): CatalogReleaseTag | undefined {
    return parseKindCatalogReleaseTag(tag, catalogIds, formatCatalogReleaseTag);
}

/** Select the highest valid stable and prerelease independently for every listed board. */
export function selectLatestCatalogReleases(
    tags: readonly string[],
    catalogIds: readonly string[],
): ReadonlyMap<string, LatestCatalogReleases> {
    return selectLatestKindCatalogReleases(tags, catalogIds, formatCatalogReleaseTag);
}

/** The published tag for a board release: `<id>-v<version>`. The inverse of {@link parseCatalogReleaseTag}. */
export function formatCatalogReleaseTag(id: string, version: string): string {
    return `${id}-v${version}`;
}
