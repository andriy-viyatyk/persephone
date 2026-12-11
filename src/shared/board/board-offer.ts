import type { CatalogRefreshState, CatalogRelease } from "./catalog-result";
import { installedBoardRef, isPinnedBoardRef, hasMovedBoardTag } from "./board-checkout";
import type { BoardCheckoutRef, BoardReleaseEntry } from "./board-checkout";
import { parseCatalogReleaseTag } from "./catalog-release";
import { isGitObjectId } from "../git-object-id";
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
    sourceKey?: string;
    isDefault?: boolean;
    archive?: { url: string; size: number; sha256: string };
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

export function isValidCatalogRelease(release: CatalogRelease | undefined): release is CatalogRelease & {
    manifest: NonNullable<CatalogRelease["manifest"]>;
    treeHash: string;
} {
    const version = release && parseStrictSemVer(release.version);
    return !!release && !release.error && !!release.treeHash && !!release.manifest
        && release.manifest.version === release.version && !!version && version.prerelease.length === 0;
}

export interface ExplicitReleasePolicy {
    /** Board Info lets the user switch to a prerelease; `app.boards` refuses. */
    allowPrerelease: boolean;
}

/** A release a caller may offer for explicit selection: no error, and a prerelease only when the policy allows. */
export function isSelectableRelease(release: BoardReleaseEntry, policy: ExplicitReleasePolicy): boolean {
    return !release.error && (policy.allowPrerelease || !release.prerelease);
}

/** The release `version` of `boardId`, or undefined when it is missing or not a valid published release. */
export function selectExplicitRelease(
    releases: readonly BoardReleaseEntry[], boardId: string, version: string, policy: ExplicitReleasePolicy,
): BoardReleaseEntry | undefined {
    const release = releases.find((candidate) => candidate.version === version);
    if (!release || !isSelectableRelease(release, policy) || !parseStrictSemVer(release.version)) return undefined;
    if (parseCatalogReleaseTag(release.tag, [boardId])?.version !== version || !isGitObjectId(release.commit)) return undefined;
    return release;
}

/** Shared source of truth for selected install versions and update targets. */
export function selectBoardOffer(
    zipEntry: ZipBoardOffer | undefined,
    sourceState: CatalogRefreshState | undefined,
    installed: InstalledBoardOffer | undefined,
    sourceEnabled = true,
): BoardOffer | undefined {
    if (installed?.source) {
        const installedSource = installed.source;
        const installedTag = installed.tag;
        const installedCommit = installed.commit;
        const installedTree = installed.treeHash;
        if (!installedCommit || !installedTree) return undefined;
        const state = sourceState;
        const result = state?.result;
        const installedRelease = result?.boards.find((item) => item.id === installed.id)?.releases
            .find((release) => release.version === installed.version && release.commit === installedCommit);
        const installedMinAppVersion = installedRelease?.manifest?.minAppVersion;
        const installedRef = installedBoardRef({ version: installed.version, tag: installedTag,
            branch: installed.branch, commit: installedCommit });
        const currentTarget: BoardOfferTarget = { kind: "git", sourceKey: installedSource, release: {
            id: installed.id, version: installed.version, tag: installedTag ?? "", commit: installedCommit,
            treeHash: installedTree,
        }, ref: { kind: "commit", commit: installedCommit } };
        if (isPinnedBoardRef(installedRef) || !result || !sourceEnabled) return {
            selectedVersion: installed.version,
            minAppVersion: installedMinAppVersion,
            target: currentTarget,
        };
        const board = result.boards.find((item) => item.id === installed.id);
        const newest = board?.releases.find((item) => item.version === board.newestStable);
        let targetRelease: CatalogRelease | undefined;
        if (isValidCatalogRelease(newest) && compareVersions(installed.version, newest.version) > 0) targetRelease = newest;
        else if (hasMovedBoardTag(installedTag, installedCommit, result.tagCommits)) {
            targetRelease = board?.releases.find((item) => item.tag === installedTag);
            const movedCommit = installedTag ? result.tagCommits[installedTag] : undefined;
            if (!targetRelease && movedCommit && installedTag) targetRelease = { id: installed.id, version: installed.version,
                tag: installedTag, commit: movedCommit };
        }
        if (!targetRelease || targetRelease.commit === installedCommit) return {
            selectedVersion: installed.version,
            minAppVersion: installedMinAppVersion,
            target: currentTarget,
        };
        return { selectedVersion: targetRelease.version, minAppVersion: targetRelease.manifest?.minAppVersion,
            target: currentTarget, update: { kind: "git", sourceKey: installedSource, release: targetRelease,
                ref: { kind: "release", version: targetRelease.version, expectedCommit: targetRelease.commit } } };
    }

    if (!installed) {
        const sourceKey = zipEntry?.sourceKey;
        const result = sourceState?.result;
        const board = result?.boards.find((item) => item.id === zipEntry?.id);
        const release = board?.releases.find((item) => item.version === board.newestStable);
        if (sourceKey && result && isValidCatalogRelease(release)) {
            return {
                selectedVersion: release.version,
                minAppVersion: release.manifest.minAppVersion,
                target: { kind: "git", sourceKey: result.sourceKey, release, ref: {
                    kind: "release", version: release.version, expectedCommit: release.commit,
                } },
            };
        }
        if (!zipEntry?.isDefault || !zipEntry.archive) return undefined;
        return { selectedVersion: zipEntry.version, minAppVersion: zipEntry.minAppVersion,
            target: { kind: "zip", version: zipEntry.version, minAppVersion: zipEntry.minAppVersion } };
    }

    const defaultSource = zipEntry?.isDefault === true;
    if (!defaultSource || !zipEntry?.archive) return undefined;
    const result = sourceState?.result;
    const board = result?.boards.find((item) => item.id === installed.id);
    const release = board?.releases.find((item) => item.version === board.newestStable);
    if (sourceEnabled && result && isValidCatalogRelease(release)) {
        const target: BoardOfferTarget = { kind: "git", sourceKey: result.sourceKey, release, ref: {
            kind: "release", version: release.version, expectedCommit: release.commit,
        } };
        // As in the git branch above, an offer with an update selects the update's version.
        if (release.version !== installed.version) return { selectedVersion: release.version,
            minAppVersion: release.manifest.minAppVersion, target: { kind: "zip", version: installed.version }, update: target };
    }
    const current: BoardOfferTarget = { kind: "zip", version: installed.version };
    const newerZip = sourceEnabled && compareVersions(installed.version, zipEntry.version) > 0;
    if (!newerZip) return { selectedVersion: installed.version, target: current };
    return { selectedVersion: zipEntry.version, minAppVersion: zipEntry.minAppVersion, target: current,
        update: { kind: "zip", version: zipEntry.version, minAppVersion: zipEntry.minAppVersion } };
}

