import { BoardRoot } from "../../../shared/board/board-root";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import type { CatalogRefreshState } from "../../../shared/board/catalog-result";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import type { InstalledBoardEntry } from "./board-install-registry";
import type { BoardUpdate } from "./board-updates";

/** Derive an available update from one installed entry and its catalog entry. */
export function getBoardUpdateForEntry(
    installed: InstalledBoardEntry | undefined,
    catalogEntry: PublishedCatalogEntry | undefined,
    isCompatible: (minAppVersion?: string) => boolean,
    sourceState?: CatalogRefreshState,
    sourceEnabled = true,
): BoardUpdate | null {
    if (!installed) return null;
    const installedSource = installed.source;
    const entry = catalogEntry ?? (installedSource ? {
        id: installed.id, version: installed.version, name: installed.id,
        sourceKey: installedSource, sourceDisplayName: installedSource,
    } : undefined);
    if (!entry) return null;
    const offer = selectBoardOffer(entry, sourceState, installed, sourceEnabled);
    if (!offer?.update) return null;
    const target = offer.update;
    if (!isCompatible(target.kind === "git" ? target.release.manifest?.minAppVersion : target.minAppVersion)) return null;
    return {
        root: installed.root,
        id: installed.id,
        installedVersion: installed.version,
        latestVersion: target.kind === "git" ? target.release.version : target.version,
        entry,
        target,
    };
}

/** Build updates keyed by the canonical board-root key, preserving installed iteration order. */
export function listBoardUpdatesByRoot(
    installedEntries: InstalledBoardEntry[],
    catalog: PublishedCatalogEntry[],
    isCompatible: (minAppVersion?: string) => boolean,
    getSourceState: (sourceKey: string | undefined) => CatalogRefreshState | undefined = () => undefined,
    isSourceEnabled: (sourceKey: string | undefined) => boolean = () => true,
    resolveSourceKey: (installed: InstalledBoardEntry) => string | undefined = (installed) => installed.source,
): Map<string, BoardUpdate> {
    const updates = new Map<string, BoardUpdate>();
    for (const installed of installedEntries) {
        const sourceKey = resolveSourceKey(installed);
        const catalogEntry = catalog.find((entry) => entry.id === installed.id && entry.sourceKey === sourceKey);
        const update = getBoardUpdateForEntry(
            installed,
            catalogEntry,
            (minAppVersion) => catalogEntry ? isCompatible(minAppVersion) : false,
            getSourceState(sourceKey),
            isSourceEnabled(sourceKey),
        );
        if (update) updates.set(BoardRoot.from(update.root).key, update);
    }
    return updates;
}
