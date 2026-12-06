import { BoardRoot } from "../../../shared/board/board-root";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import type { CatalogRefreshState } from "../../../shared/board/catalog-result";
import type { PublishedBoardInfo } from "../../../ipc/api-param-types";
import type { InstalledBoardEntry } from "./board-install-registry";
import type { BoardUpdate } from "./board-updates";

/** Derive an available update from one installed entry and its catalog entry. */
export function getBoardUpdateForEntry(
    installed: InstalledBoardEntry | undefined,
    catalogEntry: PublishedBoardInfo | undefined,
    isCompatible: (minAppVersion?: string) => boolean,
    sourceState?: CatalogRefreshState,
): BoardUpdate | null {
    if (!installed || !catalogEntry) return null;
    const offer = selectBoardOffer(catalogEntry, sourceState, installed);
    if (!offer?.update) return null;
    const target = offer.update;
    if (!isCompatible(target.kind === "git" ? target.release.manifest?.minAppVersion : target.minAppVersion)) return null;
    return {
        root: installed.root,
        id: installed.id,
        installedVersion: installed.version,
        latestVersion: target.kind === "git" ? target.release.version : target.version,
        entry: catalogEntry,
        target,
    };
}

/** Build updates keyed by the canonical board-root key, preserving installed iteration order. */
export function listBoardUpdatesByRoot(
    installedEntries: InstalledBoardEntry[],
    catalog: PublishedBoardInfo[],
    isCompatible: (minAppVersion?: string) => boolean,
    getSourceState: (sourceKey: string | undefined) => CatalogRefreshState | undefined = () => undefined,
): Map<string, BoardUpdate> {
    const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));
    const updates = new Map<string, BoardUpdate>();
    for (const installed of installedEntries) {
        const catalogEntry = catalogById.get(installed.id);
        const update = getBoardUpdateForEntry(
            installed,
            catalogEntry,
            (minAppVersion) => catalogEntry ? isCompatible(minAppVersion) : false,
            getSourceState(installed.source),
        );
        if (update) updates.set(BoardRoot.from(update.root).key, update);
    }
    return updates;
}
