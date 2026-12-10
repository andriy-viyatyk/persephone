import { t } from "../../../shared/i18n/t";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";
import { boardGitCatalog } from "./board-git-catalog";

// Today's literal in the conflict text when no default source is known; not translated.
const DEFAULT_SOURCE_LABEL = "default";

/** Text for "this board id is already installed from another source". One fallback label for a missing default. */
export function installedIdConflictText(installed: InstalledBoardEntry): string {
    const key = boardGitCatalog.owningSourceKey(installed);
    const source = key ? boardGitCatalog.getSource(key)?.displayName ?? key : DEFAULT_SOURCE_LABEL;
    return t("board.installedIdConflict", { id: installed.id, source });
}

export async function installedBoardConflictMessage(id: string): Promise<string | undefined> {
    await boardInstallRegistry.load();
    // A failed mirror load keeps the last mirrored list, which is what the old IPC-failure branch did.
    await boardGitCatalog.load().catch((): void => undefined);
    const entry = boardInstallRegistry.getById(id);
    return entry ? installedIdConflictText(entry) : undefined;
}
