import { BrowserWindow, type WebContents } from "electron";
import { codedError } from "../../shared/coded-error";
import { BROWSER_SESSION_ARG } from "../../shared/browser-session/session-window-arguments";
import { browserGuests } from "../browser/BrowserGuestRegistry";
import { browserPopups } from "../browser/BrowserPopupRegistry";
import { appRendererWebPreferences, loadRendererDocument } from "../windows/renderer-window";
import { requestRenderer, registerRendererRpcTarget } from "../ipc/renderer-rpc";
import { getAssetPath } from "../core/utils";

// Tuning constants for the session window.
const WINDOW_WIDTH = 1100;
const WINDOW_HEIGHT = 760;
const WINDOW_MIN_WIDTH = 480;
const WINDOW_MIN_HEIGHT = 320;
const READY_TIMEOUT_MS = 12_000;
const DISPOSE_TIMEOUT_MS = 2_000;

export interface BrowserSessionWindowCallbacks {
    /** The user closed the shown window (the OS "X"). */
    onUserClose: () => void;
    /** The renderer crashed or the window vanished without a close request. */
    onGone: () => void;
}

/** One job: one hidden-or-shown `BrowserWindow` hosting a session renderer, its close protocol and its title. */
export class BrowserSessionWindow {
    readonly window: BrowserWindow;
    readonly contents: WebContents;
    readonly ready: Promise<void>;
    private resolveReady: (() => void) | undefined;
    private rejectReady: ((error: Error) => void) | undefined;
    private readyTimer: ReturnType<typeof setTimeout> | undefined;
    private disposing = false;
    private readonly unregisterTarget: () => void;

    constructor(readonly sessionId: string, private readonly callbacks: BrowserSessionWindowCallbacks) {
        this.window = new BrowserWindow({
            show: false,
            width: WINDOW_WIDTH,
            height: WINDOW_HEIGHT,
            minWidth: WINDOW_MIN_WIDTH,
            minHeight: WINDOW_MIN_HEIGHT,
            frame: true,
            autoHideMenuBar: true,
            icon: getAssetPath("icon.png"),
            webPreferences: { ...appRendererWebPreferences([`${BROWSER_SESSION_ARG}${sessionId}`]), backgroundThrottling: false },
        });
        this.contents = this.window.webContents;
        this.window.setMenuBarVisibility(false);
        this.ready = new Promise<void>((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
        void this.ready.catch((): void => undefined);
        this.unregisterTarget = registerRendererRpcTarget(this.contents, this.ready);

        this.contents.setWindowOpenHandler(() => ({ action: "deny" }));
        // The host renderer document never navigates away (a dropped file or a stray link would replace the page host).
        const keepDocument = (event: Electron.Event): void => event.preventDefault();
        this.contents.on("will-navigate", keepDocument);
        this.contents.on("will-redirect", keepDocument);
        this.window.on("page-title-updated", (event) => event.preventDefault());
        this.window.on("close", (event) => {
            if (this.disposing) return;
            event.preventDefault();
            this.callbacks.onUserClose();
        });
        this.contents.once("render-process-gone", () => this.fail(codedError("refused", "The session window crashed."), true));
        this.window.once("closed", () => this.fail(codedError("refused", "The session window closed."), true));

        this.readyTimer = setTimeout(() => this.fail(codedError("timeout", "The session window did not become ready."), false), READY_TIMEOUT_MS);
        loadRendererDocument(this.window);
    }

    /** Called by the `browserSessionWindowReady` endpoint. */
    markReady(): void {
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.readyTimer = undefined;
        this.resolveReady?.();
        this.resolveReady = undefined;
    }

    setTitle(title: string): void {
        if (!this.window.isDestroyed()) this.window.setTitle(title);
    }

    showWindow(): void {
        if (this.window.isDestroyed()) return;
        this.window.show();
        this.window.moveTop();
        this.window.focus();
    }

    hideWindow(): void {
        if (this.window.isDestroyed()) return;
        this.window.hide();
        // Pop-ups are free windows, not children, so a hidden session would otherwise leave them on screen.
        for (const guest of browserGuests.forSender(this.contents)) browserPopups.closeOwned(guest.key, this.contents);
    }

    /** Asks the session renderer to release its page (2 s at most, failure ignored), then destroys the window. */
    async destroy(): Promise<void> {
        if (this.disposing) return;
        this.disposing = true;
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.rejectReady?.(codedError("timeout", "The session window was closed."));
        if (!this.contents.isDestroyed()) {
            try { await requestRenderer("browserSessionDispose", {}, { webContents: this.contents }, DISPOSE_TIMEOUT_MS); } catch { /* destroyed regardless */ }
        }
        this.unregisterTarget();
        // destroy() emits no close/unload/beforeunload for the page, so the page cannot veto it.
        if (!this.window.isDestroyed()) this.window.destroy();
    }

    private fail(error: Error, notifyGone: boolean): void {
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.readyTimer = undefined;
        this.rejectReady?.(error);
        this.rejectReady = undefined;
        if (notifyGone && !this.disposing) this.callbacks.onGone();
    }
}
