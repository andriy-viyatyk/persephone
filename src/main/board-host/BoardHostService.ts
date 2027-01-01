import type { WebContents } from "electron";
import { BOARD_CDP_TAB } from "../../ipc/api-types";
import type { BoardFrameSessionId, BoardFrameTab, BoardOwnerId, PageId } from "../../shared/board/board-ids";
import type { BoardHostText, BoardI18nContext, BoardThemePalette, BoardTokenVars } from "../../ipc/board-bridge/boot";
import * as boardBridge from "../board/board-bridge";
import { cancelBoardDialogs } from "../board/board-dialog-service";
import { registerBoard, unregisterBoard, updateAllBoardThemes } from "../board/board-protocol-service";
import { boardFrameRegistry } from "./BoardFrameRegistry";
import { clearBoardFrameCdpState } from "../cdp/cdp-service";

/** Coordinates main-process board host lifecycle across its owning services. */
export class BoardHostService {
    public mount(
        sender: WebContents,
        boardRoot: string,
        theme: BoardThemePalette,
        tokens: BoardTokenVars,
        i18n: BoardI18nContext,
        hostText: BoardHostText,
    ): string {
        let hostOrigin = "";
        try {
            hostOrigin = new URL(sender.getURL()).origin;
        } catch {
            // Leave empty: the shim falls back to its parent-frame check.
        }
        const host = registerBoard(boardRoot, theme, tokens, i18n, hostText, hostOrigin, sender.id);
        boardBridge.ensureHostWired(sender);
        return host;
    }

    public unregisterBoard(senderId: number, host: string): void {
        unregisterBoard(host, senderId);
    }

    public setTheme(theme: BoardThemePalette): void {
        updateAllBoardThemes(theme);
        boardBridge.pushThemeToBoards(theme);
    }

    public requestBoardPort(
        sender: WebContents,
        frameSessionId: BoardFrameSessionId,
        host: string,
        ownerId: BoardOwnerId,
        hostedPath: string | null,
        token: string,
    ): void {
        boardBridge.createBoardPort(sender, frameSessionId, host, ownerId, hostedPath, token);
    }

    public updateBoardHostedPath(
        sender: WebContents,
        frameSessionId: BoardFrameSessionId,
        token: string,
        hostedPath: string | null,
    ): boolean {
        return boardBridge.updateBoardHostedPath(sender, frameSessionId, token, hostedPath);
    }

    public disposeBoardPort(frameSessionId: BoardFrameSessionId): void {
        boardBridge.disposeBoardPort(frameSessionId);
    }

    public setBoardBusy(senderId: number, ownerId: BoardOwnerId, busy: boolean): void {
        boardBridge.setBoardBusy(senderId, ownerId, busy);
    }

    public isBoardOwnerBusy(ownerId: BoardOwnerId): boolean {
        return boardBridge.isBoardOwnerBusy(ownerId);
    }

    public setBoardCallTimeout(timeoutMs: number): void {
        boardBridge.setBoardCallTimeout(timeoutMs);
    }

    public reapBoardOwner(senderId: number, ownerId: BoardOwnerId): void {
        boardBridge.reapBoardOwner(senderId, ownerId);
    }

    public registerBoardFrame(
        sender: WebContents,
        ownerId: BoardOwnerId,
        boardHost: string,
        frameSessionId?: BoardFrameSessionId,
        tab: BoardFrameTab = BOARD_CDP_TAB,
        title?: string,
        pageId?: PageId,
    ): void {
        const { registration, previous } = boardFrameRegistry.register(ownerId, tab, sender, boardHost, frameSessionId, title, pageId);
        if (previous && (previous.host !== sender || previous.boardHost !== boardHost || previous.frameSessionId !== frameSessionId)) {
            cancelBoardDialogs(registration.key);
        }
    }

    public unregisterBoardFrame(
        ownerId: BoardOwnerId,
        tab: BoardFrameTab = BOARD_CDP_TAB,
        frameSessionId?: BoardFrameSessionId,
    ): void {
        const key = boardFrameRegistry.unregister(ownerId, tab, frameSessionId);
        if (key !== undefined) {
            cancelBoardDialogs(key);
            clearBoardFrameCdpState(key);
        }
    }
}

export const boardHostService = new BoardHostService();
