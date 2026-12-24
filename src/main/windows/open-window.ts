import { globalMuteService } from "../media/global-mute-service";
import { browserGuests, reapplyBrowserGuestZoom } from "../browser/BrowserGuestRegistry";
import { HostFullscreenController } from "./host-fullscreen-controller";
import { BrowserWindow, nativeImage, type WebContents } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { EventApi, WindowCloseResolution } from "../../ipc/api-types";
import type { EventPayload } from "../../ipc/event-types";
import { sendRendererEvent } from "../../ipc/main/renderer-event-sender";
import { debounce, errMessage } from "../../shared/utils";
import { getAssetPath } from "../core/utils";
import { boardAppId, boardRelaunchCommand, boardWindowIconPath, writeBoardWindowIcon } from "../board/board-window-identity";
import { VoiceTypingController, type VoiceTypingState } from "./voice-typing-controller";
import { isWindows } from "../../shared/platform";
import { WindowGeometry } from "./window-geometry";
import { appRendererWebPreferences, loadRendererDocument } from "./renderer-window";
import { WindowReadiness } from "./window-readiness";
import { WindowClose } from "./window-close";

export type BoardHostRootLookup = (host: string) => string | undefined;

interface OpenWindowOptions {
    boardHostRootLookup?: BoardHostRootLookup;
}

export class OpenWindow {
    index = 0;
    window: BrowserWindow;
    hostFullscreen: HostFullscreenController;
    customSession = null as Electron.Session | null;
    readonly readiness = new WindowReadiness();
    private readonly closing = new WindowClose({
        readiness: this.readiness,
        ask: () => this.send("eBeforeQuit", { mayHide: this.mayHideOnClose?.() ?? false }),
        destroy: () => this.close(),
    });
    onClose?: (window: OpenWindow) => void;
    onCloseStart?: () => void;
    /** Whether this close may only hide the window (`eBeforeQuit`). */
    mayHideOnClose?: () => boolean;
    private readonly voiceTypingController = new VoiceTypingController((eventName, data) => this.send(eventName, data));
    private readonly boardHostRootLookup?: BoardHostRootLookup;
    private readonly geometry: WindowGeometry;

    boardRoot?: string;

    get boardIconPath(): string | undefined {
        return this.boardRoot ? boardWindowIconPath(this.boardRoot) : undefined;
    }

    async updateBoardIdentity(displayName: string, iconDataUrl: string): Promise<void> {
        if (!this.boardRoot) throw new Error("Board identity updates require a board-mode window.");
        if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 256) {
            throw new Error("Invalid board display name.");
        }
        const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(iconDataUrl);
        if (!match || match[1].length > 7_000_000) throw new Error("Invalid board icon data URL.");
        const image = nativeImage.createFromDataURL(iconDataUrl);
        const size = image.getSize();
        if (image.isEmpty() || size.width !== 256 || size.height !== 256) throw new Error("Board icons must be 256x256 PNG images.");
        this.window.setIcon(image);
        const iconPath = await writeBoardWindowIcon(this.boardRoot, image.toPNG());
        if (isWindows) this.window.setAppDetails({
            appId: boardAppId(this.boardRoot),
            relaunchCommand: boardRelaunchCommand(this.boardRoot),
            relaunchDisplayName: displayName.trim(),
            appIconPath: iconPath,
        });
    }

    constructor(position?: { x: number; y: number }, boardRoot?: string, options: OpenWindowOptions = {}) {
        this.boardRoot = boardRoot;
        this.boardHostRootLookup = options.boardHostRootLookup;
        this.geometry = new WindowGeometry(boardRoot);
        const bounds = this.geometry.initialBounds(position);

        this.window = new BrowserWindow({
            show: false,
            ...this.geometry.windowOptions(bounds),
            icon: getAssetPath("icon.png"),
            frame: false,
            webPreferences: appRendererWebPreferences(boardRoot ? [`--persephone-board-root=${encodeURIComponent(boardRoot)}`] : []),
        });

        this.hostFullscreen = new HostFullscreenController(this.window, browserGuests);
        this.hostFullscreen.watch();
        globalMuteService.register(this.window.webContents, "window");

        if (boardRoot) {
            const displayName = path.basename(boardRoot);
            if (isWindows) this.window.setAppDetails({
                appId: boardAppId(boardRoot),
                relaunchCommand: boardRelaunchCommand(boardRoot),
                relaunchDisplayName: displayName,
            });
        }

        this.geometry.deferShowUntilReady(this.window, bounds);

        this.window.webContents.on("render-process-gone", () => {
            this.readiness.markGone("The window's renderer is gone.");
            this.closing.rendererGone();
        });
        // A new document replaces the renderer only when a main-frame navigation commits.
        // `did-start-navigation` also fires for link clicks that `will-navigate` below cancels and
        // routes elsewhere; the renderer survives those and never sends `windowReady` again.
        this.window.webContents.on("did-navigate", () => {
            // Readiness first, so a restarted close handshake waits for the new document.
            this.readiness.documentReplaced();
            this.closing.documentReplaced();
        });
        // A failed load commits an error page, which emits no `did-navigate`. -3 is an aborted load.
        this.window.webContents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
            if (!isMainFrame || code === -3) return;
            this.readiness.markGone("The window failed to load.");
            this.closing.rendererGone();
        });

        // Every close is a request: the window goes through `close()`, which destroys it without this event.
        this.window.on("close", (event) => {
            event.preventDefault();
            this.onCloseStart?.();
            this.closing.request();
        });

        this.window.on("maximize", () => {
            this.send("eWindowMaximized", true);
        });

        this.window.on("unmaximize", () => {
            this.send("eWindowMaximized", false);
        });

        this.window.on("resize", () => {
            this.saveWindowSize();
        });

        this.window.on("move", () => {
            this.saveWindowSize();
        });

        this.window.webContents.on("before-input-event", (event, input) => {
            if (!this.window) return;

            this.voiceTypingController.handleInput(event, input, this.window.webContents, "app");

            if (input.control || input.meta) {
                if (input.key === "+" || input.key === "=") {
                    event.preventDefault();
                    const currentZoom = this.window.webContents.getZoomLevel();
                    this.window.webContents.setZoomLevel(currentZoom + 0.5);
                    reapplyBrowserGuestZoom(this.window.webContents);
                    this.send("eZoomChanged", currentZoom + 0.5);
                } else if (input.key === "-") {
                    event.preventDefault();
                    const currentZoom = this.window.webContents.getZoomLevel();
                    this.window.webContents.setZoomLevel(currentZoom - 0.5);
                    reapplyBrowserGuestZoom(this.window.webContents);
                    this.send("eZoomChanged", currentZoom - 0.5);
                } else if (input.key === "0") {
                    event.preventDefault();
                    this.window.webContents.setZoomLevel(0);
                    reapplyBrowserGuestZoom(this.window.webContents);
                    this.send("eZoomChanged", 0);
                }
            }
        });

        this.window.webContents.setWindowOpenHandler((details) => {
            let boardRoot: string | undefined;
            try {
                const referrer = new URL(details.referrer.url);
                if (referrer.protocol === "board:") boardRoot = this.boardHostRootLookup?.(referrer.host);
            } catch { /* Empty or malformed referrer is deliberately unattributed. */ }
            this.send("eOpenUrl", {
                url: details.url,
                ...(boardRoot ? { boardRoot } : {}),
                ...(!boardRoot ? { unattributedPopup: true } : {}),
            });
            return { action: "deny" };
        });

        this.window.webContents.on("will-navigate", (event, url) => {
            console.log("Navigating to:", url);

            if (url.startsWith("http://localhost") || url.startsWith("http://127.0.0.1")) {
                // Allow only the Vite dev server's own initial load (dev mode).
                // Any other http://localhost:<port> link is an external app —
                // route it through eOpenUrl so it doesn't replace the Persephone UI.
                if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
                    const uri = new URL(url);
                    const devUri = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
                    if (
                        uri.origin === devUri.origin &&
                        (uri.pathname === "/" || uri.pathname === "")
                    ) {
                        return;
                    }
                }
                event.preventDefault();
                this.send("eOpenUrl", { url });
                return;
            }

            if (url.startsWith("file://")) {
                const uri = new URL(url);
                const currentUrl = this.window.webContents.getURL();

                // Allow initial load of your index.html
                if (!currentUrl || currentUrl === "about:blank") {
                    return;
                }

                // Check if this is the main app file
                const currentUri = new URL(currentUrl);
                if (uri.pathname === currentUri.pathname) {
                    return; // Allow same-page navigation (unlikely but safe)
                }

                event.preventDefault();

                const filePath = fileURLToPath(url);
                this.send("eOpenFile", filePath);
                return;
            }

            // Allow navigation within your app protocols
            if (url.startsWith("app-asset://")) {
                return;
            }

            // Block and send to renderer for routing
            event.preventDefault();
            this.send("eOpenUrl", { url });
        });

        //: `will-navigate` above covers only the MAIN frame. A board renders in an
        // out-of-process subframe on a `board://<host>` origin; a stray link inside it (e.g.
        // an <a href="http://…"> in a rendered .docx) navigates the FRAME away from board://,
        // which can't load http — the frame goes blank (white screen). Subframe navigations
        // fire `will-frame-navigate`, not `will-navigate`, so guard them here: never let a
        // board frame leave its own origin, and route the intended URL through the normal
        // openRawLink pipeline (eOpenUrl → RendererEventsService.handleOpenUrl) so the click
        // still opens the link in a Persephone page / browser instead of dying silently.
        this.window.webContents.on("will-frame-navigate", (details) => {
            // The main frame is already handled by `will-navigate` above.
            if (details.isMainFrame) return;

            // Only guard frames that currently live on a board:// origin — other subframes
            // (dev iframes, etc.) keep their default behavior. `frame` may be null if the
            // frame was destroyed mid-navigation.
            const currentUrl = details.frame?.url ?? "";
            if (!currentUrl.startsWith("board://")) return;

            // Same-origin in-board navigation (board://<host>/other.html) is a legitimate,
            // supported path (BoardWebview re-handshakes on each load) — allow it. Anything
            // that leaves the board's origin would blank the frame → block + route.
            let currentOrigin = "";
            let targetOrigin = "";
            try {
                currentOrigin = new URL(currentUrl).origin;
                targetOrigin = new URL(details.url).origin;
            } catch {
                // Unparseable target → treat as external and block below.
            }
            if (targetOrigin && targetOrigin === currentOrigin) return;

            details.preventDefault();
            let boardRoot: string | undefined;
            try { boardRoot = this.boardHostRootLookup?.(new URL(currentUrl).host); } catch { /* no board origin */ }
            this.send("eOpenUrl", { url: details.url, ...(boardRoot ? { boardRoot } : {}) });
        });

        loadRendererDocument(this.window);
        this.geometry.showIfNotDeferred(this.window);

        // this.window.webContents.openDevTools();
    }

    send<K extends keyof EventApi>(eventName: K, data: EventPayload<K>): void {
        if (!this.window) {
            return;
        }
        sendRendererEvent(this.window.webContents, eventName, data);
    }

    /** The one reveal of an app window: show, restore, re-fit to the display, raise, focus. */
    focus = () => {
        if (this.window) {
            if (!this.window.isVisible()) {
                this.window.show();
            }
            if (this.window.isMinimized()) {
                this.window.restore();
            }
            this.geometry.refit(this.window);
            this.window.moveTop();
            this.window.focus();
        }
    };

    /** The renderer's answer to `eBeforeQuit`. `true`: the window may now be closed or hidden. */
    answerClose(outcome: WindowCloseResolution["outcome"]): boolean {
        return this.closing.answer(outcome);
    }

    /** Load the app again in a window whose renderer is gone. */
    reloadIfGone(): void {
        if (!this.window || !this.readiness.isGone) return;
        this.readiness.documentReplaced();
        loadRendererDocument(this.window);
    }

    close = () => {
        const win = this.window;
        if (!win) return;
        this.closing.end();
        this.readiness.markGone("The window closed.");
        this.window = null;
        try {
            this.voiceTypingController.clearSession();
            this.onClose?.(this);
        } catch (error) {
            console.warn(`Window ${this.index} close bookkeeping failed: ${errMessage(error)}`);
        } finally {
            win.destroy();
        }
    };

    saveWindowSize = debounce(() => this.geometry.save(this.window), 500);

    setVoiceTypingShortcuts(shortcut: string, translateShortcut: string): void {
        this.voiceTypingController.setShortcuts(shortcut, translateShortcut);
    }

    setVoiceTypingState(state: VoiceTypingState): void {
        this.voiceTypingController.setState(state);
    }

    handleGuestVoiceTypingInput(event: Electron.Event, input: Electron.Input, target: WebContents): void {
        this.voiceTypingController.handleInput(event, input, target, { kind: "guest", webContentsId: target.id });
    }

    async insertVoiceTypingText(
        sessionId: string,
        text: string,
        deferClipboard: boolean,
        isPrivateTarget: (target: Electron.WebContents) => boolean,
    ): Promise<{ copied: boolean }> {
        return this.voiceTypingController.insertText(sessionId, text, deferClipboard, isPrivateTarget);
    }
}
