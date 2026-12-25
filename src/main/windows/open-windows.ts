import { app, BrowserWindow, type WebContents } from "electron";
import type { EventApi, WindowCloseResolution } from "../../ipc/api-types";
import type { EventPayload } from "../../ipc/event-types";
import { OpenWindow, type BoardHostRootLookup } from "./open-window";
import { windowStates } from "./window-states";
import { WindowFocusHistory } from "./window-focus-history";
import { JsonFileStore } from "../storage/json-file-store";
import { dataFileNotices } from "../storage/data-file-notices";
import { WindowPages } from "../../shared/types";
import { BoardRoot } from "../../shared/board/board-root";
import { errMessage } from "../../shared/utils";
import { isTestInstance } from "../test-mode/instance-options";
import { WindowNames, normalizePersistedWindowNames, type WindowNameRecord } from "./window-names";
import { appLifecycle } from "../app/app-lifecycle";
import { trayService } from "./tray-service";
import { codedError } from "../../shared/coded-error";
import type { WindowReadyWait } from "./window-readiness";

export interface OpenWindowData {
    window?: OpenWindow;
    index: number;
    boardRoot?: string;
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
    onSaveError: "warn",
    notice: "main.dataResetOpenWindows",
});

class OpenWindows {
    windows: OpenWindowData[] = [];
    /** Until the saved window list is read, no window is created and the list is not written. */
    private listRead = false;
    /** Windows whose pending close was asked for by a quit. */
    private readonly askedByQuit = new WeakSet<OpenWindow>();
    private nextWindowIndexValue = 0;
    private readonly windowListeners = new Set<(window: BrowserWindow) => void>();
    private readonly focusHistory = new WindowFocusHistory();
    private boardHostRootLookup?: BoardHostRootLookup;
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

    private refreshTrayForClose = (window: OpenWindow): void => {
        const record = this.findWindowDataByOpenWindow(window);
        if (!record || record.boardRoot) return;
        if (this.isLastNormalWindow(record)) trayService.refreshForClose();
    };

    /** No other normal window is open. */
    private isLastNormalWindow(record: WindowNameRecord): boolean {
        return !this.windows.some((other) => other !== record && !other.boardRoot && other.window);
    }

    keepsNameAfterClose = (record: WindowNameRecord): boolean =>
        appLifecycle.isQuitting || this.isLastNormalWindow(record);

    /** Tray -> Quit: a quit overrides close-to-tray. */
    requestQuit = (): void => {
        appLifecycle.beginQuit();
        app.quit();
    };

    private registerWindowCloseStart(window: OpenWindow): void {
        window.onCloseStart = () => {
            if (appLifecycle.isQuitting) this.askedByQuit.add(window);
            else this.askedByQuit.delete(window);
            this.refreshTrayForClose(window);
        };
        // Whether `setCanQuit` may hide this window instead of destroying it; the renderer adds the user's setting.
        window.mayHideOnClose = () => {
            const record = this.findWindowDataByOpenWindow(window);
            return !!record && !record.boardRoot && this.isLastNormalWindow(record) && !appLifecycle.isQuitting
                && !isTestInstance() && trayService.mayHideLastWindow();
        };
    }

    /** Bring up the windows a quit is still waiting for. */
    revealWindowsAskedByQuit = (): void => {
        for (const record of this.windows) {
            if (record.window && this.askedByQuit.has(record.window)) record.window.focus();
        }
    };

    private requireListRead(): void {
        if (!this.listRead) throw new Error("The window list has not been read.");
    }

    markRendererReady = (window: BrowserWindow): void => {
        const record = this.findWindowDataByWindow(window);
        if (!record) return;
        record.window?.readiness.markReady();
        dataFileNotices.flush();
    };

    get mainWindow(): OpenWindow | undefined {
        return this.windows.find((w) => !w.boardRoot && w.window)?.window;
    }

    focusRank = (windowId: number): number => this.focusHistory.rank(windowId);

    /** Live app windows, most recently focused first; never-focused windows follow in registry order (stable sort). */
    byRecentFocus = (options: QueryOptions): LiveWindowData[] => this.windows
        .filter((item): item is LiveWindowData => !!item.window && !item.window.window.isDestroyed()
            && (options.includeBoardMode || !item.boardRoot) && (!options.readyOnly || item.window.readiness.isReady))
        .sort((a, b) => this.focusRank(b.window.window.id) - this.focusRank(a.window.window.id));

    /** The renderers of `byRecentFocus`, destroyed webContents skipped. */
    liveRenderers = (options: QueryOptions): WebContents[] => this.byRecentFocus(options)
        .map((item) => item.window.window.webContents).filter((contents) => !contents.isDestroyed());

    /** The renderer-ready app window record that owns `webContents`. */
    readyWindowFor = (webContents: WebContents): OpenWindowData | undefined => {
        if (webContents.isDestroyed()) return undefined;
        const record = this.findWindowDataByWindow(BrowserWindow.fromWebContents(webContents));
        return record?.window?.readiness.isReady && !record.window.window.isDestroyed() ? record : undefined;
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
            && item.window.readiness.isReady && !item.window.window.isDestroyed());
        return record?.window?.window.webContents;
    }

    send = <K extends keyof EventApi>(eventName: K, data: EventPayload<K>): void => {
        this.windows.forEach((win) => {
            win.window?.send(eventName, data);
        });
    };

    createWindow = (index?: number, dropPosition?: { x: number; y: number }): OpenWindowData => {
        this.requireListRead();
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

    /** A freshly created OpenWindow becomes the registered window of `data`: callbacks, tracking, notification. */
    private attachWindow(data: OpenWindowData, win: OpenWindow): void {
        win.index = data.index;
        win.onClose = this.windowOnClose;
        this.registerWindowCloseStart(win);
        this.focusHistory.track(win.window);
        data.window = win;
        this.windowNames.applyTitle(data);
        this.notifyWindowCreated(win);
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
        this.requireListRead();
        const data: OpenWindowData = { index: this.nextWindowIndex(), boardRoot: root };
        const win = new OpenWindow(undefined, root, { boardHostRootLookup: this.boardHostRootLookup });
        this.windows.push(data);
        this.attachWindow(data, win);
        return win;
    };

    /** Resolves when window `index` can take work; rejects when it is closed or gone. */
    waitUntilReady = async (index: number, wait?: WindowReadyWait): Promise<void> => {
        const window = this.findWindowDataByIndex(index)?.window;
        if (!window) throw codedError("window-unavailable", `Window ${index} is closed.`);
        await window.readiness.wait(wait);
    };

    /**
     * The normal window, created if none is open and loaded again if its renderer is gone, once it can
     * receive events (BUG-8).
     */
    whenNormalWindowReady = async (): Promise<void> => {
        const window = this.ensureNormalWindow();
        window.reloadIfGone();
        await this.waitUntilReady(window.index);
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
        if (record?.boardRoot) {
            this.windows = this.windows.filter((item) => item !== record);
            windowStates.deleteState(record.index);
            this.saveState();
            return;
        }
        if (this.hasNothingToKeep(window.index)) {
            this.forgetWindow(window.index);
        } else {
            this.windows.forEach((w) => {
                if (w.window === window) {
                    w.window = undefined;
                }
            });
        }
    };

    /** Another normal window stays, and this one's state holds no page worth keeping. */
    private hasNothingToKeep(index: number): boolean {
        if (this.windows.filter((record) => !record.boardRoot).length <= 1) return false;
        // An unreadable state file keeps its window: its pages are unknown.
        const state = windowStates.readPages(index);
        return state.status === "missing" || (state.status === "ok" && !state.value.pages.some((p) =>
            // A page whose move is not settled may still come back to this window.
            p.movingTo !== undefined || p.modified || p.pinSide === "left" || p.pinSide === "right" || p.pinned));
    }

    private forgetWindow(index: number): void {
        windowStates.deleteState(index);
        this.windows = this.windows.filter((record) => record.index !== index);
        this.saveState();
    }

    /** Forget a window that already closed, when its state no longer holds a page worth keeping. */
    forgetClosedWindow = (index: number): void => {
        const record = this.findWindowDataByIndex(index);
        if (record && !record.window && this.hasNothingToKeep(index)) this.forgetWindow(index);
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
        const mayClose = win.answerClose(result.outcome);
        if (result.outcome === "cancel") this.cancelQuit(win);
        if (!mayClose || result.outcome !== "close") return;
        void this.setCanQuit(browserWindow, data.boardRoot || isTestInstance() ? true : result.canQuit);
    };

    /** The user kept `window`: a quit in progress is over, and a normal window is on screen again. */
    private cancelQuit(window: OpenWindow): void {
        this.askedByQuit.delete(window);
        if (appLifecycle.cancelQuit() && !this.anyVisible()) {
            this.ensureNormalWindow();
            this.makeVisible();
        }
    }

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
     * Only the LAST window is ever hidden; any other window really closes. A quit
     * in progress overrides the setting. A window that a cancelled quit asked to
     * close stays open.
     * The hide/quit decision comes from `trayService` (it waits for a pending tray-host probe).
     */
    setCanQuit = async (
        browserWindow: BrowserWindow | null | undefined,
        canQuit: boolean
    ): Promise<void> => {
        const closeResult = await trayService.resolveLastWindowClose(canQuit);
        const data = this.findWindowDataByWindow(browserWindow);
        const openWindow = data?.window;
        if (!data || !openWindow) return;
        const keepAfterCancel = this.askedByQuit.has(openWindow) && !appLifecycle.isQuitting;
        const hide = !data.boardRoot && this.isLastNormalWindow(data)
            && closeResult !== "quit" && !appLifecycle.isQuitting;
        if (keepAfterCancel || hide) {
            this.askedByQuit.delete(openWindow);
            if (!keepAfterCancel) openWindow.window.hide();
            return;
        }
        openWindow.close();
    };

    saveWindowNames = (): void => {
        this.saveState();
    };

    private saveState = (): void => {
        if (!this.listRead) return;
        windowsStore.saveSync(this.windows.filter((w) => !w.boardRoot).map((w) => ({ index: w.index, ...(w.name ? { name: w.name } : {}) })));
    };

    private loadState = (): OpenWindowData[] => {
        return windowsStore.loadSync().value;
    };

    restoreState = (constructNormalWindow = true): void => {
        const windows = this.loadState();
        this.windows = windows;
        this.listRead = true;
        if (windows.length === 1 && windows[0].index !== 0 && windowStates.changeIndex(windows[0].index, 0)) {
            windows[0].index = 0;
            // The state file has its new name: the list must say so before anything can fail.
            this.saveState();
        }
        this.nextWindowIndexValue = Math.max(0, ...windows.map((window) => window.index + 1));
        if (constructNormalWindow) this.ensureNormalWindow();
    };

    getWindowPages = (): WindowPages[] => {
        return this.windows.map((w) => {
            // Called often: no retry wait, and nothing is moved.
            const state = windowStates.readPages(w.index, { retry: false });
            return {
                pages: state.status === "ok" ? state.value.pages : [],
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

        try {
            await this.waitUntilReady(windowIndex);
        } catch (error: unknown) {
            console.warn(`Page not shown in window ${windowIndex}: ${errMessage(error)}`);
            return;
        }
        openWindowData.window?.send("eShowPage", pageId);
    };

    hideWindows = (): void => {
        this.windows.filter((w) => !w.boardRoot).forEach((w) => {
            w.window?.window.hide();
        });
    }

    /** Hide the normal windows that are on screen (minimized ones stay); the returned function shows those again. */
    hideVisibleWindows = (): (() => void) => {
        // Electron on Windows reports a minimized window as visible.
        const hidden = this.windows.filter((w) =>
            !w.boardRoot && w.window?.window.isVisible() && !w.window.window.isMinimized());
        hidden.forEach((w) => w.window?.window.hide());
        return () => hidden.forEach((w) => {
            const open = w.window; // gone or destroyed when it was closed meanwhile
            // One window that cannot be shown must not leave the others hidden.
            try {
                if (open?.window && !open.window.isDestroyed()) open.show();
            } catch (error: unknown) {
                console.warn(`Window not shown again: ${errMessage(error)}`);
            }
        });
    }

    showWindows = (): void => {
        this.windows.filter((w) => !w.boardRoot).forEach((w) => {
            w.window?.show();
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
                mainWin.show();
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
dataFileNotices.setTargetProvider(() =>
    openWindows.byRecentFocus({ includeBoardMode: false, readyOnly: true })[0]?.window.window.webContents);
