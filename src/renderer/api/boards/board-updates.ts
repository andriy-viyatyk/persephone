/**
 * Board update detection + safe-swap orchestration.
 *
 * Derives "a newer COMPATIBLE catalog version than what is installed" from the catalog ×
 * the install registry, and runs the update through BoardLifecycle's open-pages / busy precondition. Kept
 * separate from the toast (BoardEditorModel) and the sidebar (TrustedBoardsList) so the two
 * surfaces agree on what "an update" is and how it is applied.
 */
import { getBoardUpdateForEntry, listBoardUpdatesByRoot } from "./board-update-query";
import type { PublishedBoardInfo } from "../../../ipc/api-param-types";
import { publishedBoards } from "./published-boards";
import { boardInstallRegistry } from "./board-install-registry";
import { boardLifecycle } from "./board-lifecycle";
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
    /** The catalog entry for the latest version (fed to `updateBoard`). */
    entry: PublishedBoardInfo;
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
    const cat = publishedBoards.getCatalog().find((board) => board.id === inst.id);
    return getBoardUpdateForEntry(inst, cat, (min) => publishedBoards.isCompatible(min),
        boardGitCatalog.get(inst.source ?? boardGitCatalog.getDefaultKey() ?? ""));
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
        (sourceKey) => boardGitCatalog.get(sourceKey ?? boardGitCatalog.getDefaultKey() ?? ""),
    ).values()];
}

/** Update to the catalog-latest version through the shared board lifecycle. */
export async function runBoardUpdate(update: BoardUpdate): Promise<boolean> {
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(update.id);
    if (!current || !BoardRoot.from(current.root).equals(update.root)) return false;
    await Promise.all([publishedBoards.load(), boardGitCatalog.load()]);
    const currentCatalogEntry = publishedBoards.getCatalog().find((entry) => entry.id === update.id);
    const recomputed = getBoardUpdateForEntry(current, currentCatalogEntry,
        (min) => publishedBoards.isCompatible(min),
        boardGitCatalog.get(current.source ?? boardGitCatalog.getDefaultKey() ?? ""));
    if (!recomputed || recomputed.latestVersion !== update.latestVersion
        || recomputed.target.kind !== update.target.kind
        || (recomputed.target.kind === "git" && update.target.kind === "git"
            && recomputed.target.release.commit !== update.target.release.commit)) return false;
    if (recomputed.target.kind === "git") return boardLifecycle.switchGitBoard(update.root, recomputed.target.ref);
    return boardLifecycle.installVersion({
        root: update.root,
        id: update.id,
        name: currentCatalogEntry?.name ?? update.entry.name,
        archive: currentCatalogEntry?.archive ?? update.entry.archive,
        version: recomputed.latestVersion,
        minAppVersion: recomputed.target.minAppVersion,
    });
}
