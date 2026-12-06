import type { CatalogRefreshState, CatalogRelease } from "./catalog-result";
import { isPinnedBoardRef, hasMovedBoardTag } from "./board-checkout";
import type { BoardCheckoutRef } from "./board-checkout";
import { compareVersions, parseStrictSemVer } from "../version-utils";

export interface InstalledBoardOffer {
    id: string;
    version: string;
    source?: string;
    tag?: string;
    branch?: string;
    commit?: string;
    treeHash?: string;
}

export interface ZipBoardOffer {
    id: string;
    version: string;
    minAppVersion?: string;
}

export type BoardOfferTarget =
    | { kind: "git"; sourceKey: string; release: CatalogRelease; ref: BoardCheckoutRef }
    | { kind: "zip"; version: string; minAppVersion?: string };

export interface BoardOffer {
    selectedVersion: string;
    minAppVersion?: string;
    target: BoardOfferTarget;
    update?: BoardOfferTarget;
}

function validRelease(release: CatalogRelease | undefined): release is CatalogRelease & {
    manifest: NonNullable<CatalogRelease["manifest"]>;
    treeHash: string;
} {
    const version = release && parseStrictSemVer(release.version);
    return !!release && !release.error && !!release.treeHash && !!release.manifest
        && release.manifest.version === release.version && !!version && version.prerelease.length === 0;
}

/** Shared source of truth for selected install versions and update targets. */
export function selectBoardOffer(
    zipEntry: ZipBoardOffer | undefined,
    sourceState: CatalogRefreshState | undefined,
    installed: InstalledBoardOffer | undefined,
): BoardOffer | undefined {
    if (!installed?.source) {
        const result = sourceState?.result;
        const board = result?.boards.find((item) => item.id === zipEntry?.id);
        const release = board?.releases.find((item) => item.version === board.newestStable);
        if (result && validRelease(release)) {
            return {
                selectedVersion: release.version,
                minAppVersion: release.manifest.minAppVersion,
                target: { kind: "git", sourceKey: result.sourceKey, release, ref: {
                    kind: "release", version: release.version, expectedCommit: release.commit,
                } },
            };
        }
        if (!zipEntry) return undefined;
        return { selectedVersion: zipEntry.version, minAppVersion: zipEntry.minAppVersion,
            target: { kind: "zip", version: zipEntry.version, minAppVersion: zipEntry.minAppVersion } };
    }

    const installedSource = installed.source;
    const installedTag = installed.tag;
    const installedCommit = installed.commit;
    const installedTree = installed.treeHash;
    if (!zipEntry || !installedSource || !installedCommit || !installedTree) return undefined;
    const state = sourceState;
    const result = state?.result;
    const installedRelease = result?.boards.find((item) => item.id === installed.id)?.releases
        .find((release) => release.version === installed.version && release.commit === installedCommit);
    const installedMinAppVersion = installedRelease?.manifest?.minAppVersion;
    const installedRef: BoardCheckoutRef = installed.branch
        ? { kind: "branch", name: installed.branch }
        : installedTag
            ? { kind: "release", version: installed.version, expectedCommit: installedCommit }
            : { kind: "commit", commit: installedCommit };
    if (isPinnedBoardRef(installedRef) || !result) return {
        selectedVersion: installed.version,
        minAppVersion: installedMinAppVersion,
        target: { kind: "git", sourceKey: installedSource, release: {
            id: installed.id, version: installed.version, tag: installedTag ?? "", commit: installedCommit,
            treeHash: installedTree,
        }, ref: { kind: "commit", commit: installedCommit } },
    };
    const board = result.boards.find((item) => item.id === installed.id);
    const newest = board?.releases.find((item) => item.version === board.newestStable);
    let targetRelease: CatalogRelease | undefined;
    // compareVersions(current, latest) is positive when `latest` is newer.
    if (validRelease(newest) && compareVersions(installed.version, newest.version) > 0) targetRelease = newest;
    else if (hasMovedBoardTag(installedTag, installedCommit, result.tagCommits)) {
        targetRelease = board?.releases.find((item) => item.tag === installedTag);
        const movedCommit = installedTag ? result.tagCommits[installedTag] : undefined;
        if (!targetRelease && movedCommit && installedTag) targetRelease = { id: installed.id, version: installed.version,
            tag: installedTag, commit: movedCommit };
    }
    if (!targetRelease || targetRelease.commit === installedCommit) return {
        selectedVersion: installed.version,
        minAppVersion: installedMinAppVersion,
        target: { kind: "git", sourceKey: installedSource, release: {
            id: installed.id, version: installed.version, tag: installedTag ?? "", commit: installedCommit,
            treeHash: installedTree,
        }, ref: { kind: "release", version: installed.version, expectedCommit: installedCommit } },
    };
    const target: BoardOfferTarget = { kind: "git", sourceKey: installedSource, release: targetRelease,
        ref: { kind: "release", version: targetRelease.version, expectedCommit: targetRelease.commit } };
    return { selectedVersion: targetRelease.version, minAppVersion: targetRelease.manifest?.minAppVersion,
        target: { kind: "git", sourceKey: installedSource, release: {
            id: installed.id, version: installed.version, tag: installedTag ?? "", commit: installedCommit,
            treeHash: installedTree,
        }, ref: { kind: "release", version: installed.version, expectedCommit: installedCommit } }, update: target };
}

