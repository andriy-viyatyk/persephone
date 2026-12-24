import type { TimeoutExemptions } from "../timeout-exemptions";
import type { TabDragRequest, WindowPages } from "../../shared/types";
import type { IWindowDisplay, IWindowMoveResult, WindowDisplayTarget } from "../api-param-types";
import type { EventObject } from "./event-object";

export interface KeepScreenAwakeStatus {
    active: boolean;
}

export interface TrayAvailabilitySnapshot {
    closeToTrayAvailable: boolean;
}

export interface WindowApi {
    getKeepScreenAwake: () => Promise<KeepScreenAwakeStatus>;
    setKeepScreenAwake: (enabled: boolean) => Promise<KeepScreenAwakeStatus>;
    getTrayAvailability: () => Promise<TrayAvailabilitySnapshot>;
    setBoardWindowIdentity: (request: { displayName: string; iconDataUrl: string }) => Promise<void>;
    createBoardShortcut: (request: CreateBoardShortcutRequest) => Promise<boolean>;
    openBoardWindow: (boardRoot: string) => Promise<void>;
    maximizeWindow: () => Promise<void>;
    getDisplays: () => Promise<readonly IWindowDisplay[]>;
    moveToDisplay: (
        target: WindowDisplayTarget,
        options?: { maximize?: boolean; fullscreen?: boolean },
    ) => Promise<IWindowMoveResult>;
    setFullScreen: (on: boolean) => Promise<{ fullscreen: boolean }>;
    getFullScreen: () => Promise<boolean>;
    minimizeWindow: () => Promise<void>;
    restoreWindow: () => Promise<void>;
    closeWindow: () => Promise<void>;
    setCanQuit: (canQuit: boolean) => Promise<void>;
    resolveWindowClose: (result: WindowCloseResolution) => Promise<void>;
    zoom: (delta: number) => Promise<void>;
    windowReady: () => Promise<void>;
    getWindowIndex: () => Promise<number>;
    openNewWindow: (filePath?: string) => Promise<number>;
    getWindowPages: () => Promise<WindowPages[]>;
    showWindowPage: (windowIndex: number, pageId: string) => Promise<void>;
    addDragEvent: (request: TabDragRequest) => Promise<void>;
    /** Main is still moving this page between windows; `movePageSettle` will tell the source the outcome. */
    isPageMoveActive: (pageId: string) => Promise<boolean>;
    resetZoom: () => Promise<void>;
}

export interface WindowEvents {
    eKeepScreenAwakeChanged: EventObject<KeepScreenAwakeStatus>;
    eWindowMaximized: EventObject<boolean>;
    eBeforeQuit: EventObject<{ mayHide: boolean }>;
    eReloadForLanguage: EventObject<void>;
    eShowPage: EventObject<string>;
    eZoomChanged: EventObject<number>;
}

export interface CreateBoardShortcutRequest {
    boardRoot: string;
    linkPath: string;
    overwrite?: boolean;
    displayName: string;
    iconDataUrl: string;
}

export type WindowCloseResolution =
    | { outcome: "saving" }
    | { outcome: "prompting" }
    | { outcome: "cancel" }
    | { outcome: "close"; canQuit: boolean };


export const windowTimeoutExemptions = {
    openNewWindow: "Waits for the new window's renderer.",
    showWindowPage: "Opening a window waits for renderer startup without a fixed bound.",
    createBoardShortcut: "Icon decoding and filesystem verification are not request-bounded.",
    moveToDisplay: "Coordinated OS transitions can exceed the default deadline.",
} satisfies TimeoutExemptions<WindowApi>;
