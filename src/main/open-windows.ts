import { BrowserWindow, type WebContents } from "electron";
import type { EventApi, WindowCloseResolution } from "../ipc/api-types";
import type { EventPayload } from "../ipc/event-types";
import { OpenWindow, type BoardHostRootLookup } from "./open-window";
import { windowStates } from "./window-states";
import { WindowFocusHistory } from "./window-focus-history";
import { JsonFileStore } from "./json-file-store";
import { WindowPages } from "../shared/types";
import { BoardRoot } from "../shared/board/board-root";
import { isTestInstance } from "./test-mode/instance-options";
import { WindowNames, normalizePersistedWindowNames } from "./window-names";
import { isLinux } from "../shared/platform";
import { getPlatformFeature } from "../shared/platform-features";
import type { TrayAvailabilityLinux, TrayAvailabilitySnapshot } from "./tray-availability-linux";

export interface OpenWindowData {
    window?: OpenWindow;
    index: number;
    whenReady?: Promise<void>;
    ready?: () => void;
    boardRoot?: string;
    rendererReady?: boolean;
    name?: string;
}

type LiveWindowData = OpenWindowData & { window: OpenWindow };
interface QueryOptions { includeBoardMode: boolean; readyOnly: boolean }

interface PersistedOpenWindow { index: number; name?: string }

function validateOpenWindows(raw: unknown): PersistedOpenWindow[] | null {
    if (!Array.isArray(raw) || raw.some((window) => !window || typeof window !== "object"
        || !Number.isFinite((window as { index?: unknown }).index))) return null;
    return normalizePersistedWindowNames(raw as unknown[]);
}

const windowsStore = new JsonFileStore<PersistedOpenWindow[]>("openWindows.json", {
    validate: validateOpenWindows,
    defaultValue: () => [],
    indent: 0,
});

class OpenWindows {
    windows: OpenWindowData[] = [];
    doQuit = false;
    private nextWindowIndexValue = 0;
    private readonly windowListeners = new Set<(window: BrowserWindow) => void>();
    private readonly focusHistory = new WindowFocusHistory();
    private boardHostRootLookup?: BoardHostRootLookup;
    private trayAvailability?: TrayAvailabilityLinux;
    private readonly windowNames = new WindowNames(this);

    subscribeWindowCreated(listener: (window: BrowserWindow) => void): () => void {
        this.windowListeners.add(listener);
        for (const record of this.windows) {
            const window = record.window?.window;
            if (window && !window.isDestroyed()) listener(window);
        }
        return () => this.windowListeners.delete(listener);
    }

    private notifyWindowCreated(window: OpenWindow): void {
        for (const listener of this.windowListeners) listener(window.window);
    }

    setBoardOriginLookup(lookup: BoardHostRootLookup): void {
        this.boardHostRootLookup = lookup;
    }

    setTrayAvailability(availability: TrayAvailabilityLinux): void {
        this.trayAvailability = availability;
    }

    /** The resolved answer: the feature table on every platform, plus the live probe on Linux. */
    getTrayAvailabilitySnapshot = (): TrayAvailabilitySnapshot => {
        const probe = this.trayAvailability?.snapshot() ?? { trayAvailable: false, closeToTrayAvailable: false };
        return {
            trayAvailable: getPlatformFeature("desktop.tray", { "desktop.tray": probe.trayAvailable }).available,
            closeToTrayAvailable: getPlatformFeature("desktop.closeToTray", { "desktop.closeToTray": probe.closeToTrayAvailable }).available,
        };
    };

    private refreshTrayAvailabilityForClose = (window: OpenWindow): void => {
        if (!isLinux || isTestInstance() || !this.trayAvailability) return;
        const record = this.findWindowDataByOpenWindow(window);
        if (!record || record.boardRoot) return;
        const isLastNormalWindow = !this.windows.some((item) => item !== record && !item.boardRoot && item.window);
        if (isLastNormalWindow) void this.trayAvailability.refresh();
    };

    private registerWindowCloseStart(window: OpenWindow): void {
        window.onCloseStart = () => this.refreshTrayAvailabilityForClose(window);
    }

    private trackRendererAvailability = (window: OpenWindow): void => {
        window.onRendererUnavailable = () => {
            const record = this.findWindowDataByOpenWindow(window);
            if (record) record.rendererReady = false;
        };
    };

    markRendererReady = (window: BrowserWindow): void => {
        const record = this.findWindowDataByWindow(window);
        if (!record) return;
        record.rendererReady = true;
        record.ready?.();
    };

    get mainWindow(): OpenWindow | undefined {
        return this.windows.find((w) => !w.boardRoot && w.window)?.window;
    }

    focusRank = (windowId: number): number => this.focusHistory.rank(windowId);

    /** Live app windows, most recently focused first; never-focused windows follow in registry order (stable sort). */
    byRecentFocus = (options: QueryOptions): LiveWindowData[] => this.windows
        .filter((item): item is LiveWindowData => !!item.window && !item.window.window.isDestroyed()
            && (options.includeBoardMode || !item.boardRoot) && (!options.readyOnly || !!item.rendererReady))
        .sort((a, b) => this.focusRank(b.window.window.id) - this.focusRank(a.window.window.id));

    /** The renderers of `byRecentFocus`, destroyed webContents skipped. */
    liveRenderers = (options: QueryOptions): WebContents[] => this.byRecentFocus(options)
        .map((item) => item.window.window.webContents).filter((contents) => !contents.isDestroyed());

    /** The renderer-ready app window record that owns `webContents`. */
    readyWindowFor = (webContents: WebContents): OpenWindowData | undefined => {
        if (webContents.isDestroyed()) return undefined;
        const record = this.findWindowDataByWindow(BrowserWindow.fromWebContents(webContents));
        return record?.rendererReady && record.window && !record.window.window.isDestroyed() ? record : undefined;
    };

    /** Reveal the app window that owns `webContents` (see `OpenWindow.focus`); one this registry does not own is ignored. */
    reveal = (webContents: WebContents): void => {
        if (webContents.isDestroyed()) return;
        const window = BrowserWindow.fromWebContents(webContents);
        if (window && !window.isDestroyed()) this.findByWindow(window)?.focus();
    };

    getLastFocusedNormalRenderer(): WebContents | undefined {
        const ready = this.byRecentFocus({ includeBoardMode: false, readyOnly: true });
        return (ready.find((item) => this.focusRank(item.window.window.id) > 0) ?? ready.find((item) => item.window.window.isFocused()))
            ?.window.window.webContents;
    }

    getRendererByWindowId(windowId: number): Electron.WebContents | undefined {
        const record = this.windows.find((item) => item.window?.window.id === windowId
            && item.rendererReady && !item.window.window.isDestroyed());
        return record?.window?.window.webContents;
    }

    send = <K extends keyof EventApi>(eventName: K, data: EventPayload<K>): void => {
        this.windows.forEach((win) => {
            win.window?.send(eventName, data);
        });
    };

    createWindow = (index?: number, dropPosition?: { x: number; y: number }): OpenWindowData => {
        const wIndex = index ?? this.nextWindowIndex();
        this.nextWindowIndexValue = Math.max(this.nextWindowIndexValue, wIndex + 1);
        const newWindow = new OpenWindow(dropPosition, undefined, { boardHostRootLookup: this.boardHostRootLookup });
        let windowData = this.windows.find((w) => w.index === index);
        if (!windowData) {
            windowData = { index: wIndex };
            this.windows.push(windowData);
        }
        this.attachWindow(windowData, newWindow);

        this.saveState();
        return windowData;
    };

    /** A freshly created OpenWindow becomes the registered window of `data`: callbacks, tracking, notification, ready promise. */
    private attachWindow(data: OpenWindowData, win: OpenWindow): void {
        win.index = data.index;
        win.onClose = this.windowOnClose;
        this.registerWindowCloseStart(win);
        this.trackRendererAvailability(win);
        this.focusHistory.track(win.window);
        data.window = win;
        this.windowNames.applyTitle(data);
        this.notifyWindowCreated(win);
        data.whenReady = new Promise<void>((resolve) => {
            data.ready = () => { resolve(); data.ready = undefined; };
        });
    }

    private nextWindowIndex = (): number => {
        this.nextWindowIndexValue = Math.max(this.nextWindowIndexValue, ...this.windows.map((window) => window.index + 1), 0);
        return this.nextWindowIndexValue++;
    };

    /** Destroy and forget a runner-created window without changing normal close behavior. */
    disposeTestWindow = (index: number, windowId: number): void => {
        const record = this.findWindowDataByIndex(index);
        const openWindow = record?.window;
        if (!record || !openWindow || openWindow.window.isDestroyed() || openWindow.window.id !== windowId) {
            throw new Error("The test window was closed or replaced; it could not be disposed.");
        }
        openWindow.close();
        const current = this.findWindowDataByIndex(index);
        if (current && current !== record) throw new Error("The test window was replaced during disposal.");
        if (current) {
            this.windows = this.windows.filter((window) => window !== record);
            windowStates.deleteState(index);
            this.saveState();
        }
    };

    ensureNormalWindow = (): OpenWindow => {
        const existing = this.mainWindow;
        if (existing) return existing;
        const saved = this.windows.find((record) => !record.boardRoot && !record.window);
        return this.createWindow(saved?.index).window;
    };

    openBoardWindow = (root: string): OpenWindow => {
        const identity = BoardRoot.from(root);
        const existing = this.windows.find((record) => record.boardRoot && identity.equals(record.boardRoot));
        if (existing?.window) { existing.window.focus(); return existing.window; }
        const data: OpenWindowData = { index: this.nextWindowIndex(), boardRoot: root };
        const win = new OpenWindow(undefined, root, { boardHostRootLookup: this.boardHostRootLookup });
        this.windows.push(data);
        this.attachWindow(data, win);
        return win;
    };

    /** The normal window, created if none is open, once its renderer can receive events (BUG-8). */
    whenNormalWindowReady = async (): Promise<void> => {
        const data = this.findWindowDataByOpenWindow(this.ensureNormalWindow());
        if (data?.whenReady) await data.whenReady;
    };

    updateBoardIdentity = async (browserWindow: BrowserWindow | null | undefined, request: { displayName: string; iconDataUrl: string }): Promise<void> => {
        const boardWindow = browserWindow && this.findByWindow(browserWindow);
        if (!boardWindow?.boardRoot) throw new Error("Board identity updates are only available to registered board windows.");
        await boardWindow.updateBoardIdentity(request?.displayName, request?.iconDataUrl);
    };

    windowAction = (window: BrowserWindow | null, action: "maximize" | "minimize" | "restore" | "close"): void => {
        window?.[action]();
    };

    getWindowIndex = (window: BrowserWindow | null): number => this.findByWindow(window)?.index ?? -1;

    /** The registered app window that owns this sender; throws "permission-denied" for any other sender. */
    requireOpenWindow = (webContents: WebContents): OpenWindow => {
        const window = BrowserWindow.fromWebContents(webContents);
        const openWindow = window && this.findByWindow(window);
        if (!openWindow) throw new Error("permission-denied");
        return openWindow;
    };

    windowOnClose = (window: OpenWindow) => {
        const record = this.findWindowDataByOpenWindow(window);
        if (record) record.rendererReady = false;
        if (record?.boardRoot) {
            this.windows = this.windows.filter((item) => item !== record);
            windowStates.deleteState(record.index);
            this.saveState();
            return;
        }
        let removeWindow = false;
        if (this.windows.filter((record) => !record.boardRoot).length > 1) {
            const wState = windowStates.getState(window.index);
            if (!wState?.pages.some((p) => p.modified || p.pinSide === "left" || p.pinSide === "right" || p.pinned)) {
                removeWindow = true;
            }
        }

        if (removeWindow) {
            windowStates.deleteState(window.index);
            this.windows = this.windows.filter((w) => w.window !== window);
            this.saveState();
        } else {
            this.windows.forEach((w) => {
                if (w.window === window) {
                    w.window = undefined;
                }
            });
        }
    };

    private findWindowDataByOpenWindow = (openWindow: OpenWindow): OpenWindowData | undefined => this.windows.find((w) => w.window === openWindow);

    findWindowDataByWindow = (
        openWindow: BrowserWindow | null | undefined
    ): OpenWindowData | undefined => {
        return this.windows.find((w) => w.window?.window === openWindow);
    };

    findByWindow = (browserWindow: BrowserWindow): OpenWindow | undefined => {
        return this.findWindowDataByWindow(browserWindow)?.window;
    };

    allWindowData = (): OpenWindowData[] => [...this.windows];
    findWindowDataByIndex = (index: number): OpenWindowData | undefined => this.windows.find((record) => record.index === index);

    setWindowName = (index: number, value: unknown): void => this.windowNames.setName(index, value);

    resolveWindowClose = (browserWindow: BrowserWindow | null | undefined, result: WindowCloseResolution): void => {
        const data = this.findWindowDataByWindow(browserWindow);
        const win = data?.window;
        if (!win) return;
        // Both keep the window: "prompting" waits for the user's answer, "cancel" is that answer.
        if (result.outcome === "prompting" || result.outcome === "cancel") {
            if (win.quitTimeout) clearTimeout(win.quitTimeout);
            win.quitTimeout = null;
            return;
        }
        this.setCanQuit(browserWindow, data.boardRoot || isTestInstance() ? true : result.canQuit);
    };

    /**
     * The renderer's reply to `eBeforeQuit`: its state is saved and the window
     * can go. `canQuit` carries the user's close-behavior setting, resolved in
     * the renderer because the main process never loads `appSettings.json` —
     * see `signalReadyToQuit` in the renderer's window API.
     *
     * `false` (close to tray, the default) hides the last window instead of
     * destroying it. A hidden BrowserWindow still counts as open, so
     * `window-all-closed` does not fire and the app stays resident with its
     * services up. `true` destroys it, `window-all-closed` fires, and the app
     * quits — which is exactly the wiring the setting is switching between.
     *
     * Only the LAST window is ever hidden; any other window really closes. And
     * `doQuit` (set only by tray → Quit) overrides the setting entirely.
     */
    setCanQuit = (
        browserWindow: BrowserWindow | null | undefined,
        canQuit: boolean
    ) => {
        const pendingTrayProbe = isLinux ? this.trayAvailability?.pending : undefined;
        if (pendingTrayProbe) {
            void pendingTrayProbe.then(() => this.setCanQuit(browserWindow, canQuit));
            return;
        }
        const openWindowData = this.findWindowDataByWindow(browserWindow);
        const openWindow = openWindowData?.window;
        if (openWindowData?.boardRoot) { openWindow?.close(); return; }
        const isLastWindow = !this.windows.some(w => w !== openWindowData && !w.boardRoot && w.window);
        const trayAvailable = this.getTrayAvailabilitySnapshot().closeToTrayAvailable;
        const effectiveCanQuit = canQuit || (isLinux && !trayAvailable);
        if (isLastWindow && effectiveCanQuit && process.platform !== "darwin") this.doQuit = true;
        if (isLastWindow && !this.doQuit && !effectiveCanQuit) {
            if (openWindow.quitTimeout) {
                clearTimeout(openWindow.quitTimeout);
                openWindow.quitTimeout = null;
            }
            openWindow.window.hide();
            return;
        }
        if (openWindow) {
            openWindow.close();
        }
    };

    saveWindowNames = (): void => {
        this.saveState();
    };

    private saveState = (): void => {
        windowsStore.saveSync(this.windows.filter((w) => !w.boardRoot).map((w) => ({ index: w.index, ...(w.name ? { name: w.name } : {}) })));
    };

    private loadState = (): OpenWindowData[] => {
        return windowsStore.loadSync().value;
    };

    restoreState = (constructNormalWindow = true): void => {
        const windows = this.loadState();
        if (windows.length === 1 && windows[0].index !== 0) {
            windowStates.changeIndex(windows[0].index, 0);
            windows[0].index = 0;
        }
        this.windows = windows;
        this.nextWindowIndexValue = Math.max(0, ...windows.map((window) => window.index + 1));
        if (constructNormalWindow) this.ensureNormalWindow();
    };

    getWindowPages = (): WindowPages[] => {
        return this.windows.map((w) => {
            const wState = windowStates.getState(w.index);
            return {
                pages: wState?.pages || [],
                windowIndex: w.index,
            };
        });
    };

    showWindowPage = async (
        windowIndex: number,
        pageId: string
    ): Promise<void> => {
        const openWindowData = this.findWindowDataByIndex(windowIndex);

        if (!openWindowData) {
            return;
        }

        if (!openWindowData.window) {
            if (openWindowData.boardRoot) this.openBoardWindow(openWindowData.boardRoot);
            else this.createWindow(windowIndex);
        } else {
            openWindowData.window.focus();
        }

        if (openWindowData.whenReady) {
            await openWindowData.whenReady;
            openWindowData.window?.send("eShowPage", pageId);
        }
    };

    hideWindows = (): void => {
        this.windows.filter((w) => !w.boardRoot).forEach((w) => {
            w.window?.window.hide();
        });
    }

    showWindows = (): void => {
        this.windows.filter((w) => !w.boardRoot).forEach((w) => {
            w.window?.window.show();
        });
    }

    anyVisible = (): boolean => {
        return this.windows.some((w) => !w.boardRoot && w.window?.window.isVisible());
    };

    activateSomeWindow = (): void => {
        const activeWindow = this.windows.find((w) => !w.boardRoot && w.window?.window);
        activeWindow?.window?.focus();
    }

    makeVisible = (): void => {
        if (!this.anyVisible()) {
            const mainWin = this.mainWindow;
            if (mainWin) {
                mainWin.window.show();
            }
        }
    }

    bringToFront = (): void => {
        if (!this.mainWindow) this.ensureNormalWindow();
        this.makeVisible();
        this.activateSomeWindow();
    }
}

export const openWindows = new OpenWindows();
