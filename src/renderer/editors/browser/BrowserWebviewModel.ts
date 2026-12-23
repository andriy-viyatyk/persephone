import { PAGE_ZOOM_DEFAULT, PAGE_ZOOM_STEP, clampPageZoom, isValidPageZoom } from "../../../shared/browser-zoom";
import { type BrowserEvent, type BrowserPermissionPromptData, type BrowserRegisterRequest } from "../../../ipc/browser-ipc";
import { Subscription, browserUrlChanged, type BrowserUrlEvent } from "../../core/state/events";
import { DEFAULT_URL } from "./browser-state";
import { formatGuestIdentity } from "../../../shared/browser-guest-identity";
import type { BrowserEditor } from "./BrowserEditor";
import { showBrowserContextMenu } from "./webview-context-menu";
import { BrowserGuestMessageRouter } from "./BrowserGuestMessageRouter";
import { BrowserExclusiveAccessModel } from "./BrowserExclusiveAccessModel";
import { BrowserWebviewReadiness } from "./BrowserWebviewReadiness";

/**
 * Manages webview references, IPC event handling, context menu, and guest operations.
 */
export class BrowserWebviewModel {
    readonly model: BrowserEditor;
    /** Map from internal tab ID to webview element. */
    private readonly webviewRefs = new Map<string, Electron.WebviewTag>();
    private readonly readiness = new BrowserWebviewReadiness();
    private readonly detachGuest = new Map<string, () => void>();
    private readonly registeredGuests = new Set<string>();
    private readonly pendingLoads = new Map<string, string>();
    private readonly initialNavigationHeld = new Set<string>();
    /** Fired after a guest is removed from a tab (tab closed, view unmounted, editor disposed). Not "tab released": the tab may live on. */
    readonly guestDetached = new Subscription<string>();
    readonly guestMessages: BrowserGuestMessageRouter;
    readonly exclusiveAccess: BrowserExclusiveAccessModel;
    attach(tabId: string, webview: Electron.WebviewTag): void {
        this.detachGuest.get(tabId)?.();
        this.detachGuest.delete(tabId);
        this.registeredGuests.delete(tabId);
        this.pendingLoads.delete(tabId);
        this.webviewRefs.set(tabId, webview);
        const onDomReady = (): void => {
            if (this.get(tabId) !== webview) return;
            const request: BrowserRegisterRequest = {
                tabId: this.model.id,
                pageId: this.model.page?.id,
                internalTabId: tabId,
                webContentsId: webview.getWebContentsId(),
                zoomPercent: this.model.findTab(tabId)?.zoomPercent ?? PAGE_ZOOM_DEFAULT,
            };
            this.model.guest.register(request);
            this.readiness.markLoaded(tabId);
            this.registeredGuests.add(tabId);
            const pendingUrl = this.pendingLoads.get(tabId);
            if (pendingUrl !== undefined && !this.initialNavigationHeld.has(tabId)) {
                this.pendingLoads.delete(tabId);
                this.loadReady(webview, pendingUrl);
            }
            const tab = this.model.findTab(tabId);
            if (tab?.muted || this.model.state.get().pageMuted) this.model.guest.setMuted(tabId, true);
            this.model.pageRemote.onReady(tabId);
            this.model.siteExtensions.onDocumentReady(tabId);
        };
        webview.addEventListener("dom-ready", onDomReady);
        this.detachGuest.set(tabId, () => webview.removeEventListener("dom-ready", onDomReady));
    }
    holdInitialNavigation(tabId: string): void { this.initialNavigationHeld.add(tabId); }
    private isInitialNavigationHeld(tabId: string): boolean { return this.initialNavigationHeld.has(tabId); }
    releaseInitialNavigation(tabId: string, intendedUrl: string): void {
        this.initialNavigationHeld.delete(tabId);
        const url = this.pendingLoads.get(tabId) ?? intendedUrl;
        const webview = this.get(tabId);
        if (!webview) { this.pendingLoads.set(tabId, url); return; }
        this.pendingLoads.delete(tabId);
        // A held webview was created without `src`, and a guest with no `src` never fires
        // `dom-ready`, so the first navigation is the `src` assignment itself.
        if (this.isReady(tabId)) this.loadReady(webview, url);
        else {
            const identity = formatGuestIdentity({ editorId: this.model.id, internalTabId: tabId, pageId: this.model.page?.id });
            if (identity) webview.setAttribute("webpreferences", identity); // main reads it when `src` attaches the guest
            webview.src = url;
        }
    }
    /** Remove the exact guest owned by a view, then announce it on `guestDetached`. */
    detach(tabId: string, webview: Electron.WebviewTag): boolean {
        if (this.get(tabId) !== webview) return false;
        this.webviewRefs.delete(tabId);
        this.pendingLoads.delete(tabId);
        this.initialNavigationHeld.delete(tabId);
        this.detachGuest.get(tabId)?.();
        this.detachGuest.delete(tabId);
        if (this.registeredGuests.delete(tabId)) this.model.guest.unregister(tabId);
        this.guestDetached.send(tabId);
        this.readiness.release(tabId);
        return true;
    }
    get(tabId: string): Electron.WebviewTag | undefined {
        return this.webviewRefs.get(tabId);
    }
    isReady(tabId: string): boolean {
        return this.readiness.isReady(tabId);
    }
    load(tabId: string, url: string): void {
        const webview = this.get(tabId);
        if (!webview) return;
        this.model.guest.noteNavigation(tabId, { kind: "load", url });
        if (this.initialNavigationHeld.has(tabId)) { this.pendingLoads.set(tabId, url); return; }
        if (!this.isReady(tabId)) { this.pendingLoads.set(tabId, url); return; }
        this.loadReady(webview, url);
    }
    private loadReady(webview: Electron.WebviewTag, url: string): void {
        if (webview.getURL() !== url) void webview.loadURL(url).catch((): void => undefined);
    }
    isRegistered = (tabId: string): boolean => this.registeredGuests.has(tabId);
    isVisible(tabId: string): boolean {
        const webview = this.get(tabId);
        if (!webview?.isConnected || !webview.getClientRects().length || !webview.offsetWidth || !webview.offsetHeight) {
            return false;
        }
        return true;
    }

    waitForLoaded(id: string): Promise<void> {
        return this.readiness.waitForLoaded(id);
    }
    clearLoadedWaiters(id: string): void {
        this.readiness.clearLoadedWaiters(id);
    }
    markLoaded(id: string): void {
        this.readiness.markLoaded(id);
    }

    constructor(model: BrowserEditor) {
        this.model = model;
        this.guestMessages = new BrowserGuestMessageRouter(model);
        this.exclusiveAccess = new BrowserExclusiveAccessModel(model);
        model.tabReleased.subscribe((tabId) => { this.pendingLoads.delete(tabId); this.initialNavigationHeld.delete(tabId); });
    }

    /** Get the active tab's webview element. */
    getActiveWebview = (): Electron.WebviewTag | undefined => {
        const { activeTabId } = this.model.state.get();
        return this.get(activeTabId);
    };

    goBack = () => {
        const tabId = this.model.state.get().activeTabId;
        if (this.isInitialNavigationHeld(tabId)) return;
        this.model.guest.noteNavigation(tabId, { kind: "back" });
        this.getActiveWebview()?.goBack();
    };

    goForward = () => {
        const tabId = this.model.state.get().activeTabId;
        if (this.isInitialNavigationHeld(tabId)) return;
        this.model.guest.noteNavigation(tabId, { kind: "forward" });
        this.getActiveWebview()?.goForward();
    };

    reloadOrStop = () => {
        const wv = this.getActiveWebview();
        if (!wv) return;
        if (this.isInitialNavigationHeld(this.model.state.get().activeTabId)) return;
        if (this.model.activeTab?.loading) {
            this.resetTranslationForReload();
            wv.stop();
        } else {
            this.reload();
        }
    };

    /** Hard reload (ignore cache) the active tab, bypassing any beforeunload
     *  guard prompt. Routed through the main process so the bypass flag is
     *  armed atomically with the reload (see browser-service.ts). */
    hardReload = () => {
        const { activeTabId } = this.model.state.get();
        if (this.isInitialNavigationHeld(activeTabId)) return;
        if (!this.get(activeTabId)) return;
        this.resetTranslationForReload(activeTabId);
        this.model.siteExtensions.onNavigationStarted(activeTabId, true, false);
        this.model.guest.hardReload(activeTabId);
    };

    openDevTools = () => {
        this.getActiveWebview()?.openDevTools();
    };

    init = () => {
        this.eventUnsubscribe = this.model.guest.onEvent(this.handleBrowserEvent);
    };

    dispose = () => {
        this.eventUnsubscribe?.();
        this.eventUnsubscribe = undefined;
        for (const [tabId, webview] of this.webviewRefs) this.detach(tabId, webview);
        this.guestDetached.dispose();
    };

    private eventUnsubscribe?: () => void;

    /** Reload the active tab, even while it is still loading (unlike `reloadOrStop`). */
    reload = () => {
        const wv = this.getActiveWebview();
        if (!wv || this.isInitialNavigationHeld(this.model.state.get().activeTabId)) return;
        this.resetTranslationForReload();
        this.model.siteExtensions.onNavigationStarted(this.model.state.get().activeTabId, true, false);
        this.model.guest.noteNavigation(this.model.state.get().activeTabId, { kind: "reload" });
        wv.reload();
    };

    private resetTranslationForReload(internalTabId = this.model.state.get().activeTabId): void {
        this.model.translation.onReloadStart(internalTabId);
    }

    private applyNavigation = (
        internalTabId: string,
        data: { url?: string; canGoBack?: boolean; canGoForward?: boolean },
        inPage: boolean,
    ) => {
        const previousUrl = this.model.findTab(internalTabId)?.url;
        const url = data.url || "";
        if (internalTabId === this.model.state.get().activeTabId) {
            if (!inPage && this.model.find.state.get().findBarVisible) this.model.find.close();
        }
        this.model.navigation.commitNavigation(internalTabId, url, {
            canGoBack: data.canGoBack,
            canGoForward: data.canGoForward,
            ...(!inPage ? { favicon: this.model.tabs.getCachedFavicon(url) } : {}),
        });
        let handled = false;
        if (data.url) {
            const event: BrowserUrlEvent = { url: data.url };
            browserUrlChanged.send(event);
            handled = !!event.handled;
            if (handled) this.restoreClaimedNavigation(internalTabId, previousUrl, data.canGoBack);
        }
        if (!handled) this.model.navigation.addNavHistory(internalTabId, url);
        if (!inPage) this.model.bookmarks.shiftTrackedImages(internalTabId);
    };

    private restoreClaimedNavigation(
        internalTabId: string,
        previousUrl: string | undefined,
        _reportedCanGoBack: boolean | undefined,
    ): void {
        if (!this.model.state.get().tabs.some((tab) => tab.id === internalTabId)) return;
        const webview = this.get(internalTabId);
        if (webview && this.isReady(internalTabId) && !this.isInitialNavigationHeld(internalTabId)) {
            let canGoBack: boolean;
            try {
                canGoBack = webview.canGoBack();
            } catch {
                canGoBack = false;
            }
            if (canGoBack) {
                webview.goBack();
                return;
            }
            if (previousUrl) {
                webview.loadURL(previousUrl).catch((): void => undefined);
                return;
            }
            webview.loadURL(DEFAULT_URL).catch((): void => undefined);
            return;
        }
        // A guest with no finished document has no page to return to: previousUrl is the address being loaded,
        // and loading it again would redirect to the claim again.
        if (webview) this.load(internalTabId, DEFAULT_URL);
        else this.model.navigation.setFutureUrl(internalTabId, previousUrl || DEFAULT_URL);
    }

    setTabZoom = (internalTabId: string, zoomPercent: number): void => {
        if (!isValidPageZoom(zoomPercent)) return;
        if (!this.model.state.get().tabs.some((tab) => tab.id === internalTabId)) return;
        this.model.updateTab(internalTabId, { zoomPercent });
        void this.model.guest.setZoom(internalTabId, zoomPercent);
    };

    private handleBrowserEvent = async (
        _event: Electron.IpcRendererEvent,
        browserEvent: BrowserEvent,
    ) => {
        const pageTabId = this.model.id;
        if (browserEvent.tabId !== pageTabId) return;
        const { internalTabId, type, data } = browserEvent;

        switch (type) {
            case "zoom-intent": {
                const tab = this.model.findTab(internalTabId);
                if (!tab || !data.zoomIntent) break;
                const value = data.zoomIntent === "reset" ? PAGE_ZOOM_DEFAULT : clampPageZoom(tab.zoomPercent + (data.zoomIntent === "in" ? PAGE_ZOOM_STEP : -PAGE_ZOOM_STEP));
                this.setTabZoom(internalTabId, value);
                break;
            }
            case "did-navigate": {
                this.model.translation.onNavigation(internalTabId);
                const touched = this.model.pageRemote.onNavigation(internalTabId);
                this.model.siteExtensions.onNavigation(internalTabId);
                this.applyNavigation(internalTabId, data, false);
                this.model.pageRemote.onNavigationApplied(touched, data.url);
                break;
            }
            case "did-navigate-in-page": {
                this.applyNavigation(internalTabId, data, true);
                this.model.pageRemote.onInPageNavigation(internalTabId, data.url);
                break;
            }
            case "did-start-loading":
                this.model.pageRemote.onLoadStart(internalTabId);
                // The injected-extension marker is not cleared here: did-start-loading also fires
                // for frame and same-document loads, where the injected script keeps running. A new
                // document arrives through did-navigate, which advances the site document id.
                this.model.updateTab(internalTabId, { loading: true });
                break;
            case "did-stop-loading":
                this.model.updateTab(internalTabId, { loading: false });
                this.model.pageRemote.onLoadStop(internalTabId);
                break;
            case "audio-state-changed":
                this.model.updateTab(internalTabId, { audible: !!data.audible });
                break;
            case "did-start-navigation": {
                this.model.siteExtensions.onNavigationStarted(internalTabId, data.isMainFrame, data.isSameDocument);
                this.model.prompts.clearTab(internalTabId, data.isSameDocument);
                break;
            }
            case "new-window":
            case "scheme-handoff": // a non-Chromium URL the page asked for; openLink sends it to the board-scheme hand-off
                if (data.url) this.model.pageLinks.openLink(data.url, internalTabId, "page");
                break;
            case "popups-blocked":
                this.model.prompts.countBlockedPopup(internalTabId, data.popupId); break;
            case "permission-request": {
                const prompt = data.permissionRequest as BrowserPermissionPromptData | undefined;
                if (prompt && this.model.state.get().tabs.some((tab) => tab.id === internalTabId)) {
                    this.model.prompts.enqueuePermission(prompt, internalTabId);
                }
                break;
            }
            case "permission-settled":
                if (data.requestId) this.model.prompts.withdrawPermission(data.requestId);
                break;
            case "ai-vision-signal":
                this.model.pageRemote.onSignal(internalTabId, data);
                break;
            case "context-menu": {
                if (this.model.automationMenuGuard.consume(internalTabId)) break;
                const webview = this.get(internalTabId);
                // The menu calls executeJavaScript, which throws before `dom-ready`.
                if (!webview || !this.isReady(internalTabId)) break;
                await showBrowserContextMenu({ model: this.model, webview, internalTabId, data });
                break;
            }
        }
    };

}
