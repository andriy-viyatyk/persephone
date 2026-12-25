import { api } from "../../../ipc/renderer/api";
import type { CatalogRefreshResult } from "../../../shared/board/catalog-result";
import { errMessage } from "../../../shared/utils";
import { boardInstallRegistry, sameInstalledBoardEntry } from "./board-install-registry";

export interface AdoptDefaultSourceOptions {
    loadRegistry?: boolean;
    /** Fresh check that the source is still the enabled default one (the caller owns the source list). */
    isAdoptable: (sourceKey: string) => Promise<boolean>;
}

export async function adoptDefaultSource(result: CatalogRefreshResult, options: AdoptDefaultSourceOptions): Promise<void> {
    const { loadRegistry = true, isAdoptable } = options;
    if (!await isAdoptable(result.sourceKey)) return;
    if (loadRegistry && !boardInstallRegistry.isLoaded()) await boardInstallRegistry.load();
    const boardIds = new Set(result.boards.map((board) => board.id));
    const candidates = boardInstallRegistry.listInstalled().filter((entry) => !entry.source && boardIds.has(entry.id));
    for (const candidate of candidates) {
        if (!await isAdoptable(result.sourceKey)) return;
        let adopted: Awaited<ReturnType<typeof api.adoptGitBoard>>;
        try {
            adopted = await api.adoptGitBoard({ sourceKey: result.sourceKey, boardId: candidate.id,
                root: candidate.root, version: candidate.version });
        } catch (error) {
            // One board that cannot be adopted (folder unreadable, objects missing) must not stop the others.
            console.warn(`Could not adopt board "${candidate.id}" as a git board: ${errMessage(error)}`);
            continue;
        }
        if (adopted.kind !== "adopted") continue;
        await boardInstallRegistry.load();
        const current = boardInstallRegistry.getById(candidate.id);
        if (!sameInstalledBoardEntry(current, candidate, { ignoreInstalledAt: true })) continue;
        if (!await isAdoptable(result.sourceKey)) return;
        await boardInstallRegistry.recordUpdate({ ...candidate, source: result.sourceKey, tag: adopted.tag,
            commit: adopted.commit, treeHash: adopted.treeHash, path: adopted.path,
            origin: candidate.origin ?? "installed" }, candidate);
    }
}
