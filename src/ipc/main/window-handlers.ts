import { BrowserWindow, type IpcMainEvent } from "electron";
import type { CreateBoardShortcutRequest, WindowApi, WindowCloseResolution } from "../contracts/window";
import type { WindowDisplayTarget } from "../api-param-types";
import type { TabDragRequest } from "../../shared/types";
import { openWindows } from "../../main/windows/open-windows";
import { trayService } from "../../main/windows/tray-service";
import { openBoardWindowRequest, openNewWindow } from "../../main/app/launch-dispatch";
import { dragModel } from "../../main/windows/drag-model";
import { isPageMoveActive } from "../../main/windows/page-move";
import { capabilityRegistry } from "../../main/capability/capability-registry";
import { createBoardShortcut } from "../../main/board/board-shortcut";
import { getDisplays, getFullScreen, moveToDisplay, setFullScreen } from "../../main/windows/window-display-service";
import { zoom, resetZoom } from "../../main/windows/window-zoom-service";
import { requireAppWindow } from "../../main/ipc/ipc-sender-policies";
import { bindDomain } from "./endpoint-registry";
import { keepScreenAwake } from "../../main/windows/keep-screen-awake";


export function initWindowHandlers(): void {
    bindDomain<WindowApi>({
        getKeepScreenAwake: async () => keepScreenAwake.getKeepScreenAwake(),
        setKeepScreenAwake: async (_event: IpcMainEvent, enabled: boolean) => keepScreenAwake.setKeepScreenAwake(enabled),
        getTrayAvailability: async () => ({ closeToTrayAvailable: trayService.closeToTrayAvailable() }),
        setBoardWindowIdentity: async (event: IpcMainEvent, request: { displayName: string; iconDataUrl: string }) =>
            openWindows.updateBoardIdentity(BrowserWindow.fromWebContents(event.sender), request),
        createBoardShortcut: async (event: IpcMainEvent, request: CreateBoardShortcutRequest) =>
            createBoardShortcut(request),
        openBoardWindow: async (_event: IpcMainEvent, boardRoot: string) => openBoardWindowRequest(boardRoot),
        getDisplays: async (event: IpcMainEvent) => getDisplays(event),
        getFullScreen: async (event: IpcMainEvent) => getFullScreen(event),
        setFullScreen: async (event: IpcMainEvent, on: boolean) => setFullScreen(event, on),
        moveToDisplay: async (
            event: IpcMainEvent,
            target: WindowDisplayTarget,
            options?: { maximize?: boolean; fullscreen?: boolean },
        ) => moveToDisplay(event, target, options),
        maximizeWindow: async (event: IpcMainEvent) =>
            openWindows.windowAction(BrowserWindow.fromWebContents(event.sender), "maximize"),
        minimizeWindow: async (event: IpcMainEvent) =>
            openWindows.windowAction(BrowserWindow.fromWebContents(event.sender), "minimize"),
        restoreWindow: async (event: IpcMainEvent) =>
            openWindows.windowAction(BrowserWindow.fromWebContents(event.sender), "restore"),
        closeWindow: async (event: IpcMainEvent) =>
            openWindows.windowAction(BrowserWindow.fromWebContents(event.sender), "close"),
        setCanQuit: async (event: IpcMainEvent, canQuit: boolean) =>
            openWindows.setCanQuit(BrowserWindow.fromWebContents(event.sender), canQuit),
        resolveWindowClose: async (event: IpcMainEvent, result: WindowCloseResolution) =>
            openWindows.resolveWindowClose(BrowserWindow.fromWebContents(event.sender), result),
        zoom: async (event: IpcMainEvent, delta: number) => zoom(event.sender, delta),
        resetZoom: async (event: IpcMainEvent) => resetZoom(event.sender),
        windowReady: async (event: IpcMainEvent) => capabilityRegistry.rendererReady(event.sender),
        getWindowIndex: async (event: IpcMainEvent) =>
            openWindows.getWindowIndex(BrowserWindow.fromWebContents(event.sender)),
        openNewWindow: async (_event: IpcMainEvent, filePath?: string) => openNewWindow(filePath),
        getWindowPages: async () => openWindows.getWindowPages(),
        isPageMoveActive: async (_event: IpcMainEvent, pageId: string) => isPageMoveActive(pageId),
        showWindowPage: async (_event: IpcMainEvent, windowIndex: number, pageId: string) =>
            openWindows.showWindowPage(windowIndex, pageId),
        addDragEvent: async (event: IpcMainEvent, request: TabDragRequest) => {
            // -1: a browser-session window or a closing one. Ignored without an error (the renderer does not wait).
            const senderIndex = openWindows.getWindowIndex(BrowserWindow.fromWebContents(event.sender));
            if (senderIndex >= 0) dragModel.handle(senderIndex, request);
        }
    }, {
        windowReady: { policy: requireAppWindow, deny: () => new Error("permission-denied") },
    });
}
