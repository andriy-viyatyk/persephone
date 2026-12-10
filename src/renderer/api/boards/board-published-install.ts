import { api } from "../../../ipc/renderer/api";
import type { PublishedBoardArchive, PublishedBoardVersion } from "../../../ipc/api-param-types";
import { BoardRoot } from "../../../shared/board/board-root";
import { fpJoin } from "../../core/utils/file-path";
import { fs } from "../fs";
import { boardGitCatalog } from "./board-git-catalog";
import { adoptDefaultSource } from "./board-git-adoption";
import { installGitBoardRelease } from "./board-git-install";
import { boardInstallRegistry } from "./board-install-registry";
import { boardLifecycle } from "./board-lifecycle";
import { t } from "../../../shared/i18n/t";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { parseCatalogReleaseTag } from "../../../shared/board/catalog-release";
import { isGitObjectId } from "../../../shared/git-object-id";
import { parseStrictSemVer } from "../../../shared/version-utils";
import type { BoardReleaseEntry } from "../../../shared/board/board-checkout";
import { installedBoardConflictMessage } from "./installed-board-conflict";

/** Install an explicit published version, preferring a matching Git release when available. */
export async function downloadPublishedVersion(
    entry: PublishedCatalogEntry,
    targetParent: string,
    version: string,
): Promise<{ handled: false } | { handled: true; root: string }> {
    const root = fpJoin(targetParent, entry.id);
    await boardInstallRegistry.load();
    const installed = boardInstallRegistry.getById(entry.id);
    const conflict = await installedBoardConflictMessage(entry.id);
    const sourceRecords = await api.listBoardCatalogSources();
    const defaultKey = sourceRecords.find((source) => source.isDefault)?.key;
    if (installed && (installed.source ?? defaultKey) !== entry.sourceKey) {
        throw new Error(conflict ?? t("board.gitVersionUnavailableInSource"));
    }
    await boardGitCatalog.load();
    const source = boardGitCatalog.getSource(entry.sourceKey);
    if (!source?.enabled) throw new Error(t("board.gitVersionUnavailableInSource"));
    const sourceKey = installed?.source ?? entry.sourceKey;
    const releases = await api.listGitBoardReleases(sourceKey, entry.id);
    const currentSources = await api.listBoardCatalogSources();
    if (!currentSources.some((candidate) => candidate.key === sourceKey && candidate.enabled)) {
        throw new Error(t("board.gitVersionUnavailableInSource"));
    }
    const release = releases.find((candidate) => candidate.version === version);
    const sourceResult = boardGitCatalog.get(sourceKey)?.result;
    if (!isValidExplicitRelease(release, entry.id, version)) {
        if (installed?.source) throw new Error(t("board.gitVersionUnavailableInSource"));
        if (installed) {
            if (!source.isDefault || !entry.archive) throw new Error(t("board.gitVersionUnavailableInSource"));
            const ok = await boardLifecycle.installVersion({ root: installed.root, id: entry.id, name: entry.name,
                archive: entry.archive, version, minAppVersion: entry.minAppVersion });
            if (!ok) throw new Error(t("board.gitInstallCancelledOrFailed"));
            return { handled: true, root: installed.root };
        }
        if (!source.isDefault) throw new Error(t("board.gitVersionUnavailableInSource"));
        return { handled: false };
    }

    if (installed?.source) {
        const succeeded = await boardLifecycle.switchGitBoard(installed.root, {
            kind: "release", version: release.version, expectedCommit: release.commit,
        });
        if (!succeeded) throw new Error(t("board.gitSwitchCancelledOrFailed"));
        return { handled: true, root: installed.root };
    }
    if (installed) {
        if (!source.isDefault || !sourceResult) throw new Error(t("board.gitZipInstallCannotAdopt"));
        await adoptDefaultSource(sourceResult);
        await boardInstallRegistry.load();
        const adopted = boardInstallRegistry.getById(entry.id);
        if (!adopted?.source || !BoardRoot.from(adopted.root).equals(installed.root)) {
            throw new Error(t("board.gitZipInstallCannotAdopt"));
        }
        const succeeded = await boardLifecycle.switchGitBoard(adopted.root, {
            kind: "release", version: release.version, expectedCommit: release.commit,
        });
        if (!succeeded) throw new Error(t("board.gitSwitchCancelledOrFailed"));
        return { handled: true, root: adopted.root };
    }
    if (await fs.exists(root)) throw new Error(t("board.gitTargetFolderExists", { path: root }));
    await installGitBoardRelease({ sourceKey, boardId: entry.id, root, version: release.version,
        expectedCommit: release.commit, tag: release.tag });
    return { handled: true, root };
}

/** Install an explicit version on an existing board through the shared lifecycle. */
export async function installPublishedVersion(args: {
    id: string;
    name: string;
    version: PublishedBoardVersion;
    archive: PublishedBoardArchive;
    minAppVersion?: string;
}): Promise<boolean> {
    await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
    const installed = boardInstallRegistry.getById(args.id);
    if (!installed) return false;
    const sourceKey = installed.source ?? boardGitCatalog.getDefaultKey();
    if (!sourceKey || !boardGitCatalog.getSource(sourceKey)?.enabled) throw new Error(t("board.gitVersionUnavailableInSource"));
    const releases = await api.listGitBoardReleases(sourceKey, args.id);
    const currentSources = await api.listBoardCatalogSources();
    if (!currentSources.some((candidate) => candidate.key === sourceKey && candidate.enabled)) {
        throw new Error(t("board.gitVersionUnavailableInSource"));
    }
    await boardInstallRegistry.load();
    const currentEntry = boardInstallRegistry.getById(args.id);
    if (!currentEntry || !BoardRoot.from(currentEntry.root).equals(installed.root)
        || currentEntry.source !== installed.source) throw new Error(t("board.gitBoardChangedDuringReconciliation"));
    const remoteRelease = releases.find((candidate) => candidate.version === args.version.version);
    const release = isValidExplicitRelease(remoteRelease, args.id, args.version.version) ? remoteRelease : undefined;
    if (installed.source && !release) throw new Error(t("board.gitVersionUnavailableInSource"));
    if (release && sourceKey) {
        if (!installed.source) {
            const result = boardGitCatalog.get(sourceKey)?.result;
            if (!result) throw new Error(t("board.gitCatalogResultUnavailable"));
            await adoptDefaultSource(result);
            await boardInstallRegistry.load();
            const adopted = boardInstallRegistry.getById(args.id);
            if (!adopted?.source || !BoardRoot.from(adopted.root).equals(installed.root)) {
                throw new Error(t("board.gitZipInstallCannotAdopt"));
            }
        }
        return boardLifecycle.switchGitBoard(installed.root, {
            kind: "release", version: release.version, expectedCommit: release.commit,
        });
    }
    return boardLifecycle.installVersion({
        root: installed.root, id: args.id, name: args.name, archive: args.archive,
        version: args.version.version, minAppVersion: args.minAppVersion,
    });
}

function isValidExplicitRelease(
    release: BoardReleaseEntry | undefined,
    boardId: string,
    version: string,
): release is BoardReleaseEntry {
    return !!release && release.version === version && !release.error
        && !!parseStrictSemVer(release.version)
        && parseCatalogReleaseTag(release.tag, [boardId])?.version === version
        && isGitObjectId(release.commit);
}
