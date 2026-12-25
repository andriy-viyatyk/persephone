import { compareVersions, parseStrictSemVer } from "../version-utils";

/** The catalog entry of an installed item: by id alone, because a repository may move the folder. */
export function catalogEntryOfItem<T extends { id: string }>(entries: readonly T[], id: string): T | undefined {
    return entries.find((entry) => entry.id === id);
}

/** Select a valid, strictly newer stable release for the same catalog item. */
export function selectNewerStableCatalogRelease<T extends {
    id: string; version: string; tag: string; commit: string; treeHash?: string; error?: string;
    manifest?: { version?: string; minAppVersion?: string };
}>(
    currentVersion: string,
    releases: readonly T[],
    newestStable: string | undefined,
    expectedId: string,
): T | undefined {
    if (!newestStable || compareVersions(currentVersion, newestStable) <= 0) return undefined;
    const release = releases.find((candidate) => candidate.id === expectedId && candidate.version === newestStable);
    const parsed = release && parseStrictSemVer(release.version);
    if (!release || release.error || !release.treeHash || !release.manifest || release.manifest.version !== release.version
        || !parsed || parsed.prerelease.length) return undefined;
    return release;
}
