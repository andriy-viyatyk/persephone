import { api } from "../../../ipc/renderer/api";
import { t } from "../../../shared/i18n/t";
import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import { boardInstallRegistry } from "./board-install-registry";
import { boardGitCatalog } from "./board-git-catalog";

export async function installedBoardConflictMessage(id: string): Promise<string | undefined> {
    await boardInstallRegistry.load();
    let sources: BoardCatalogSourceEntry[];
    try { sources = await api.listBoardCatalogSources(); }
    catch {
        const entry = boardInstallRegistry.getById(id);
        if (!entry) return undefined;
        const sourceKey = entry.source ?? boardGitCatalog.getDefaultKey() ?? "default";
        return t("board.installedIdConflict", { id, source: boardGitCatalog.getSource(sourceKey)?.displayName ?? sourceKey });
    }
    const defaultKey = sources.find((source) => source.isDefault)?.key;
    const conflict = boardInstallRegistry.getConflict(id, defaultKey, sources);
    if (!conflict) return undefined;
    const sourceName = conflict.source?.displayName ?? conflict.sourceKey;
    return t("board.installedIdConflict", { id, source: sourceName });
}
