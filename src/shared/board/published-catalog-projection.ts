import type { PublishedBoardArchive, PublishedBoardInfo } from "../../ipc/api-param-types";
import type { BoardCatalogSourceEntry } from "./board-checkout";
import type { CatalogRefreshState } from "./catalog-result";
import { normalizeFileMasks, normalizeFolderMasks, normalizeFolderEditorMasks } from "./board-masks";
import { isValidCatalogRelease } from "./board-offer";

export interface PublishedCatalogEntry extends Omit<PublishedBoardInfo, "archive"> {
    sourceKey: string;
    sourceDisplayName: string;
    archive?: PublishedBoardArchive;
    /** Set on entries of the default ZIP catalog; `selectBoardOffer` offers ZIP installs and
     *  ZIP updates only for these. */
    isDefault?: true;
}

/** A collision-safe stable key for one board as advertised by one catalog. */
export function publishedBoardIdentity(sourceKey: string, id: string): string {
    return JSON.stringify([sourceKey, id]);
}

/** Project the enabled sources into the renderer's display catalog without changing the IPC contract. */
export function projectPublishedCatalog(
    sources: readonly BoardCatalogSourceEntry[],
    resultFor: (sourceKey: string) => CatalogRefreshState | undefined,
    defaultCatalog: readonly PublishedBoardInfo[],
): PublishedCatalogEntry[] {
    const entries: PublishedCatalogEntry[] = [];
    for (const source of sources) {
        if (!source.enabled) continue;
        if (source.isDefault) {
            for (const board of defaultCatalog) {
                entries.push({ ...board, sourceKey: source.key, sourceDisplayName: source.displayName, isDefault: true });
            }
            continue;
        }
        const result = resultFor(source.key)?.result;
        for (const board of result?.boards ?? []) {
            const releases = board.releases.filter(isValidCatalogRelease);
            const release = releases.find((candidate) => candidate.version === board.newestStable);
            const manifest = release?.manifest;
            if (!release || !manifest) continue;
            entries.push({
                id: board.id,
                version: release.version,
                name: manifest.name?.trim() || board.id,
                ...(manifest.description !== undefined ? { description: manifest.description } : {}),
                ...(manifest.retiredInAppVersion ? { retiredInAppVersion: manifest.retiredInAppVersion } : {}),
                fileMasks: normalizeFileMasks(manifest.fileMasks),
                folderMasks: normalizeFolderMasks(manifest.folderMasks),
                folderEditorMasks: normalizeFolderEditorMasks(manifest.folderEditorMasks),
                folderEditorPriority: manifest.folderEditorPriority ?? 0,
                editorName: manifest.editorName,
                editorKind: manifest.editorKind,
                standalone: manifest.standalone,
                minAppVersion: manifest.minAppVersion,
                sourceKey: source.key,
                sourceDisplayName: source.displayName,
            });
        }
    }
    return entries;
}
