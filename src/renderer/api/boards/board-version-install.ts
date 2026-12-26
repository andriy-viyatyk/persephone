/**
 * The one owner of "change what is installed": list versions, install the latest, install an explicit version.
 * It decides Git release or ZIP archive and fresh install or switch; the workers stay where they are
 * (`installGitBoardRelease`, `boardLifecycle.switchGitBoard`, `downloadZipBoard`, `boardLifecycle.installVersion`).
 * `app.boards`, Board Info and updates are thin callers of this module.
 */
import { api } from "../../../ipc/renderer/api";
import type { PublishedBoardArchive, PublishedBoardVersion } from "../../../ipc/api-param-types";
import type { BoardReleaseEntry } from "../../../shared/board/board-checkout";
import {
    isSelectableRelease, selectBoardOffer, selectExplicitRelease,
    type BoardOfferTarget, type ExplicitReleasePolicy,
} from "../../../shared/board/board-offer";
import { BoardRoot } from "../../../shared/board/board-root";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { t } from "../../../shared/i18n/t";
import { fpJoin } from "../../core/utils/file-path";
import { fs } from "../fs";
import type { PublishedVersionResult } from "../types/boards";
import { adoptDefaultSource } from "./board-git-adoption";
import { boardGitCatalog } from "./board-git-catalog";
import { findUnrecordedGitInstall, installGitBoardRelease } from "./board-git-install";
import { assertContained } from "./board-install-path";
import { boardInstallRegistry, sameInstalledBoardEntry, type InstalledBoardEntry } from "./board-install-registry";
import { downloadZipBoard, replaceFolder } from "./board-install";
import { boardLifecycle } from "./board-lifecycle";
import { installedBoardConflictMessage } from "./installed-board-conflict";
import { publishedBoards } from "./published-boards";

/** `app.boards` never installs or lists a prerelease. */
export const AGENT_VERSION_POLICY: ExplicitReleasePolicy = { allowPrerelease: false };

interface VersionBoard { id: string; sourceKey?: string }

export type BoardVersionList =
    | { kind: "git"; sourceKey: string; releases: BoardReleaseEntry[] }   // newest first, errors/prereleases included
    | { kind: "zip"; versions: PublishedBoardVersion[] };

export type VersionInstallResult =
    | { root: string }
    | { cancelled: "git-switch" | "zip-install" };                        // a worker returned false (it already notified)

export interface LatestInstallOptions {
    installId?: string;
    /** Refuse an entry whose `minAppVersion` is newer than the app (the agent API; Board Info already filters tiles). */
    refuseIncompatible?: boolean;
    /** Board Info: ask the user about an untracked folder at the target. Without it that folder is an error. */
    confirmReplaceFolder?: (root: string) => Promise<boolean>;
    /** Board Info: wrap the actual work to show phase/progress. Called once, after every check passed. */
    track?: <T>(start: () => Promise<T>, target: BoardOfferTarget) => Promise<T>;
}

export interface VersionInstallOptions {
    dir: string;
    policy: ExplicitReleasePolicy;
    refuseIncompatible?: boolean;
}

/** The mirror's manifest `minAppVersion` of one Git release (the same data main's `listReleases` reads). */
function releaseMinAppVersion(sourceKey: string, boardId: string, version: string): string | undefined {
    return boardGitCatalog.get(sourceKey)?.result?.boards.find((board) => board.id === boardId)
        ?.releases.find((release) => release.version === version)?.manifest?.minAppVersion;
}

class BoardVersionInstaller {
    /** Git releases for a board of a non-default source, the ZIP history otherwise. */
    async listVersions(board: VersionBoard): Promise<BoardVersionList | undefined> {
        const source = board.sourceKey ? boardGitCatalog.getSource(board.sourceKey) : undefined;
        if (board.sourceKey && source && !source.isDefault) {
            return { kind: "git", sourceKey: board.sourceKey, releases: await api.listGitBoardReleases(board.sourceKey, board.id) };
        }
        const history = await publishedBoards.getVersions(board.id);
        return history ? { kind: "zip", versions: history.versions } : undefined;
    }

    /** The `app.boards.getPublishedVersions` shape. */
    async publishedVersionResults(board: VersionBoard, policy: ExplicitReleasePolicy): Promise<PublishedVersionResult[]> {
        const list = await this.listVersions(board);
        if (!list) return [];
        const installedVersion = boardInstallRegistry.getById(board.id)?.version;
        if (list.kind === "zip") {
            return list.versions.map((version): PublishedVersionResult => ({
                version: version.version, date: version.date, notes: version.notes,
                minAppVersion: version.minAppVersion, compatible: publishedBoards.isCompatible(version.minAppVersion),
                installed: version.version === installedVersion,
            }));
        }
        return list.releases.filter((release) => isSelectableRelease(release, policy)).map((release): PublishedVersionResult => {
            const minAppVersion = releaseMinAppVersion(list.sourceKey, board.id, release.version);
            return {
                version: release.version, date: release.date, notes: release.body,
                ...(minAppVersion ? { minAppVersion } : {}), compatible: publishedBoards.isCompatible(minAppVersion),
                installed: release.version === installedVersion,
            };
        });
    }

    /**
     * Install the catalog-latest into `<dir>/<id>`. Resolves to the root, or `undefined` when
     * `confirmReplaceFolder` answered no (Board Info stops silently).
     */
    async installLatest(entry: PublishedCatalogEntry, dir: string,
        options?: LatestInstallOptions & { confirmReplaceFolder?: undefined }): Promise<string>;
    async installLatest(entry: PublishedCatalogEntry, dir: string, options?: LatestInstallOptions): Promise<string | undefined>;
    async installLatest(entry: PublishedCatalogEntry, dir: string, options: LatestInstallOptions = {}): Promise<string | undefined> {
        const root = fpJoin(dir, entry.id);
        assertContained(dir, root);
        const conflict = await installedBoardConflictMessage(entry.id);      // loads registry + mirror
        if (conflict) throw new Error(conflict);
        const source = boardGitCatalog.getSource(entry.sourceKey);
        if (!source?.enabled) throw new Error(t("board.catalogSourceDisabled"));
        if (options.refuseIncompatible && !publishedBoards.isCompatible(entry.minAppVersion)) {
            throw new Error(`This board version requires Persephone ≥ ${entry.minAppVersion}.`);
        }
        const offer = selectBoardOffer(entry, boardGitCatalog.get(entry.sourceKey), undefined, true);
        if (!offer) throw new Error(t("board.gitVersionUnavailableInSource"));
        let replace: (<T>(work: () => Promise<T>) => Promise<T>) | undefined;
        // An install that was interrupted before its record is finished, not replaced.
        const unrecorded = async () => offer.target.kind === "git" && await findUnrecordedGitInstall({
            sourceKey: offer.target.sourceKey, boardId: entry.id, root, version: offer.target.release.version,
            expectedCommit: offer.target.release.commit });
        // An untracked folder (a tracked id is a conflict above).
        if (options.confirmReplaceFolder && await fs.exists(root) && !await unrecorded()) {
            // Another board's recorded folder (a renamed board) is never replaced.
            if (boardInstallRegistry.getByRoot(root)) throw new Error(t("board.gitTargetFolderExists", { path: root }));
            if (!await options.confirmReplaceFolder(root)) return undefined;
            if (!await boardLifecycle.releaseForReplace(root)) return undefined;
            replace = async <T>(work: () => Promise<T>): Promise<T> => {
                if (!boardLifecycle.isIdle(root)) throw new Error("Board was reopened during the update — aborted (nothing changed).");
                const result = await replaceFolder(root, entry.id, work);
                await boardLifecycle.forgetReplaced(root);
                return result;
            };
        }
        await this.recheck(entry);                                             // conflict + confirmSourceEnabled, BEFORE replacing

        const target = offer.target;
        let work: () => Promise<string>;
        if (target.kind === "git") {
            const install = () => installGitBoardRelease({ sourceKey: target.sourceKey, boardId: entry.id, root,
                version: target.release.version, expectedCommit: target.release.commit, tag: target.release.tag }).then(() => root);
            work = replace ? () => replace(install) : install;
        } else {
            // Throws gitVersionUnavailableInSource without an archive.
            work = () => downloadZipBoard(entry, dir, options.installId, replace);
        }
        return options.track ? options.track(work, target) : work();
    }

    /** The explicit-version router: Git release or ZIP archive, fresh install or switch. */
    async installVersion(entry: PublishedCatalogEntry, version: string,
        { dir, policy, refuseIncompatible }: VersionInstallOptions): Promise<VersionInstallResult> {
        await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
        const installed = boardInstallRegistry.getById(entry.id);
        if (installed && boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey) {
            throw new Error(await installedBoardConflictMessage(entry.id) ?? t("board.gitVersionUnavailableInSource"));
        }
        if (!boardGitCatalog.isSourceEnabled(entry.sourceKey)) throw new Error(t("board.gitVersionUnavailableInSource"));
        const gitOnly = !!installed?.source || !boardGitCatalog.getSource(entry.sourceKey)?.isDefault;
        let zip: PublishedBoardVersion | undefined;
        if (!gitOnly) {
            // The catalog-latest version needs no history lookup (a lagging history file must not fail it).
            zip = version === entry.version && entry.archive
                ? { version: entry.version, minAppVersion: entry.minAppVersion, archive: entry.archive }
                : (await publishedBoards.getVersions(entry.id))?.versions.find((candidate) => candidate.version === version);
            if (!zip) throw new Error(`Version not found for "${entry.id}": ${version}`);
            if (refuseIncompatible && !publishedBoards.isCompatible(zip.minAppVersion)) {
                throw new Error(`This board version requires Persephone ≥ ${zip.minAppVersion}.`);
            }
        }
        const release = selectExplicitRelease(await this.releasesFor(entry.sourceKey, entry.id), entry.id, version, policy);
        if (gitOnly && !release) throw new Error(`Version not found for "${entry.id}" in source ${entry.sourceKey}: ${version}`);
        await boardInstallRegistry.load();
        const current = boardInstallRegistry.getById(entry.id);
        if (installed ? !sameInstalledBoardEntry(current, installed, { ignoreInstalledAt: true }) : current !== undefined) {
            throw new Error(t("board.gitBoardChangedDuringReconciliation"));
        }
        if (installed) {
            if (release) {
                const target = installed.source ? installed : await this.adoptZipInstall(installed, entry.sourceKey);
                const ok = await boardLifecycle.switchGitBoard(target.root,
                    { kind: "release", version: release.version, expectedCommit: release.commit });
                return ok ? { root: target.root } : { cancelled: "git-switch" };
            }
            // `zip` is set whenever `gitOnly` is false, and a Git-only board without a release already threw above.
            return await this.installZipVersion(installed, zip!, entry.name)
                ? { root: installed.root } : { cancelled: "zip-install" };
        }
        if (release) {
            await fs.mkdir(dir);
            const root = fpJoin(dir, entry.id);
            await installGitBoardRelease({ sourceKey: entry.sourceKey, boardId: entry.id, root, version: release.version,
                expectedCommit: release.commit, tag: release.tag });          // throws gitTargetFolderExists itself
            return { root };
        }
        // Same reason: a fresh install without a release is a non-Git-only (default source) install, so `zip` is set.
        const archive = zip!;
        return { root: await downloadZipBoard({ ...entry, version: archive.version, minAppVersion: archive.minAppVersion,
            archive: archive.archive }, dir) };
    }

    /** Switch an installed ZIP board to a ZIP history version (the worker toasts; a Git install is refused silently). */
    async installZipVersion(installed: InstalledBoardEntry, version: PublishedBoardVersion, name: string): Promise<boolean> {
        if (installed.source) return false;
        return boardLifecycle.installVersion({ root: installed.root, id: installed.id, name, archive: version.archive,
            version: version.version, minAppVersion: version.minAppVersion });
    }

    /** Apply an update target computed by `getBoardUpdateForEntry`. */
    async installUpdateTarget(installed: InstalledBoardEntry, target: BoardOfferTarget,
        zip: { name: string; archive?: PublishedBoardArchive }): Promise<boolean> {
        if (target.kind === "git") return boardLifecycle.switchGitBoard(installed.root, target.ref);
        if (!zip.archive) return false;
        return boardLifecycle.installVersion({ root: installed.root, id: installed.id, name: zip.name, archive: zip.archive,
            version: target.version, minAppVersion: target.minAppVersion });
    }

    /** A ZIP install of the default source becomes a Git install before a Git switch. */
    private async adoptZipInstall(installed: InstalledBoardEntry, sourceKey: string): Promise<InstalledBoardEntry> {
        const result = boardGitCatalog.get(sourceKey)?.result;
        if (!result) throw new Error(t("board.gitCatalogResultUnavailable"));
        if (!boardGitCatalog.isEnabledDefaultSource(sourceKey)) throw new Error(t("board.gitZipInstallCannotAdopt"));
        await adoptDefaultSource(result, { isAdoptable: (key) => boardGitCatalog.confirmEnabledDefaultSource(key) });
        await boardInstallRegistry.load();
        const adopted = boardInstallRegistry.getById(installed.id);
        if (!adopted?.source || !BoardRoot.from(adopted.root).equals(installed.root)) {
            throw new Error(t("board.gitZipInstallCannotAdopt"));
        }
        return adopted;
    }

    /** List the releases, then confirm the source is still enabled. */
    private async releasesFor(sourceKey: string, boardId: string): Promise<BoardReleaseEntry[]> {
        const releases = await api.listGitBoardReleases(sourceKey, boardId);
        if (!await boardGitCatalog.confirmSourceEnabled(sourceKey)) throw new Error(t("board.gitVersionUnavailableInSource"));
        return releases;
    }

    /** The late check before a destructive step: no conflicting install appeared and the source is still enabled. */
    private async recheck(entry: PublishedCatalogEntry): Promise<void> {
        const conflict = await installedBoardConflictMessage(entry.id);
        if (conflict) throw new Error(conflict);
        if (!await boardGitCatalog.confirmSourceEnabled(entry.sourceKey)) throw new Error(t("board.catalogSourceDisabled"));
    }
}

export const boardVersionInstaller = new BoardVersionInstaller();
