import { api } from "../../../ipc/renderer/api";
import type { PublishedBoardArchive, PublishedBoardInfo, PublishedBoardVersion } from "../../../ipc/api-param-types";
import { BoardRoot } from "../../../shared/board/board-root";
import { fpJoin } from "../../core/utils/file-path";
import { fs } from "../fs";
import { boardGitCatalog } from "./board-git-catalog";
import { adoptDefaultSource } from "./board-git-adoption";
import { installGitBoardRelease } from "./board-git-install";
import { boardInstallRegistry } from "./board-install-registry";
import { boardLifecycle } from "./board-lifecycle";
import { t } from "../../../shared/i18n/t";

/** Install an explicit published version, preferring a matching Git release when available. */
export async function downloadPublishedVersion(
    entry: PublishedBoardInfo,
    targetParent: string,
    version: string,
): Promise<{ handled: false } | { handled: true; root: string }> {
    const sourceKey = boardGitCatalog.getDefaultKey();
    const releases = await api.listGitBoardReleases(sourceKey, entry.id);
    const release = releases.find((candidate) => candidate.version === version);
    const sourceResult = sourceKey ? boardGitCatalog.get(sourceKey)?.result : undefined;
    const listedRelease = sourceResult?.boards.find((board) => board.id === entry.id)?.releases
        .find((candidate) => candidate.version === version);
    if (!release || !sourceKey || !sourceResult || !listedRelease) return { handled: false };

    const root = fpJoin(targetParent, entry.id);
    await boardInstallRegistry.load();
    let installed = boardInstallRegistry.getByRoot(root);
    if (installed && !installed.source) {
        const result = boardGitCatalog.get(sourceKey)?.result;
        if (result) {
            await adoptDefaultSource(result);
            await boardInstallRegistry.load();
            installed = boardInstallRegistry.getByRoot(root);
        }
    }
    if (installed?.source) {
        const succeeded = await boardLifecycle.switchGitBoard(root, {
            kind: "release", version: release.version, expectedCommit: release.commit,
        });
        if (!succeeded) throw new Error(t("board.gitSwitchCancelledOrFailed"));
        return { handled: true, root };
    }
    if (installed) throw new Error(t("board.gitZipInstallCannotAdopt"));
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
    await boardInstallRegistry.load();
    const installed = boardInstallRegistry.getById(args.id);
    if (!installed) return false;
    const sourceKey = installed.source ?? boardGitCatalog.getDefaultKey();
    const releases = await api.listGitBoardReleases(sourceKey, args.id);
    const sourceResult = sourceKey ? boardGitCatalog.get(sourceKey)?.result : undefined;
    const release = releases.find((candidate) => candidate.version === args.version.version
        && (installed.source || sourceResult?.boards.find((board) => board.id === args.id)?.releases
            .some((listed) => listed.version === candidate.version)));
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
