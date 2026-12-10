/**
 * Board update detection + safe-swap orchestration.
 *
 * Derives "a newer COMPATIBLE catalog version than what is installed" from the catalog ×
 * the install registry, and runs the update through BoardLifecycle's open-pages / busy precondition. Kept
 * separate from the toast (BoardEditorModel) and the sidebar (TrustedBoardsList) so the two
 * surfaces agree on what "an update" is and how it is applied.
 */
import { getBoardUpdateForEntry, listBoardUpdatesByRoot } from "./board-update-query";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { publishedBoards } from "./published-boards";
import { boardInstallRegistry } from "./board-install-registry";
import { boardVersionInstaller } from "./board-version-install";
import { boardGitCatalog } from "./board-git-catalog";
import { BoardRoot } from "../../../shared/board/board-root";
import type { BoardOfferTarget } from "../../../shared/board/board-offer";

export interface BoardUpdate {
    /** Installed root (the board folder), original case. */
    root: string;
    /** Catalog board id. */
    id: string;
    installedVersion: string;
    latestVersion: string;
    /** The catalog entry for the latest version (its name and archive feed the ZIP update in `runBoardUpdate`). */
    entry: PublishedCatalogEntry;
    target: BoardOfferTarget;
}

/**
 * Compute an update for one installed root (sync, non-reactive). Null when: the root is not
 * a catalog install, the catalog has no such id, the latest version is incompatible with the
 * running app, or the installed version is already current-or-newer.
 */
export function getBoardUpdate(root: string): BoardUpdate | null {
    const inst = boardInstallRegistry.getByRoot(root);
    if (!inst) return null;
    const sourceKey = boardGitCatalog.owningSourceKey(inst);
    const cat = publishedBoards.entryForInstalled(inst);
    return getBoardUpdateForEntry(inst, cat, (min) => publishedBoards.isCompatible(min),
        sourceKey ? boardGitCatalog.get(sourceKey) : undefined, boardGitCatalog.isSourceEnabled(sourceKey));
}

/**
 * All available updates (sync, non-reactive) — the script-call counterpart of `useBoardUpdates`
 * (a hook can't run in an `app.boards` call). Requires the catalog + install registry already
 * loaded (callers await `publishedBoards.load()` / `boardInstallRegistry.load()` first). Reuses
 * the shared update query so this and the reactive surface can't drift.
 */
export function listBoardUpdates(): BoardUpdate[] {
    return [...listBoardUpdatesByRoot(
        boardInstallRegistry.listInstalled(),
        publishedBoards.getCatalog(),
        (minAppVersion) => publishedBoards.isCompatible(minAppVersion),
    ).values()];
}

/** Update to the catalog-latest version through the shared board lifecycle. */
export async function runBoardUpdate(update: BoardUpdate): Promise<boolean> {
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(update.id);
    if (!current || !BoardRoot.from(current.root).equals(update.root)) return false;
    await Promise.all([publishedBoards.load(), boardGitCatalog.load()]);
    const sourceKey = boardGitCatalog.owningSourceKey(current);
    const currentCatalogEntry = publishedBoards.entryForInstalled(current);
    const recomputed = getBoardUpdateForEntry(current, currentCatalogEntry,
        (min) => publishedBoards.isCompatible(min),
        sourceKey ? boardGitCatalog.get(sourceKey) : undefined, boardGitCatalog.isSourceEnabled(sourceKey));
    if (!recomputed || recomputed.latestVersion !== update.latestVersion
        || recomputed.target.kind !== update.target.kind
        || (recomputed.target.kind === "git" && update.target.kind === "git"
            && recomputed.target.release.commit !== update.target.release.commit)) return false;
    return boardVersionInstaller.installUpdateTarget({ ...current, root: update.root }, recomputed.target, {
        name: currentCatalogEntry?.name ?? update.entry.name,
        archive: currentCatalogEntry?.archive ?? update.entry.archive,
    });
}
