import { app, BrowserWindow, webContents, type WebContents, type WebFrameMain } from "electron";
import { BrowserChannel } from "../../ipc/browser-ipc";
import { guardedGuestIpcOn } from "../ipc/ipc-sender-guard";
import { browserGuests } from "./BrowserGuestRegistry";
import { isBrowserGuestContents, requireBrowserGuestPage } from "./page-owner";

/**
 * Electron-internal: a `<webview>` guest's top document gets non-configurable own
 * `document.visibilityState` / `document.hidden` properties, driven by this message, which Electron
 * sends with the embedder window's state ("hidden" when minimized or hidden). Page JavaScript cannot
 * override them, so the top document is kept visible here; the preload shim covers subframes.
 * Verified on Electron 44 (castlabs); re-check on every Electron upgrade (US-1757). If the internal
 * send method is missing, the override skips itself and the top document reports its real state.
 */
const GUEST_VISIBILITY_CHANNEL = "GUEST_INSTANCE_VISIBILITY_CHANGE";

type InternalSender = (channel: string, ...args: unknown[]) => unknown;
interface GuestInternals { _sendInternal?: InternalSender }

/**
 * Fans the process-owned unseen-mode state out to embedded browser guests. Delivery to subframes uses
 * `WebFrameMain.send` (frames run the preload because `nodeIntegrationInSubFrames` is on); a frame created after a
 * change asks at document start (`guestVisibilityRequest`) and gets the same message back.
 */
export class PageVisibilityOverride {
    private enabled = false;
    private unsubscribeAttachments: (() => void) | undefined;
    private readonly originalSenders = new WeakMap<WebContents, InternalSender>();
    private readonly pinned = new WeakSet<WebContents>();
    /** Attached browser guests, registered or not: a guest that has not reached `dom-ready` still gets changes. */
    private readonly guests = new Set<WebContents>();
    private warnedUnsupported = false;

    start(enabled: boolean): void {
        this.enabled = enabled;
        if (this.unsubscribeAttachments) return;
        // The top document is rewritten from registration (attach), and again for each of its documents.
        this.unsubscribeAttachments = browserGuests.subscribeAttachments((attachment) => {
            if (attachment.type !== "attach") return;
            this.wrapTopDocumentVisibility(attachment.webContents);
            if (this.enabled) this.sendTopDocumentVisibility(attachment.webContents);
        });
        app.on("web-contents-created", this.onWebContentsCreated);
        // Hosts and guests that already exist when the service starts.
        for (const contents of webContents.getAllWebContents()) {
            this.watchHost(contents);
            this.track(contents);
        }
    }

    /** Keeps one guest visible regardless of unseen mode (a hidden browser-session window): top document and frames. */
    pin(contents: WebContents): void {
        this.pinned.add(contents);
        this.wrapTopDocumentVisibility(contents);
        this.sendTopDocumentVisibility(contents);
        this.broadcast(contents);
    }

    setEnabled(enabled: boolean): void {
        if (this.enabled === enabled) return;
        this.enabled = enabled;
        for (const [, guest] of browserGuests.entries()) this.sendTopDocumentVisibility(guest.webContents);
        for (const contents of this.guests) this.broadcast(contents);
    }

    dispose(): void {
        this.unsubscribeAttachments?.();
        this.unsubscribeAttachments = undefined;
        app.removeListener("web-contents-created", this.onWebContentsCreated);
        this.guests.clear();
        this.enabled = false;
    }

    private keepsVisible(contents: WebContents): boolean {
        return this.enabled || this.pinned.has(contents);
    }

    private readonly onWebContentsCreated = (_event: Electron.Event, contents: WebContents): void => this.watchHost(contents);

    /** A guest is tracked once attached: only then is its `hostWebContents` known. */
    private watchHost(contents: WebContents): void {
        contents.on("did-attach-webview", (_attached, guest) => this.track(guest));
    }

    /** Starts serving one attached guest: remembers it and answers its frames' document-start requests. */
    private track(contents: WebContents): void {
        if (!isBrowserGuestContents(contents) || this.guests.has(contents)) return;
        this.guests.add(contents);
        contents.once("destroyed", () => this.guests.delete(contents));
        guardedGuestIpcOn(contents, BrowserChannel.guestVisibilityRequest, requireBrowserGuestPage,
            (event) => this.answerDocumentStart(contents, event.senderFrame));
    }

    private answerDocumentStart(contents: WebContents, frame: WebFrameMain | null): void {
        if (!frame || frame.isDestroyed()) return;
        this.sendToFrame(frame, this.keepsVisible(contents));
    }

    private broadcast(contents: WebContents): void {
        if (contents.isDestroyed() || !isBrowserGuestContents(contents)) return;
        const visible = this.keepsVisible(contents);
        for (const frame of contents.mainFrame.framesInSubtree) this.sendToFrame(frame, visible);
    }

    private sendToFrame(frame: WebFrameMain, visible: boolean): void {
        try {
            frame.send(BrowserChannel.guestVisibilityMode, visible);
        } catch {
            // the frame navigated away or was destroyed
        }
    }

    /** Rewrites Electron's embedder-visibility message to "visible" while unseen mode is on. */
    private wrapTopDocumentVisibility(contents: WebContents): void {
        if (contents.isDestroyed() || this.originalSenders.has(contents)) return;
        const internals = contents as unknown as GuestInternals;
        const original = internals._sendInternal;
        if (typeof original !== "function") {
            if (!this.warnedUnsupported) console.warn("[unseen-mode] Electron guest internals changed; webview top documents keep their real visibility.");
            this.warnedUnsupported = true;
            return;
        }
        this.originalSenders.set(contents, original);
        internals._sendInternal = (channel: string, ...args: unknown[]) => original.call(
            contents,
            channel,
            ...(channel === GUEST_VISIBILITY_CHANNEL && this.keepsVisible(contents) ? ["visible"] : args),
        );
        // Electron sends nothing to the documents of a guest attached while its window was hidden: push each one.
        contents.on("dom-ready", () => { if (this.keepsVisible(contents)) this.sendTopDocumentVisibility(contents); });
    }

    /** Pushes the current state now: "visible" while enabled, otherwise the embedder window's real state. */
    private sendTopDocumentVisibility(contents: WebContents): void {
        const original = this.originalSenders.get(contents);
        if (!original || contents.isDestroyed()) return;
        const embedder = contents.hostWebContents;
        const window = embedder && !embedder.isDestroyed() ? BrowserWindow.fromWebContents(embedder) : null;
        const real = window && window.isVisible() && !window.isMinimized() ? "visible" : "hidden";
        original.call(contents, GUEST_VISIBILITY_CHANNEL, this.keepsVisible(contents) ? "visible" : real);
    }
}
