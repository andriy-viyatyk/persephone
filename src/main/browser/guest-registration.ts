import { BrowserWindow, type WebContents } from "electron";
import { browserGuestKey } from "../../ipc/browser-ipc";
import { PAGE_ZOOM_DEFAULT } from "../../shared/browser-zoom";
import { GUEST_IDENTITY_KEY, parseGuestIdentity, type BrowserGuestIdentity } from "../../shared/browser-guest-identity";
import { isAppWindowContents } from "../ipc/ipc-sender-guard";
import { openWindows } from "../windows/open-windows";
import { BrowserGuest, type BrowserGuestHostHooks } from "./BrowserGuest";
import { browserGuests } from "./BrowserGuestRegistry";

/** What a guest needs from the window that owns its embedder. */
export function createGuestHostHooks(): BrowserGuestHostHooks {
    return {
        markGuestTransition: (guestSender) => {
            const win = BrowserWindow.fromWebContents(guestSender);
            if (win) openWindows.findByWindow(win)?.hostFullscreen.markGuestTransition(guestSender);
        },
        getHostFullscreenIntent: (guestSender) => {
            const win = BrowserWindow.fromWebContents(guestSender);
            if (!win) return false;
            const owner = openWindows.findByWindow(win);
            return owner ? owner.hostFullscreen.getHostFullscreenIntent() : !win.isDestroyed() && win.isFullScreen();
        },
        releaseHostFullscreen: (guestSender) => {
            const win = BrowserWindow.fromWebContents(guestSender);
            if (win) openWindows.findByWindow(win)?.hostFullscreen.releaseWindowFullscreen(guestSender);
        },
        forwardVoiceTypingInput: (parentWindow, inputEvent, input, guestContents) =>
            openWindows.findByWindow(parentWindow)?.handleGuestVoiceTypingInput(inputEvent, input, guestContents),
    };
}

/** Pairs each `will-attach-webview` of one embedder with its `did-attach-webview` (one synchronous call). */
export class GuestAttachPairing {
    private next: BrowserGuestIdentity | undefined;

    constructor(private readonly embedder: WebContents, private readonly hostHooks: BrowserGuestHostHooks) {
        embedder.on("did-attach-webview", (_event, guest) => {
            const identity = this.next;
            this.next = undefined;
            if (identity) registerGuest(embedder, guest, identity, hostHooks);
        });
    }

    /** Call for every attach: always removes the identity from the preferences and replaces the pending one. */
    expect(webPreferences: Electron.WebPreferences, browserPreload: boolean): void {
        const preferences = webPreferences as Record<string, unknown>;
        const raw = preferences[GUEST_IDENTITY_KEY];
        delete preferences[GUEST_IDENTITY_KEY];
        this.next = browserPreload && isAppWindowContents(this.embedder) ? parseGuestIdentity(raw) : undefined;
        if (browserPreload && !this.next) console.warn("[browser] page webview without a valid identity: not registered");
    }
}

/** Creates the one `BrowserGuest` of a guest, before its first request. */
function registerGuest(
    embedder: WebContents,
    contents: WebContents,
    identity: BrowserGuestIdentity,
    hostHooks: BrowserGuestHostHooks,
): void {
    if (contents.isDestroyed()) return;
    const key = browserGuestKey(identity.editorId, identity.internalTabId);
    const previous = browserGuests.get(key);
    // Another live window holds the key: keep its guest, and leave this one unregistered.
    if (previous && previous.senderWebContents !== embedder
        && !previous.senderWebContents.isDestroyed() && !previous.webContents.isDestroyed()) {
        console.warn("[browser] page webview key belongs to another window: not registered");
        return;
    }
    previous?.dispose();
    const guest = new BrowserGuest({
        key,
        tabId: identity.editorId,
        internalTabId: identity.internalTabId,
        pageId: identity.pageId,
        webContents: contents,
        senderWebContents: embedder,
        zoomPercent: PAGE_ZOOM_DEFAULT,
        host: hostHooks,
    });
    browserGuests.register(guest);
    guest.attach();
    browserGuests.watchSender(embedder, () => {
        BrowserWindow.fromWebContents(embedder)?.on("blur", () => {
            for (const [, current] of browserGuests.entries()) {
                if (current.senderWebContents === embedder) current.releaseLostPress("window focus loss");
            }
        });
    });
    guest.applyZoom();
}
