/**
 * Window management API.
 *
 * Controls the application window: minimize, maximize, restore, close,
 * zoom, menu bar, and multi-window support.
 *
 * @example
 * app.window.maximize();
 * console.log(app.window.isMaximized);
 * app.window.zoom(1);  // zoom in
 * await app.window.openNew("C:/file.txt");
 */
import type {
    IBrowserClickOptions,
    IBrowserElementLocator,
    IBrowserPointerTarget,
    IBrowserPointerOptions,
    IBrowserMouseMoveOptions,
    IBrowserWheelOptions,
    IBrowserWheelDelta,
    IBrowserNetworkRequest,
    IBrowserResponse,
    IBrowserResponseWaitOptions,
    IBrowserScreenshot,
    IBrowserConsoleLevel,
    IBrowserConsoleMessage,
    IBrowserPageError,
    IBrowserDragOptions,
    IBrowserDragDestination,
    IBrowserScreenshotOptions,
    IBrowserEvaluateOptions,
    IBrowserEvaluateFunction,
} from "./browser-editor";
import type { IAutomationMethods } from "./automation";
export type IWindowScreenPointerOptions = Omit<IBrowserPointerOptions, "tabId">;
export type IWindowScreenMouseMoveOptions = Omit<IBrowserMouseMoveOptions, "tabId">;
export type IWindowScreenWheelOptions = Omit<IBrowserWheelOptions, "tabId">;

/** App-window click options omit the browser/board page click-event check. */
export type IWindowScreenClickOptions = Omit<IBrowserClickOptions, "checkClick">;

export interface IMenuBarFolder {
    /** Current folder identifier; use this value with `window.menuBar.open()`. */
    readonly id: string;
    /** Display name shown in the Menu Bar. */
    readonly label: string;
    /** Whether this is a built-in category or a configured user folder. */
    readonly kind: "builtin" | "user";
    /** Disk path for a path-backed user folder; absent for built-ins and virtual folders. */
    readonly path?: string;
}

/**
 * The live Menu Bar sidebar model.
 *
 * Built-in folder IDs are `open-tabs`, `recent-files`, `tools-editors`, and `script-library`.
 * Configured user-folder IDs are live and are listed by `folders`.
 */
export interface IMenuBar {
    /**
     * Whether the Menu Bar is open. The backdrop remains in the DOM while closed and is CSS-hidden,
     * so use this property rather than element presence to determine openness.
     */
    readonly isOpen: boolean;
    /** Current built-in and configured user-folder records. */
    readonly folders: readonly IMenuBarFolder[];
    /** The currently selected live folder record. */
    readonly selected: IMenuBarFolder;
    /**
     * Open the Menu Bar, optionally selecting a folder by its ID (not its display label or path).
     * Omit the argument to open without changing selection.
     */
    open(folderId?: string): void;
    /** Close the Menu Bar; calling this when already closed is safe. */
    close(): void;
}

/**
 * Automation host for Persephone's own application window and its active page.
 * Page opening and switching belongs to `app.pages` and `app.pages.showPage(...)`;
 * this host intentionally has no browser navigation or tab operations.
 */
export interface IWindowScreen extends Omit<IAutomationMethods, "snapshot" | "click" | "clickAt" | "mouseDown" | "mouseMove" | "mouseUp" | "wheel" | "drag" | "dragTo" | "evaluate" | "screenshot" | "networkRequests" | "waitForResponse" | "consoleMessages" | "pageErrors"> {
    /** Shared recording controls for Persephone's visible window, active page, or editor area. */
    readonly recording: IWindowRecording;
    /**
     * Get the app-window snapshot; `root`, `interactive`, `maxNodes`, and `maxChars` narrow or bound the tree.
     * `values: false` leaves field values out; recognized password fields are always masked.
     */
    snapshot(options?: { tabId?: string; root?: IBrowserElementLocator; interactive?: boolean; maxNodes?: number; maxChars?: number; values?: boolean }): Promise<string>;
    /** Click an app-window element; hoverFirst defaults true, but the app window does not force CSS pseudo state. */
    click(locator: IBrowserElementLocator, options?: IWindowScreenClickOptions): Promise<void>;
    /** Trusted click at app-window renderer viewport CSS pixels from the top-left. */
    clickAt(position: { x: number; y: number }): Promise<void>;
    /** Press a button (left by default) at an app locator or renderer viewport CSS point; it stays held until mouseUp. */
    mouseDown(target: IBrowserPointerTarget, options?: IWindowScreenPointerOptions): Promise<void>;
    /** Move with locator actionability while preserving held-button state. */
    mouseMove(target: IBrowserPointerTarget, options?: IWindowScreenMouseMoveOptions): Promise<void>;
    /** Release the selected held button at target or the last tracked pointer point. */
    mouseUp(target?: IBrowserPointerTarget, options?: IWindowScreenPointerOptions): Promise<void>;
    /** Send trusted wheel deltas in CSS pixels at target or the last tracked point. */
    wheel(delta: IBrowserWheelDelta, target?: IBrowserPointerTarget, options?: IWindowScreenWheelOptions): Promise<void>;
    /** Drag one app-window element onto another. An HTML5 drag-and-drop (a draggable source, such as an Explorer row) is not supported in the app window and fails with an error; use the panel's own commands instead. */
    drag(source: IBrowserElementLocator, destination: IBrowserDragDestination, options?: IBrowserDragOptions): Promise<void>;
    /** Drag between app-window viewport CSS pixel coordinates using the shared drag dispatch. */
    dragTo(points: { from: { x: number; y: number }; to: { x: number; y: number } }, timing?: { steps?: number; holdMs?: number }): Promise<void>;
    /** Run JavaScript in the app window and return the result. */
    evaluate(expression: string | IBrowserEvaluateFunction, options?: IBrowserEvaluateOptions): Promise<unknown>;
    /** Capture the app window as a PNG; unavailable sessions return undefined. */
    screenshot(options?: IBrowserScreenshotOptions): Promise<IBrowserScreenshot | undefined>;
    /** Get recorded network requests for the app-window target. */
    networkRequests(options?: { tabId?: string }): Promise<IBrowserNetworkRequest[]>;
    /** Wait for a matching completed response from the app window or an owned existing iframe. A string is the exact URL, a glob or a `/path`. */
    waitForResponse(urlOrRegex: string | RegExp | { regex: string; flags?: string }, options?: IBrowserResponseWaitOptions): Promise<IBrowserResponse>;
    /** Read console messages from Persephone's top-level renderer. */
    consoleMessages(options?: { tabId?: string; since?: number; level?: IBrowserConsoleLevel }): Promise<IBrowserConsoleMessage[]>;
    /** Read uncaught exceptions from Persephone's top-level renderer. */
    pageErrors(options?: { tabId?: string }): Promise<IBrowserPageError[]>;
}

export type WindowRecordingRegion = "window" | "page" | "editor";
export interface IWindowRecordingResult {
    readonly path: string;
    readonly durationMs: number;
    readonly mimeType: string;
    readonly width: number;
    readonly height: number;
    readonly stoppedBy: "user" | "agent" | "page-closed" | "window-close" | "error";
    /** Set when the recording is cut short or could not be renamed. */
    readonly warning?: string;
}
export interface IWindowRecording {
    /** Prepare and immediately start a video-only recording. Agent recordings stay closed by default. */
    start(options: { region: WindowRecordingRegion; openPlayer?: boolean; hideStatusChrome?: boolean }): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    /** Finalize and return the recording path, duration, MIME type, and dimensions. */
    stop(): Promise<IWindowRecordingResult>;
    cancel(): Promise<void>;
    readonly state: {
        readonly status: "idle" | "ready" | "recording" | "paused";
        readonly elapsedMs: number;
        readonly region?: WindowRecordingRegion;
        readonly hideStatusChrome?: boolean;
        readonly last?: IWindowRecordingResult;
    };
}

export interface IGlobalMuteSnapshot {
    revision: number;
    active: boolean;
    holders: string[];
    contents: Array<{ id: number; type: string; localMuted: boolean; effectiveMuted: boolean }>;
}

/** Display geometry uses device-independent pixels; indexes are snapshot positions. */
export interface IWindowDisplay {
    readonly index: number;
    readonly id: number;
    readonly bounds: { x: number; y: number; width: number; height: number };
    readonly workArea: { x: number; y: number; width: number; height: number };
    readonly scaleFactor: number;
    readonly primary: boolean;
    readonly current: boolean;
    readonly label?: string;
}

export type WindowDisplayTarget = number | "primary" | "largest" | "smallest" | "other";
export interface IWindowMoveResult {
    display: number;
    bounds: { x: number; y: number; width: number; height: number };
    maximized: boolean;
    fullscreen: boolean;
}

export interface IWindow {
    /** Whether Keep Screen Awake is enabled app-wide for this run. */
    readonly keepScreenAwake: boolean;
    /** Read a fresh display snapshot. Indexes and IDs can change when displays are reconfigured. */
    getDisplays(): Promise<readonly IWindowDisplay[]>;
    /** Move using a fresh display snapshot. A video already in fullscreen goes fullscreen again on the new display. */
    moveToDisplay(target: WindowDisplayTarget, options?: { maximize?: boolean; fullscreen?: boolean }): Promise<IWindowMoveResult>;
    /** Set host fullscreen; false also exits guest HTML fullscreen. */
    setFullScreen(on: boolean): Promise<{ fullscreen: boolean }>;
    /** Read the actual native fullscreen state, including guest fullscreen. */
    getFullScreen(): Promise<boolean>;
    /** Read global mute leases and actual managed webContents mute states across all windows. */
    getGlobalMuteSnapshot(): Promise<IGlobalMuteSnapshot>;
    /** Release all board mute leases across all application windows. */
    releaseAllGlobalMute(): Promise<IGlobalMuteSnapshot>;
    // ── Window actions ───────────────────────────────────────────────

    /** Minimize the window to the taskbar. */
    minimize(): void;

    /** Maximize the window. */
    maximize(): void;

    /** Restore the window from maximized/minimized state. */
    restore(): void;

    /** Close the window. */
    close(): void;

    /** Toggle between maximized and restored state. */
    toggleWindow(): void;

    // ── Window state ─────────────────────────────────────────────────

    /** Whether the window is currently maximized. Updated reactively. */
    readonly isMaximized: boolean;

    // ── Menu bar ─────────────────────────────────────────────────────

    /** Whether the menu bar (sidebar) is currently open. */
    readonly menuBarOpen: boolean;

    /** The live Menu Bar model, including folder discovery, selection, and controls. */
    readonly menuBar: IMenuBar;

    /**
     * Persephone's own window automation host. Open and switch pages through `pages` and
     * `pages.showPage(...)`, not browser navigation or tab methods.
     */
    readonly screen: IWindowScreen;

    /** Toggle the menu bar (sidebar) open/closed. */
    toggleMenuBar(): void;

    /** Open the sidebar, optionally selecting a panel by ID; unknown strings remain lenient. */
    openMenuBar(panelId?: string): void;

    // ── Zoom ─────────────────────────────────────────────────────────

    /**
     * Zoom in or out.
     * @param delta Positive to zoom in, negative to zoom out (e.g., 1 or -1).
     */
    zoom(delta: number): void;

    /** Reset zoom to 100%. */
    resetZoom(): void;

    /** Current zoom level (step value). 0 = 100%. Updated reactively. */
    readonly zoomLevel: number;

    // ── Multi-window ─────────────────────────────────────────────────

    /**
     * Open a new application window.
     * @param filePath Optional file to open in the new window.
     * @returns The new window's index.
     */
    openNew(filePath?: string): Promise<number>;

    // ── Window identity ───────────────────────────────────────────

    /** Zero-based index of this window among all application windows. */
    readonly windowIndex: number;
}
