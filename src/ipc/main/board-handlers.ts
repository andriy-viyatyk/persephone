import { BOARD_CDP_TAB } from "../api-types";
import type { BoardFrameSessionId, BoardFrameTab, BoardOwnerId, PageId } from "../../shared/board/board-ids";
import type { IpcMainEvent } from "electron";
import type { BoardLogLevel, BoardsApi } from "../contracts/boards";
import type {
    BoardArchiveDownloadRequest,
    PublishedBoardsResult,
    PublishedBoardVersions,
} from "../api-param-types";
import type { BoardHostText, BoardI18nContext, BoardThemePalette, BoardTokenVars } from "../board-bridge/boot";
import type { BoardFileAccessGrants, BoardSnapshot } from "../board-snapshot-channels";
import { errMessage } from "../../shared/utils";
import { boardHostService } from "../../main/board-host/BoardHostService";
import * as boardLog from "../../main/board/board-log";
import { getBoardStorageKey } from "../../main/board/board-storage";
import { publishedBoardsService } from "../../main/board/published-boards-service";
import { boardDownloadService } from "../../main/board/board-download-service";
import { boardTrustService } from "../../main/board/board-trust-service";
import { boardSnapshotBroadcaster } from "../../main/board/board-snapshot-broadcaster";
import { moduleServiceSupervisor } from "../../main/module-service/module-service-supervisor";
import { clearHtmlPreview, setHtmlPreview } from "../../main/app/html-preview-protocol";
import { boardFileAccess } from "../../main/board/board-file-access";
import { getMcpUrl } from "../../main/mcp/mcp-http-server";
import { bindSessionSourceToBoard } from "../../main/network/session-src-protocol";
import type { NormalizedBoardPermissions } from "../../shared/board/board-permissions";
import type { BoardServiceUseDeclaration } from "../../shared/board/board-service-declarations";
import type { BoardServiceProvider } from "../board-bridge/port-protocol";
import { bindDomain } from "./endpoint-registry";
import { boardCheckoutService } from "../../main/board-catalog/board-checkout";
import { boardCatalogResults } from "../../main/board-catalog/board-catalog-results";
import { catalogSourceService } from "../../main/catalog/catalog-source-service";
import { boardPublishService } from "../../main/board-catalog/board-publish";
import { boardReleaseService } from "../../main/board-catalog/board-release";
import { onDemandCatalogService } from "../../main/catalog/on-demand-catalog-service";
import { catalogOperations } from "../../main/catalog/catalog-operations";
import { catalogInstallService } from "../../main/catalog/catalog-install-service";
import { catalogPublishKindService } from "../../main/catalog/catalog-publish-kind-service";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";

export function initBoardHandlers(): void {
    bindDomain<BoardsApi>({
        registerBoard: async (
            event: IpcMainEvent,
            boardRoot: string,
            theme: BoardThemePalette,
            tokens: BoardTokenVars,
            i18n: BoardI18nContext,
            hostText: BoardHostText,
        ): Promise<string> => {
            return boardHostService.mount(event.sender, boardRoot, theme, tokens, i18n, hostText);
        },
        appendBoardLog: async (_event, boardRoot: string, level: BoardLogLevel, message: string): Promise<void> => {
            try {
                await boardLog.append(boardRoot, level, message);
            } catch (error) {
                console.warn(`Failed to append board log: ${errMessage(error)}`);
            }
        },
        getBoardLogPath: async (_event, boardRoot: string): Promise<string> => {
            return boardLog.getBoardLogPath(boardRoot);
        },
        getBoardStorageKey: async (_event, boardRoot: string): Promise<string> => {
            return getBoardStorageKey(boardRoot);
        },
        unregisterBoard: async (event, host: string): Promise<void> => {
            boardHostService.unregisterBoard(event.sender.id, host);
        },
        updateBoardTheme: async (_event, theme: BoardThemePalette): Promise<void> => {
            boardHostService.setTheme(theme);
        },
        requestBoardPort: async (
            event: IpcMainEvent,
            frameSessionId: BoardFrameSessionId,
            host: string,
            ownerId: BoardOwnerId,
            hostedPath: string | null,
            token: string,
        ): Promise<void> => {
            boardHostService.requestBoardPort(event.sender, frameSessionId, host, ownerId, hostedPath, token);
        },
        updateBoardHostedPath: async (
            event: IpcMainEvent,
            frameSessionId: BoardFrameSessionId,
            token: string,
            hostedPath: string | null,
        ): Promise<boolean> => {
            return boardHostService.updateBoardHostedPath(event.sender, frameSessionId, token, hostedPath);
        },
        disposeBoardPort: async (_event, frameSessionId: BoardFrameSessionId): Promise<void> => {
            boardHostService.disposeBoardPort(frameSessionId);
        },
        setBoardBusy: async (event, ownerId: BoardOwnerId, busy: boolean): Promise<void> => {
            boardHostService.setBoardBusy(event.sender.id, ownerId, busy);
        },
        isBoardOwnerBusy: async (_event, ownerId: BoardOwnerId): Promise<boolean> => {
            return boardHostService.isBoardOwnerBusy(ownerId);
        },
        setBoardCallTimeout: async (_event, timeoutMs: number): Promise<void> => {
            boardHostService.setBoardCallTimeout(timeoutMs);
        },
        reapBoardOwner: async (event, ownerId: BoardOwnerId): Promise<void> => {
            boardHostService.reapBoardOwner(event.sender.id, ownerId);
        },
        registerBoardFrame: async (
            event: IpcMainEvent,
            ownerId: BoardOwnerId,
            boardHost: string,
            frameSessionId?: BoardFrameSessionId,
            tab: BoardFrameTab = BOARD_CDP_TAB,
            title?: string,
            pageId?: PageId,
        ): Promise<void> => {
            boardHostService.registerBoardFrame(
                event.sender,
                ownerId,
                boardHost,
                frameSessionId,
                tab,
                title,
                pageId,
            );
        },
        unregisterBoardFrame: async (
            _event,
            ownerId: BoardOwnerId,
            tab: BoardFrameTab = BOARD_CDP_TAB,
            frameSessionId?: BoardFrameSessionId,
        ): Promise<void> => {
            boardHostService.unregisterBoardFrame(ownerId, tab, frameSessionId);
        },
        getPublishedBoards: async (_event, force?: boolean): Promise<PublishedBoardsResult> => {
            return publishedBoardsService.getPublishedBoards(
                force,
            );
        },
        getBoardVersions: async (_event, id: string): Promise<PublishedBoardVersions | null> => {
            return publishedBoardsService.getBoardVersions(id);
        },
        downloadBoardArchive: async (_event, request: BoardArchiveDownloadRequest): Promise<string> => {
            return boardDownloadService.downloadBoardArchive(
                request,
            );
        },
        cancelBoardDownload: async (_event, installId: string): Promise<void> => {
            boardDownloadService.cancelBoardDownload(installId);
        },
        setBoardTrust: async (
            _event,
            boardRoot: string,
            trusted: boolean,
            expectedPermissions?: NormalizedBoardPermissions,
            expectedUses?: BoardServiceUseDeclaration[],
            acceptedFileAccess?: BoardFileAccessGrants,
        ): Promise<string[]> => {
            return boardTrustService.setTrust(
                boardRoot,
                trusted,
                expectedPermissions,
                expectedUses,
                acceptedFileAccess,
            );
        },
        moveBoardTrust: async (_event, fromRoot: string, toRoot: string): Promise<string[]> => {
            return boardTrustService.moveTrust(fromRoot, toRoot);
        },
        getBoardSnapshot: async (): Promise<BoardSnapshot> => {
            // refresh() re-reads manifests (agents edit them on disk) and republishes;
            // an unchanged result keeps its revision.
            await boardTrustService.refresh();
            return boardSnapshotBroadcaster.current();
        },
        getBoardServiceProviders: async (
            _event,
            interfaceId: string,
        ): Promise<BoardServiceProvider[]> => {
            if (typeof interfaceId !== "string") throw new TypeError("A service interface id is required.");
            const trust = boardTrustService;
            await trust.refresh();
            return moduleServiceSupervisor.listServiceProviders(interfaceId);
        },
        setHtmlPreview: async (event: IpcMainEvent, id: string, html: string, resourceRoot?: string) =>
            setHtmlPreview(event.sender, id, html, resourceRoot),
        clearHtmlPreview: async (_event: IpcMainEvent, id: string) =>
            clearHtmlPreview(id),
        revokeBoardFileAccessGrant: async (
            _event: IpcMainEvent,
            boardRoot: string,
            kind: "folder" | "file",
            canonicalPath: string,
        ): Promise<void> => {
            if (kind !== "folder" && kind !== "file") throw new TypeError("Invalid board file-access grant kind.");
            await boardFileAccess.revoke(boardRoot, kind, canonicalPath);
        },
        grantBoardSourceReads: async (
            _event: IpcMainEvent,
            boardRoot: string,
            sourcePaths: string[],
            contextPaths: string[] = [],
        ): Promise<void> => {
            await boardFileAccess.grantSourceReads(
                boardRoot,
                sourcePaths,
                contextPaths,
            );
        },
        getBoardMcpEndpoint: async (): Promise<string> => {
            return getMcpUrl();
        },
        authorizeBoardFilePath: async (
            _event,
            boardRoot: string,
            requestedPath: string,
            intent: "read" | "write" = "read",
        ): Promise<string> => {
            return boardFileAccess.authorize(
                boardRoot,
                requestedPath,
                intent,
            );
        },
        boardMayContact: async (_event, boardRoot: string, spelling: string, hostedPath?: string): Promise<boolean> => {
            return boardFileAccess.mayContact(boardRoot, spelling, "location", hostedPath);
        },
        bindBoardSessionSource: async (_event, handle: string, boardRoot: string): Promise<string> => {
            const grant = await boardTrustService.getGrant(boardRoot);
            if (!grant) throw new Error("This board is not trusted.");
            const mcpUrl = await getMcpUrl();
            return bindSessionSourceToBoard(
                handle,
                boardRoot,
                grant,
                mcpUrl,
            );
        },
        setDisabledBundledBoards: async (_event, ids: string[]): Promise<void> => {
            await boardTrustService.setDisabledBundledBoards(ids);
        },
        installGitBoard: async (event, request) => catalogOperations.run(event.sender, request.operationId,
            (operation) => boardCheckoutService.install(request, operation)),
        findUnrecordedGitBoard: async (_event, request) => boardCheckoutService.findUnrecordedInstall(request),
        switchGitBoard: async (event, request) => catalogOperations.run(event.sender, request.operationId,
            (operation) => boardCheckoutService.switch(request, operation)),
        cancelCatalogOperation: async (event, operationId) => catalogOperations.cancel(event.sender, operationId),
        getGitBoardStatus: async (_event, request) => boardCheckoutService.status(request),
        discardGitBoardChanges: async (_event, request) => boardCheckoutService.discard(request),
        adoptGitBoard: async (_event, request) => boardCheckoutService.adopt(request),
        dropGitBoardIndex: async (_event, request) => boardCheckoutService.dropIndex(request),
        listGitBoardReleases: async (_event, sourceKey, boardId) => boardCheckoutService.listReleases(sourceKey, boardId),
        listGitBoardCommits: async (_event, request) => boardCheckoutService.listCommits(request),
        listGitBoardBranches: async (_event, request) => boardCheckoutService.listBranches(request),
        getBoardCatalogLastResult: async (_event, sourceKey) => boardCatalogResults.getLastResult(sourceKey),
        refreshBoardCatalog: async (_event, sourceKey) => boardCatalogResults.refresh(sourceKey),
        loadOnDemandCatalog: async (_event, kind) => {
            if (!Object.hasOwn(onDemandCatalogKinds, kind)) throw new TypeError("Invalid on-demand catalog kind.");
            return onDemandCatalogService.load(kind);
        },
        loadOnDemandCatalogSource: async (_event, kind, sourceKey) => onDemandCatalogService.loadSource(kind, sourceKey),
        listCatalogInstalls: async () => catalogInstallService.list(),
        installCatalogItem: async (event, request) => catalogOperations.run(event.sender, request.operationId,
            (operation) => catalogInstallService.install(request, operation)),
        getCatalogItemStatus: async (_event, request) => catalogInstallService.status(request),
        updateCatalogItem: async (event, request) => catalogOperations.run(event.sender, request.operationId,
            (operation) => catalogInstallService.update(request, operation)),
        revertCatalogItem: async (_event, request) => catalogInstallService.revert(request),
        uninstallCatalogItem: async (_event, request) => catalogInstallService.uninstall(request),
        detachCatalogItems: async (_event, request) => catalogInstallService.detach(request),
        listCatalogSources: async () => catalogSourceService.listSourceEntries(),
        addCatalogSource: async (_event, input) => catalogSourceService.addSource(input),
        setCatalogSourceEnabled: async (_event, key, enabled) => catalogSourceService.setSourceEnabled(key, enabled),
        moveCatalogSource: async (_event, key, direction) => catalogSourceService.moveSource(key, direction),
        removeCatalogSource: async (_event, key) => catalogSourceService.removeSource(key),
        listBoardPublishFiles: async (_event, request) => boardPublishService.listPublishFiles(request),
        publishGitBoard: async (_event, request) => boardPublishService.publish(request),
        setGitIdentity: async (_event, request) => boardPublishService.setGitIdentity(request),
        reviewBoardPush: async (_event, request) => boardReleaseService.reviewBoardPush(request),
        pushGitBoard: async (_event, request) => boardReleaseService.push(request),
        releaseGitBoard: async (_event, request) => boardReleaseService.release(request),
        listCatalogPublishFiles: async (_event, request) => catalogPublishKindService.listFiles(request),
        publishCatalogItem: async (_event, request) => catalogPublishKindService.publish(request),
        reviewCatalogRelease: async (_event, request) => catalogPublishKindService.reviewRelease(request),
        releaseCatalogItem: async (_event, request) => catalogPublishKindService.release(request),
    });
}
