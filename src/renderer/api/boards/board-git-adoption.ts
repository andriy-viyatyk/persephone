import { api } from "../../../ipc/renderer/api";
import type { CatalogRefreshResult } from "../../../shared/board/catalog-result";
import { BoardRoot } from "../../../shared/board/board-root";
import { errMessage } from "../../../shared/utils";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";

export async function adoptDefaultSource(result: CatalogRefreshResult, loadRegistry = true): Promise<void> {
    if (!await isEnabledSource(result.sourceKey)) return;
    if (loadRegistry && !boardInstallRegistry.isLoaded()) await boardInstallRegistry.load();
    const boardIds = new Set(result.boards.map((board) => board.id));
    const candidates = boardInstallRegistry.listInstalled().filter((entry) => !entry.source && boardIds.has(entry.id));
    for (const candidate of candidates) {
        if (!await isEnabledSource(result.sourceKey)) return;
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
        if (!sameZipEntry(current, candidate)) {
            if (sameAdoptedEntry(current, candidate, result.sourceKey, adopted.tag, adopted.commit, adopted.treeHash)) continue;
            continue;
        }
        if (!await isEnabledSource(result.sourceKey)) return;
        await boardInstallRegistry.recordUpdate({ ...candidate, source: result.sourceKey, tag: adopted.tag,
            commit: adopted.commit, treeHash: adopted.treeHash }, candidate);
    }
}

async function isEnabledSource(sourceKey: string): Promise<boolean> {
    const sources = await api.listBoardCatalogSources();
    return sources.some((source) => source.key === sourceKey && source.enabled && source.isDefault);
}

function sameZipEntry(current: InstalledBoardEntry | undefined, expected: InstalledBoardEntry): boolean {
    return !!current && current.id === expected.id && BoardRoot.from(current.root).equals(expected.root)
        && current.version === expected.version && !current.source && !current.tag && !current.branch
        && !current.commit && !current.treeHash;
}

function sameAdoptedEntry(current: InstalledBoardEntry | undefined, expected: InstalledBoardEntry,
    source: string, tag: string, commit: string, treeHash: string): boolean {
    return !!current && current.id === expected.id && BoardRoot.from(current.root).equals(expected.root)
        && current.version === expected.version && current.source === source && current.tag === tag
        && current.commit === commit && current.treeHash === treeHash;
}
