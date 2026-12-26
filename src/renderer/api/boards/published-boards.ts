/**
 * Renderer-side mirror of the published-boards catalog.
 * Subscribes to main's `ePublishedBoardsUpdated` broadcast and pulls the catalog
 * via `getPublishedBoards`. Compatibility (`minAppVersion` vs the running app) is checked
 * with the shared `compareVersions`.
 *
 * No download / install here — + own that. This model only surfaces catalog data.
 */
import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { PublishedBoardInfo, PublishedBoardsCatalog, PublishedBoardVersions } from "../../../ipc/api-param-types";
import { MainSnapshotMirror } from "../../core/state/MainSnapshotMirror";
import { getBoardCompatibility } from "../../../shared/version-utils";
import { normalizeFileMasks, normalizeFolderMasks, matchesFolderEditorMasks } from "../../../shared/board/board-masks";
import { matchesBoardMasks } from "./board-file-masks";
import { boardInstallRegistry, type InstalledBoardEntry } from "./board-install-registry";
import { listBoardUpdatesByRoot } from "./board-update-query";
import type { BoardUpdate } from "./board-updates";
import { boardUsageGroup, type BoardUsageGroup } from "../../../shared/board/board-manifest-queries";
import { getActiveLocale } from "../../../shared/i18n/active-locale";
import { publishedBoardDisplayText } from "./published-board-display-text";
import { BoardRoot } from "../../../shared/board/board-root";
import { boardGitCatalog } from "./board-git-catalog";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import { projectPublishedCatalog, type PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { isBoardCatalogDiscoverable } from "../../../shared/board/board-retirement";
import { Emitter } from "../../core/state/events";

export interface PublishedBoardEntry {
    board: PublishedCatalogEntry;
    display: ReturnType<typeof publishedBoardDisplayText>;
    usageGroup: BoardUsageGroup;
    installed?: InstalledBoardEntry;
    installedElsewhere?: { sourceKey: string; displayName: string };
    update?: BoardUpdate;
    compatible: boolean;
    selectedVersion: string;
    selectedMinAppVersion?: string;
    selectedTargetCommit?: string;
    detailsKey: string;
}

/** Does an UNINSTALLED catalog board claim this file? Same predicate as a trusted board's
 *  (`matchesBoardMasks`), but over the catalog entry's raw manifest-copied masks — the catalog
 *  carries them unnormalized, so normalize per call (the lists are tiny and the call sites are
 *  filters over a small catalog). */
function matchesCatalogMasks(board: Pick<PublishedBoardInfo, "fileMasks" | "folderMasks">, fileName: string): boolean {
    return matchesBoardMasks(
        fileName,
        normalizeFileMasks(board.fileMasks),
        normalizeFolderMasks(board.folderMasks),
    );
}

/** Normalize copied association fields at every catalog ingress. The direct folder axis stays
 * separate from `folderMasks`, which remains the file predicate's narrowing-only field. */
function normalizeCatalog(catalog: PublishedBoardsCatalog | null): PublishedBoardsCatalog | null {
    if (!catalog) return null;
    return {
        ...catalog,
        boards: catalog.boards.map((board) => {
            const rawFolderEditorPriority = board.folderEditorPriority;
            const folderEditorPriority =
                typeof rawFolderEditorPriority === "number"
                && Number.isFinite(rawFolderEditorPriority)
                && rawFolderEditorPriority > 0
                    ? rawFolderEditorPriority
                    : 0;
            return {
                ...board,
                folderEditorMasks: normalizeFolderMasks(board.folderEditorMasks),
                folderEditorPriority,
            };
        }),
    };
}

class PublishedBoards extends MainSnapshotMirror<PublishedBoardsCatalog | null> {
    /** Running app version, cached at load() so the sync compatibility check needs no await
     *  (and to avoid an import cycle with `app`). */
    private appVersion = "";
    private readonly appVersionReady = new Emitter<void>();

    constructor() { super(null); }

    protected async fetch(): Promise<PublishedBoardsCatalog | null> {
        return (await api.getPublishedBoards()).catalog;
    }

    protected subscribeToMain(): void {
        this.attach(rendererEvents["ePublishedBoardsUpdated"], (catalog) => this.apply(catalog));
    }

    protected override normalize(catalog: PublishedBoardsCatalog | null): PublishedBoardsCatalog | null {
        return normalizeCatalog(catalog);
    }

    /** Re-pulls on every call so main can run its 24-hour catalog check. */
    async load(): Promise<void> {
        if (!this.appVersion) {
            this.appVersion = await api.getAppVersion();
            this.appVersionReady.fire(undefined);
        }
        await Promise.all([boardGitCatalog.load(), boardInstallRegistry.isLoaded() ? undefined : boardInstallRegistry.load()]);
        await this.reload();
    }

    /** A board's full version history (on demand — no caching; the properties view calls this on
     *  open). Returns null on network/parse failure. */
    async getVersions(id: string): Promise<PublishedBoardVersions | null> {
        return api.getBoardVersions(id);
    }

    /** Force a fresh network check (bypasses the 24h gate). */
    async refresh(): Promise<void> {
        await boardGitCatalog.refresh();
        if (boardGitCatalog.getEnabledSources().some((source) => source.isDefault)) {
            const result = await api.getPublishedBoards(true);
            this.apply(result.catalog);
        }
    }

    /** All catalog boards (sync, non-reactive). */
    getCatalog(): PublishedCatalogEntry[] {
        return projectPublishedCatalog(boardGitCatalog.getEnabledSources(),
            (sourceKey) => boardGitCatalog.get(sourceKey), this.snapshot?.boards ?? []);
    }

    /** The catalog entry of an installed board's owning source (sync, non-reactive). */
    entryForInstalled(installed: InstalledBoardEntry | undefined): PublishedCatalogEntry | undefined {
        const sourceKey = boardGitCatalog.owningSourceKey(installed);
        if (!installed || !sourceKey) return undefined;
        return this.getCatalog().find((entry) => entry.id === installed.id && entry.sourceKey === sourceKey);
    }

    resolveEntry(id: string, sourceKey?: string): PublishedCatalogEntry | undefined {
        const installed = boardInstallRegistry.getById(id);
        const selectedSource = installed ? boardGitCatalog.owningSourceKey(installed) : sourceKey;
        const entries = this.getCatalog().filter((entry) => entry.id === id);
        if (selectedSource) return entries.find((entry) => entry.sourceKey === selectedSource);
        return entries.find((entry) => boardGitCatalog.isSourceEnabled(entry.sourceKey));
    }

    /** Catalog-ordered projection joining display, install, update, and grouping state. */
    listEntries(): PublishedBoardEntry[] {
        const catalog = this.discoverableCatalog();
        const installedEntries = boardInstallRegistry.listInstalled();
        const installedById = new Map(installedEntries.map((entry) => [entry.id, entry]));
        const updatesByRoot = listBoardUpdatesByRoot(
            installedEntries,
            catalog,
            (minAppVersion) => this.isCompatible(minAppVersion),
        );
        const locale = getActiveLocale();
        return catalog.map((board) => {
            const display = publishedBoardDisplayText(board, locale);
            const installed = installedById.get(board.id);
            const installedSourceKey = boardGitCatalog.owningSourceKey(installed);
            const isOwningSource = installedSourceKey === board.sourceKey;
            const installedForSource = isOwningSource ? installed : undefined;
            const installedSource = installedSourceKey ? boardGitCatalog.getSource(installedSourceKey) : undefined;
            const installedElsewhere = installed && !isOwningSource
                ? { sourceKey: installedSourceKey ?? "", displayName: installedSource?.displayName ?? installedSourceKey ?? "" }
                : undefined;
            const source = boardGitCatalog.getSource(board.sourceKey);
            const offer = selectBoardOffer(board, boardGitCatalog.get(board.sourceKey), installedForSource,
                source?.enabled ?? false);
            const update = installedForSource ? updatesByRoot.get(BoardRoot.from(installedForSource.root).key) : undefined;
            const selectedVersion = offer?.selectedVersion ?? board.version;
            const selectedMinAppVersion = offer ? offer.minAppVersion : board.minAppVersion;
            const selectedTargetCommit = offer?.target.kind === "git" ? offer.target.release.commit : undefined;
            const compatible = this.isCompatible(selectedMinAppVersion);
            const usageGroup = boardUsageGroup({
                fileMasks: normalizeFileMasks(board.fileMasks),
                standalone: board.standalone,
            });
            const detailsKey = JSON.stringify([
                board.id,
                display.name,
                selectedVersion,
                board.archive?.size ?? null,
                display.description ?? null,
                board.fileMasks ? [...board.fileMasks] : null,
                selectedMinAppVersion ?? null,
                installedForSource?.id ?? null,
                installedForSource?.root ?? null,
                installedForSource?.version ?? null,
                installedForSource?.source ?? null,
                installedForSource?.tag ?? null,
                installedForSource?.branch ?? null,
                installedForSource?.commit ?? null,
                update?.latestVersion ?? null,
                update?.target.kind === "git" ? update.target.release.commit : null,
                selectedTargetCommit ?? null,
                board.sourceKey,
                board.sourceDisplayName,
                board.archive?.url ?? null,
                board.screenshotUrl ?? null,
                board.archive?.size ?? null,
                boardGitCatalog.getEnabledSources().length,
                installedElsewhere?.sourceKey ?? null,
                installedElsewhere?.displayName ?? null,
            ]);
            return { board, display, usageGroup, installed: installedForSource, installedElsewhere, update, compatible, selectedVersion,
                selectedMinAppVersion, selectedTargetCommit, detailsKey };
        });
    }

    subscribeCatalog(listener: () => void): () => void {
        const unsubscribeSnapshot = this.state.subscribe(listener);
        const unsubscribeSources = boardGitCatalog.subscribe(listener);
        const unsubscribeInstalls = boardInstallRegistry.subscribeInstalled(listener);
        const unsubscribeVersion = this.appVersionReady.event(listener);
        return () => { unsubscribeSnapshot(); unsubscribeSources(); unsubscribeInstalls(); unsubscribeVersion(); };
    }

    /**
     * Whether a board version is compatible with the running app. `compareVersions(app,
     * min)` returns 1 when `min > app` (incompatible); compatible ⟺ result <= 0.
     */
    isCompatible(minAppVersion?: string): boolean {
        if (!minAppVersion) return true;
        if (!this.appVersion) return true; // not yet loaded — don't hide boards
        return getBoardCompatibility(
            { minAppVersion },
            { appVersion: this.appVersion },
        ).compatible;
    }

    /** Compatible catalog boards whose masks match the given file name (sync, non-reactive).
     *  Used by model code (e.g. the Board Info editor) that computes matches directly. */
    catalogBoardsForFile(fileName: string): PublishedCatalogEntry[] {
        return this.discoverableCatalog().filter((board) => {
            if (!this.isBoardCompatible(board)) return false;
            return matchesCatalogMasks(board, fileName);
        });
    }

    subscribeCatalogBoardsForFile(
        fileName: string,
        listener: () => void,
    ): () => void {
        return this.subscribeCatalog(listener);
    }

    /** Compatible catalog boards whose direct folder masks match the given absolute folder. */
    catalogBoardsForFolder(folderPath: string): PublishedCatalogEntry[] {
        return this.discoverableCatalog().filter((board) => this.isBoardCompatible(board)
            && matchesFolderEditorMasks(folderPath, board.folderEditorMasks ?? []));
    }

    subscribeCatalogBoardsForFolder(
        folderPath: string,
        listener: () => void,
    ): () => void {
        return this.subscribeCatalog(listener);
    }

    private isBoardCompatible(board: PublishedCatalogEntry): boolean {
        const installed = boardInstallRegistry.getById(board.id);
        const matchingInstalled = boardGitCatalog.owningSourceKey(installed) === board.sourceKey ? installed : undefined;
        const source = boardGitCatalog.getSource(board.sourceKey);
        const offer = selectBoardOffer(board, boardGitCatalog.get(board.sourceKey), matchingInstalled,
            source?.enabled ?? false);
        return this.isCompatible(offer ? offer.minAppVersion : board.minAppVersion);
    }

    /** Catalog entries still advertised to this app version (retired boards removed). */
    discoverableCatalog(): PublishedCatalogEntry[] {
        return this.getCatalog().filter((board) => isBoardCatalogDiscoverable(board.retiredInAppVersion, this.appVersion));
    }

    isDiscoverable(board: PublishedCatalogEntry): boolean {
        return isBoardCatalogDiscoverable(board.retiredInAppVersion, this.appVersion);
    }
}

export const publishedBoards = new PublishedBoards();
