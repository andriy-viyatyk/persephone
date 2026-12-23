import type { WebContents } from "electron";
import { browserGuests } from "../browser/BrowserGuestRegistry";
import { unseenMode } from "../windows/unseen-mode";
import { isNeutralSessionUrl, isUrlWithinSessionHosts } from "../../shared/browser-session/session-hosts";

export interface BrowserSessionNavigationLockHooks {
    isVisible: () => boolean;
    hosts: () => readonly string[];
    onBlocked: (url: string) => void;
    onNavigated: (url: string) => void;
    onTitle: (title: string) => void;
}

/** One job: observe the guests of one session window, keep them running, and cancel off-host navigation while hidden. */
export class BrowserSessionNavigationLock {
    private readonly seen = new WeakSet<WebContents>();
    private readonly detachers = new Map<WebContents, () => void>();
    private readonly unsubscribe: () => void;
    private disposed = false;

    constructor(private readonly host: WebContents, private readonly hooks: BrowserSessionNavigationLockHooks) {
        this.unsubscribe = browserGuests.subscribeAttachments((attachment) => {
            const guest = attachment.webContents;
            if (attachment.type === "detach") {
                this.forget(guest);
                return;
            }
            if (browserGuests.getByWebContents(guest)?.senderWebContents !== this.host) return;
            // The first load is not checked: a window becomes visible only after it, and a hidden session may pass
            // through a sign-in host on it.
            guest.once("dom-ready", () => this.watch(guest));
        });
    }

    dispose(): void {
        this.disposed = true;
        this.unsubscribe();
        for (const detach of [...this.detachers.values()]) detach();
        this.detachers.clear();
    }

    private forget(guest: WebContents): void {
        this.detachers.get(guest)?.();
        this.detachers.delete(guest);
    }

    private blocked(url: string): boolean {
        return !this.hooks.isVisible() && !isNeutralSessionUrl(url) && !isUrlWithinSessionHosts(url, this.hooks.hosts());
    }

    private watch(contents: WebContents): void {
        if (this.disposed || contents.isDestroyed() || this.seen.has(contents)) return;
        this.seen.add(contents);
        contents.setBackgroundThrottling(false);
        unseenMode.keepGuestVisible(contents);

        // The navigation the will-* handlers last refused, so the backstop does not stop or report it a second time.
        let refusedUrl: string | undefined;
        const refuse = (details: { url: string; isMainFrame: boolean; preventDefault: () => void }): void => {
            if (!details.isMainFrame || !this.blocked(details.url)) return;
            details.preventDefault();
            refusedUrl = details.url;
            this.hooks.onBlocked(details.url);
        };
        const onFrameNavigate = (details: Electron.Event<Electron.WebContentsWillFrameNavigateEventParams>): void => refuse(details);
        const onRedirect = (details: Electron.Event<Electron.WebContentsWillRedirectEventParams>): void => refuse(details);
        // Backstop for history navigation, which emits no will-* event. A renderer-initiated navigation reports
        // did-start-navigation BEFORE will-frame-navigate, and stopping a navigation from inside its own
        // did-start-navigation crashes the main process (EPIC-221 live check), so the stop is deferred one turn:
        // by then will-frame-navigate has refused a script navigation, and only a history navigation is left to stop.
        const onStart = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
            if (!details.isMainFrame || details.isSameDocument || !this.blocked(details.url)) return;
            const url = details.url;
            refusedUrl = undefined;
            setImmediate(() => {
                if (contents.isDestroyed() || refusedUrl === url || !this.blocked(url)) return;
                contents.stop();
                this.hooks.onBlocked(url);
            });
        };
        const onNavigate = (_event: Electron.Event, url: string): void => this.hooks.onNavigated(url);
        const onInPage = (_event: Electron.Event, url: string, isMainFrame: boolean): void => { if (isMainFrame) this.hooks.onNavigated(url); };
        const onTitle = (_event: Electron.Event, title: string): void => this.hooks.onTitle(title);

        contents.on("will-frame-navigate", onFrameNavigate);
        contents.on("will-redirect", onRedirect);
        contents.on("did-start-navigation", onStart);
        contents.on("did-navigate", onNavigate);
        contents.on("did-navigate-in-page", onInPage);
        contents.on("page-title-updated", onTitle);
        this.detachers.set(contents, () => {
            if (contents.isDestroyed()) return;
            contents.removeListener("will-frame-navigate", onFrameNavigate);
            contents.removeListener("will-redirect", onRedirect);
            contents.removeListener("did-start-navigation", onStart);
            contents.removeListener("did-navigate", onNavigate);
            contents.removeListener("did-navigate-in-page", onInPage);
            contents.removeListener("page-title-updated", onTitle);
        });
        // The watch starts after the first document has committed, so its did-navigate and title events can
        // precede this watch: report what is already loaded.
        const url = contents.getURL();
        if (url && !isNeutralSessionUrl(url)) this.hooks.onNavigated(url);
        const title = contents.getTitle();
        if (title && title !== url) this.hooks.onTitle(title);
    }
}
