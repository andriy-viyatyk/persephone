import type { TimeoutExemptions } from "../timeout-exemptions";
import type { BoardFrameSessionId, BoardFrameTab, BoardOwnerId, PageId } from "../../shared/board/board-ids";
import type {
    BoardArchiveDownloadRequest,
    PublishedBoardsCatalog,
    PublishedBoardsResult,
    PublishedBoardVersions,
} from "../api-param-types";
import type { BoardHostText, BoardI18nContext, BoardThemePalette, BoardTokenVars } from "../board-bridge/boot";
import type { BoardNotifyMsg } from "../board-bridge/port-protocol";
import type { NormalizedBoardPermissions } from "../../shared/board/board-permissions";
import type { EventObject } from "./event-object";
import type { BoardAdoptionResult, BoardBranchEntry, BoardCheckoutRef, BoardCheckoutStatus, BoardCommitEntry, BoardReleaseEntry } from "../../shared/board/board-checkout";
import type { CatalogRefreshState } from "../../shared/board/catalog-result";
import type { OnDemandCatalogKind, OnDemandCatalogSourceResult } from "../../shared/catalog/catalog-result";
import type { AddCatalogSourceResult, CatalogSourceEntry, CatalogSourceInput } from "../../shared/catalog/catalog-source";
import type { CatalogCheckoutStatus } from "../../shared/catalog/catalog-checkout";
import type { CatalogInstallRecord, CatalogInstallSnapshot, CatalogItemKey, CatalogReleaseRef } from "../../shared/catalog/catalog-install";
import type { CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseRequest, CatalogKindReleaseResult, CatalogPublishFile, CatalogReleaseReview } from "../../shared/catalog/catalog-publish";
import type { ListBoardPublishFilesRequest, PublishGitBoardRequest, PublishGitBoardResult, SetGitIdentityRequest, BoardPublishFile,
    ListBoardPushFilesRequest, BoardPushRequest, BoardPushResult, BoardReleaseRequest, BoardReleaseResult } from "../../shared/board/board-publish";

/** `path`: the catalog path kept in the install record, so a board that left the catalog still works. */
export interface GitBoardRequest { sourceKey: string; boardId: string; root: string; path?: string; }
export interface GitBoardRecordedRequest extends GitBoardRequest { commit: string; treeHash: string; }

export interface BoardsApi {
    registerBoard: (
        boardRoot: string,
        theme: BoardThemePalette,
        tokens: BoardTokenVars,
        i18n: BoardI18nContext,
        hostText: BoardHostText,
    ) => Promise<string>;
    setHtmlPreview: (id: string, html: string, resourceRoot?: string) => Promise<void>;
    clearHtmlPreview: (id: string) => Promise<void>;
    appendBoardLog: (boardRoot: string, level: BoardLogLevel, message: string) => Promise<void>;
    getBoardLogPath: (boardRoot: string) => Promise<string>;
    getBoardStorageKey: (boardRoot: string) => Promise<string>;
    unregisterBoard: (host: string) => Promise<void>;
    updateBoardTheme: (theme: BoardThemePalette) => Promise<void>;
    requestBoardPort: (
        frameSessionId: BoardFrameSessionId,
        host: string,
        ownerId: BoardOwnerId,
        hostedPath: string | null,
        token: string,
    ) => Promise<void>;
    updateBoardHostedPath: (frameSessionId: BoardFrameSessionId, token: string, hostedPath: string | null) => Promise<boolean>;
    disposeBoardPort: (frameSessionId: BoardFrameSessionId) => Promise<void>;
    setBoardBusy: (ownerId: BoardOwnerId, busy: boolean) => Promise<void>;
    isBoardOwnerBusy: (ownerId: BoardOwnerId) => Promise<boolean>;
    setBoardCallTimeout: (timeoutMs: number) => Promise<void>;
    reapBoardOwner: (ownerId: BoardOwnerId) => Promise<void>;
    registerBoardFrame: (
        ownerId: BoardOwnerId,
        boardHost: string,
        frameSessionId?: BoardFrameSessionId,
        tab?: BoardFrameTab,
        title?: string,
        pageId?: PageId,
    ) => Promise<void>;
    unregisterBoardFrame: (ownerId: BoardOwnerId, tab?: BoardFrameTab, frameSessionId?: BoardFrameSessionId) => Promise<void>;
    getPublishedBoards: (force?: boolean) => Promise<PublishedBoardsResult>;
    getBoardVersions: (id: string) => Promise<PublishedBoardVersions | null>;
    downloadBoardArchive: (req: BoardArchiveDownloadRequest) => Promise<string>;
    cancelBoardDownload: (installId: string) => Promise<void>;
    setBoardTrust: (
        boardRoot: string,
        trusted: boolean,
        expectedPermissions?: NormalizedBoardPermissions,
        expectedUses?: import("../../shared/board/board-service-declarations").BoardServiceUseDeclaration[],
        acceptedFileAccess?: import("../board-snapshot-channels").BoardFileAccessGrants,
    ) => Promise<string[]>;
    moveBoardTrust: (fromRoot: string, toRoot: string) => Promise<string[]>;
    getBoardSnapshot: () => Promise<import("../board-snapshot-channels").BoardSnapshot>;
    getBoardServiceProviders: (interfaceId: string) => Promise<
        import("../board-bridge/port-protocol").BoardServiceProvider[]
    >;
    revokeBoardFileAccessGrant: (boardRoot: string, kind: "folder" | "file", canonicalPath: string) => Promise<void>;
    grantBoardSourceReads: (boardRoot: string, sourcePaths: string[], contextPaths?: string[]) => Promise<void>;
    getBoardMcpEndpoint: () => Promise<string>;
    authorizeBoardFilePath: (boardRoot: string, requestedPath: string, intent?: "read" | "write") => Promise<string>;
    /** Whether a board may use a start folder or a document link, which may name another computer. Text check in main. */
    boardMayContact: (boardRoot: string, spelling: string, hostedPath?: string) => Promise<boolean>;
    bindBoardSessionSource: (handle: string, boardRoot: string) => Promise<string>;
    setDisabledBundledBoards: (ids: string[]) => Promise<void>;
    /** `operationId` names the call for `cancelCatalogOperation`. */
    installGitBoard: (request: GitBoardRequest & { ref: BoardCheckoutRef; operationId?: string }) => Promise<{ commit: string; treeHash: string; version: string; path: string }>;
    /** The checkout of an install of `ref` that ended before its record was written; undefined for any other folder. */
    findUnrecordedGitBoard: (request: GitBoardRequest & { ref: BoardCheckoutRef }) => Promise<{ commit: string; treeHash: string; version: string; path: string } | undefined>;
    switchGitBoard: (request: GitBoardRecordedRequest & { ref: BoardCheckoutRef; operationId?: string }) => Promise<{ commit: string; treeHash: string; version: string; path: string }>;
    getGitBoardStatus: (request: GitBoardRecordedRequest) => Promise<BoardCheckoutStatus>;
    discardGitBoardChanges: (request: GitBoardRecordedRequest) => Promise<BoardCheckoutStatus>;
    adoptGitBoard: (request: GitBoardRequest & { version: string }) => Promise<BoardAdoptionResult>;
    dropGitBoardIndex: (request: GitBoardRequest) => Promise<void>;
    listGitBoardReleases: (sourceKey: string | undefined, boardId: string) => Promise<BoardReleaseEntry[]>;
    listGitBoardCommits: (request: GitBoardRequest) => Promise<BoardCommitEntry[]>;
    listGitBoardBranches: (request: GitBoardRequest) => Promise<BoardBranchEntry[]>;
    getBoardCatalogLastResult: (sourceKey?: string) => Promise<CatalogRefreshState>;
    refreshBoardCatalog: (sourceKey?: string) => Promise<CatalogRefreshState>;
    loadOnDemandCatalog: (kind: OnDemandCatalogKind) => Promise<OnDemandCatalogSourceResult[]>;
    /** One enabled repository only. Throws when it cannot be used. */
    loadOnDemandCatalogSource: (kind: OnDemandCatalogKind, sourceKey: string) => Promise<OnDemandCatalogSourceResult>;
    listCatalogInstalls: () => Promise<CatalogInstallSnapshot>;
    installCatalogItem: (request: CatalogItemKey & { sourceKey: string; root: string; ref: CatalogReleaseRef; operationId?: string }) => Promise<CatalogInstallRecord>;
    getCatalogItemStatus: (request: CatalogItemKey) => Promise<CatalogCheckoutStatus>;
    updateCatalogItem: (request: CatalogItemKey & { commit: string; ref: CatalogReleaseRef; operationId?: string }) => Promise<CatalogInstallRecord>;
    /** Cancel an install or update of this window that has not started to change files. */
    cancelCatalogOperation: (operationId: string) => Promise<void>;
    revertCatalogItem: (request: CatalogItemKey & { commit: string }) => Promise<void>;
    uninstallCatalogItem: (request: CatalogItemKey & { commit: string; deleteFolder: boolean }) => Promise<{ revokedRegistration: boolean }>;
    detachCatalogItems: (request: { kind: OnDemandCatalogKind; sourceKey: string; ids: string[] }) => Promise<void>;
    listCatalogSources: () => Promise<CatalogSourceEntry[]>;
    addCatalogSource: (input: CatalogSourceInput) => Promise<AddCatalogSourceResult>;
    setCatalogSourceEnabled: (key: string, enabled: boolean) => Promise<void>;
    moveCatalogSource: (key: string, direction: "up" | "down") => Promise<void>;
    removeCatalogSource: (key: string) => Promise<void>;
    listBoardPublishFiles: (request: ListBoardPublishFilesRequest) => Promise<BoardPublishFile[]>;
    publishGitBoard: (request: PublishGitBoardRequest) => Promise<PublishGitBoardResult>;
    setGitIdentity: (request: SetGitIdentityRequest) => Promise<void>;
    reviewBoardPush: (request: ListBoardPushFilesRequest) => Promise<CatalogReleaseReview>;
    pushGitBoard: (request: BoardPushRequest) => Promise<BoardPushResult>;
    releaseGitBoard: (request: BoardReleaseRequest) => Promise<BoardReleaseResult>;
    listCatalogPublishFiles: (request: CatalogKindPublishRequest) => Promise<CatalogPublishFile[]>;
    publishCatalogItem: (request: CatalogKindPublishRequest) => Promise<CatalogKindPublishResult>;
    reviewCatalogRelease: (request: Pick<CatalogKindReleaseRequest, "kind" | "id" | "commit">) => Promise<CatalogReleaseReview>;
    releaseCatalogItem: (request: CatalogKindReleaseRequest) => Promise<CatalogKindReleaseResult>;
}

export interface BoardsEvents {
    /** `ownerId`: the board editor the toast comes from, when it is one. */
    eBoardNotify: EventObject<BoardNotifyMsg & { ownerId?: string }>;
    ePublishedBoardsUpdated: EventObject<PublishedBoardsCatalog>;
    eBoardInstallProgress: EventObject<{ installId: string; receivedBytes: number; totalBytes: number }>;
    eBoardSnapshotChanged: EventObject<import("../board-snapshot-channels").BoardSnapshot>;
    eBoardCatalogRefreshed: EventObject<{ sourceKey: string }>;
    eCatalogSourcesChanged: EventObject<{}>;
    eCatalogInstallsChanged: EventObject<CatalogInstallSnapshot>;
}

export type BoardLogLevel = "info" | "warn" | "warning" | "error" | "stdout" | "stderr";

export const boardTimeoutExemptions = {
    authorizeBoardFilePath: "Canonicalization, stats, and path checks are not request-bounded.",
    boardMayContact: "Resolving the board's own folder is not request-bounded.",
    getBoardVersions: "Remote catalog fetch has no request-level bound.",
    setBoardTrust: "Trust queue, persistence, rebuild, and notification are not request-bounded.",
    moveBoardTrust: "Trust queue, persistence, rebuild, and notification are not request-bounded.",
    downloadBoardArchive: "Archive streams and hashes until completion or cancellation.",
    getPublishedBoards: "Remote catalog fetch has no request-level bound.",
    grantBoardSourceReads: "Canonicalization, stats, and per-path checks are not request-bounded.",
    getBoardSnapshot: "Snapshot refresh reads manifests from disk.",
    installGitBoard: "Git checkout can include repository work and blob materialization.",
    findUnrecordedGitBoard: "Queued check of a checked-out folder, which can fetch a manifest.",
    switchGitBoard: "Queued mapped-folder checkout can materialize Git blobs.",
    getGitBoardStatus: "Queued index rebuild can fetch a missing commit.",
    discardGitBoardChanges: "Queued discard can materialize Git blobs.",
    adoptGitBoard: "Queued adoption builds and installs a private Git index.",
    dropGitBoardIndex: "Waits for in-flight operations for the board root and source.",
    listGitBoardBranches: "Branch listing performs an on-demand remote fetch.",
    listGitBoardCommits: "Reads capped Git history for the selected board path.",
    refreshBoardCatalog: "Catalog refresh can fetch a remote repository.",
    loadOnDemandCatalog: "On-demand catalog loading can fetch enabled remote repositories.",
    loadOnDemandCatalogSource: "Fetches one remote repository.",
    listCatalogInstalls: "Waits for the root and source lock of a moved or deleted item folder.",
    installCatalogItem: "Catalog checkout can materialize Git blobs and create an install folder.",
    getCatalogItemStatus: "Waits for queued catalog checkout and index refresh.",
    updateCatalogItem: "Queued catalog checkout can materialize Git blobs.",
    revertCatalogItem: "Waits for in-flight operations for the catalog folder and source.",
    uninstallCatalogItem: "Waits for in-flight operations and may remove the item folder.",
    addCatalogSource: "Initial catalog clone, refresh, or rollback can take several minutes.",
    removeCatalogSource: "Waits for refresh and removes catalog repository data.",
    listBoardPublishFiles: "Queued file enumeration and ignore checks are not request-bounded.",
    publishGitBoard: "Publishing builds Git objects, pushes and refreshes the remote catalog.",
    setGitIdentity: "Writes the user's global Git identity configuration.",
    reviewBoardPush: "Queued push review and tracked-file snapshot are not request-bounded.",
    pushGitBoard: "Queued Git snapshot, push and catalog refresh can take several minutes.",
    releaseGitBoard: "Queued atomic Git release push and catalog refresh can take several minutes.",
    listCatalogPublishFiles: "Queued local file review and catalog fetch are not request-bounded.",
    publishCatalogItem: "Publishing builds Git objects, pushes a catalog update, and reconciles the local mapped folder.",
    reviewCatalogRelease: "Queued release review and catalog fetch are not request-bounded.",
    releaseCatalogItem: "Release reconciliation, atomic branch and tag push, and local manifest update can take several minutes.",
} satisfies TimeoutExemptions<BoardsApi>;
