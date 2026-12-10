import { randomUUID } from "node:crypto";
import { BrowserWindow, WebContents, WebFrameMain } from "electron";
import { BrowserChannel, BrowserEvent } from "../../ipc/browser-ipc";
import { errMessage } from "../../shared/utils";
import { getNavigationScheme, getPageOpenAction } from "../../shared/browser-navigation-policy";
import { destroyPopupWithNodeIntegration, guardPopupWindow, popupWindowOptions } from "./popup-policy";
import { desktopPlacement } from "../test-mode/desktop-placement";
import { BrowserPopupGate } from "./popup-gate";
import { BrowserUnloadGuard } from "./unload-guard";
import { UserActivation } from "./user-activation";

type AnyEventHandler = (...args: unknown[]) => void;
interface EventTarget {
    on(event: string, handler: AnyEventHandler): void;
    removeListener(event: string, handler: AnyEventHandler): void;
}
type Press = { x: number; y: number; button: "left" | "middle" | "right" };

export interface BrowserGuestHostHooks {
    markGuestTransition(sender: WebContents): void;
    getHostFullscreenIntent(sender: WebContents): boolean;
    releaseHostFullscreen(sender: WebContents): void;
}

export interface BrowserGuestHooks {
    host: BrowserGuestHostHooks;
    forwardVoiceTypingInput(parentWindow: BrowserWindow, event: Electron.Event, input: Electron.Input, guest: WebContents): void;
    settlePermissionRequests(contents: WebContents): void;
    clearNetworkLog(key: string): void;
    clearCdpTargetState(key: string): void;
    removeFromRegistry(guest: BrowserGuest): void;
    unregisterFromRegistry(guest: BrowserGuest): void;
    isCurrent(guest: BrowserGuest): boolean;
    registerPopup(window: BrowserWindow, rootKey: string, openerId: string, opener: WebContents, sender: WebContents, activation: UserActivation): string | undefined;
    sendPopupEvent(rootKey: string, sender: WebContents, type: BrowserEvent["type"], data: BrowserEvent["data"]): void;
}

export class BrowserGuest {
    readonly key: string;
    readonly tabId: string;
    readonly internalTabId: string;
    readonly pageId?: string;
    readonly webContents: WebContents;
    readonly senderWebContents: WebContents;
    readonly listeners: Array<{ event: string; handler: AnyEventHandler }> = [];
    readonly activation: UserActivation;
    readonly popups: BrowserPopupGate;
    readonly unload: BrowserUnloadGuard;
    htmlFullscreen = false;
    navigationGeneration = 0;
    pressed: Press | null = null;
    zoomPercent: number;
    private disposed = false;

    constructor(args: {
        key: string;
        tabId: string;
        internalTabId: string;
        pageId?: string;
        webContents: WebContents;
        senderWebContents: WebContents;
        zoomPercent: number;
        hooks: BrowserGuestHooks;
        /** The registration this one replaces for the same webContents (the renderer re-registers on every
         *  document): the page's gesture, popup grant and unload state carry over. */
        previous?: BrowserGuest;
    }) {
        this.key = args.key;
        this.tabId = args.tabId;
        this.internalTabId = args.internalTabId;
        this.pageId = args.pageId;
        this.webContents = args.webContents;
        this.senderWebContents = args.senderWebContents;
        this.zoomPercent = args.zoomPercent;
        this.hooks = args.hooks;
        this.activation = args.previous?.activation ?? new UserActivation();
        this.popups = args.previous?.popups ?? new BrowserPopupGate(args.webContents, this.activation);
        this.unload = args.previous?.unload ?? new BrowserUnloadGuard(args.webContents, args.senderWebContents);
    }

    private readonly hooks: BrowserGuestHooks;

    sendEvent(type: BrowserEvent["type"], data: BrowserEvent["data"]): void {
        try {
            if (!this.senderWebContents.isDestroyed()) {
                const event: BrowserEvent = { tabId: this.tabId, internalTabId: this.internalTabId, type, data };
                this.senderWebContents.send(BrowserChannel.event, event);
            }
        } catch {
            // Sender may be destroyed.
        }
    }

    applyZoom(): void {
        if (this.webContents.isDestroyed() || this.senderWebContents.isDestroyed()) return;
        this.webContents.setZoomFactor(this.senderWebContents.getZoomFactor() * this.zoomPercent / 100);
    }

    releaseLostPress(reason: string): void {
        const press = this.pressed;
        if (!press || this.webContents.isDestroyed()) return;
        this.pressed = null;
        console.log(`[browser] released a mouse press lost to ${reason} (${this.tabId}/${this.internalTabId})`);
        this.webContents.sendInputEvent({ type: "mouseUp", x: press.x, y: press.y, button: press.button, clickCount: 1 });
    }

    attach(): void {
        const contents = this.webContents as unknown as EventTarget;
        const rootKey = this.key;
        const rootSender = this.senderWebContents;
        const rootTabId = this.internalTabId;
        const rootContents = this.webContents;
        const hooks = this.hooks;
        const on = (event: string, handler: AnyEventHandler): void => {
            contents.on(event, handler);
            this.listeners.push({ event, handler });
        };

        on("did-navigate", (_event: Electron.Event, url: string) => {
            this.popups.onNavigated(url);
            this.sendEvent("did-navigate", { url, canGoBack: this.webContents.canGoBack(), canGoForward: this.webContents.canGoForward() });
        });
        on("did-navigate-in-page", (_event: Electron.Event, url: string, isMainFrame: boolean) => {
            if (isMainFrame) this.sendEvent("did-navigate-in-page", {
                url, canGoBack: this.webContents.canGoBack(), canGoForward: this.webContents.canGoForward(), isMainFrame,
            });
        });
        on("did-start-navigation", (_event: Electron.Event, url: string, inPlace: boolean, isMainFrame: boolean) => {
            if (!inPlace) this.navigationGeneration++;
            if (isMainFrame) {
                this.hooks.settlePermissionRequests(this.webContents);
                this.sendEvent("did-start-navigation", { url, isMainFrame, isSameDocument: inPlace });
            }
        });
        on("did-start-loading", () => this.sendEvent("did-start-loading", {}));
        on("did-stop-loading", () => {
            this.unload.clearBypass();
            this.sendEvent("did-stop-loading", {});
        });
        on("will-prevent-unload", (event: Electron.Event) => this.unload.handleWillPreventUnload(event));
        on("enter-html-full-screen", () => this.setHtmlFullscreen(true));
        on("leave-html-full-screen", () => this.setHtmlFullscreen(false));
        on("before-mouse-event", (_event: Electron.Event, mouse: Electron.MouseInputEvent) => this.trackPress(mouse));
        on("blur", () => this.releaseLostPress("focus loss"));
        on("audio-state-changed", (event: Electron.Event & { audible: boolean }) => {
            this.sendEvent("audio-state-changed", { audible: event.audible });
        });
        // Redirect and subframe scheme guards are attached when the guest is created
        // (`guardBrowserGuestAtCreation`); this listener adds the host hand-off for external schemes.
        on("will-navigate", (event: Electron.Event, url: string) => this.handleNavigation(event, url));
        on("context-menu", (event: Electron.Event, params: Electron.ContextMenuParams) => {
            event.preventDefault();
            this.sendEvent("context-menu", {
                linkURL: params.linkURL || undefined, srcURL: params.srcURL || undefined,
                mediaType: params.mediaType !== "none" ? params.mediaType : undefined,
                selectionText: params.selectionText || undefined, isEditable: params.isEditable || undefined,
                editFlags: params.editFlags, x: params.x, y: params.y,
            });
        });
        on("before-input-event", (event: Electron.Event, input: Electron.Input) => this.handleInput(event, input));
        this.webContents.setWindowOpenHandler(({ url, disposition, features }) => {
            const action = getPageOpenAction(url);
            if (action !== "open") {
                if (action === "handoff") this.handOffExternal(url);
                return { action: "deny" };
            }
            const tab = disposition === "foreground-tab" || disposition === "background-tab";
            if (!this.popups.allowOpen(tab ? "tabs" : "popups")) {
                this.sendEvent("popups-blocked", { url });
                return { action: "deny" };
            }
            if (tab) {
                this.releaseLostPress("a new tab");
                this.sendEvent("new-window", { url, disposition });
                return { action: "deny" };
            }
            const parentWindow = BrowserWindow.fromWebContents(this.senderWebContents) ?? undefined;
            return { action: "allow", overrideBrowserWindowOptions: popupWindowOptions(parentWindow?.getBounds(), features) };
        });
        on("zoom-changed", (event: Electron.Event, direction: "in" | "out") => {
            event.preventDefault();
            this.sendEvent("zoom-intent", { zoomIntent: direction });
        });
        on("did-create-window", (childWindow: BrowserWindow, details: Electron.DidCreateWindowDetails) => {
            if (destroyPopupWithNodeIntegration(childWindow, details)) return;
            this.releaseLostPress("a popup window");
            const sendPopupEvent = (type: BrowserEvent["type"], data: BrowserEvent["data"]): void =>
                hooks.sendPopupEvent(rootKey, rootSender, type, data);
            const registerPopup = (window: BrowserWindow, openerId: string, opener: WebContents, activation: UserActivation): string | undefined =>
                hooks.registerPopup(window, rootKey, openerId, opener, rootSender, activation);
            guardPopupWindow(childWindow, rootSender, sendPopupEvent, registerPopup, rootTabId, rootContents);
            desktopPlacement.showPlacedWindow(childWindow);
        });
        on("destroyed", () => this.hooks.unregisterFromRegistry(this));
    }

    private setHtmlFullscreen(on: boolean): void {
        this.htmlFullscreen = on;
        this.hooks.host.markGuestTransition(this.senderWebContents);
        if (!on) this.hooks.host.releaseHostFullscreen(this.senderWebContents);
    }

    private trackPress(mouse: Electron.MouseInputEvent): void {
        this.activation.noteMouse(mouse);
        if (mouse.type === "mouseDown") {
            this.pressed = { x: mouse.x, y: mouse.y, button: mouse.button ?? "left" };
        } else if (mouse.type === "mouseUp") {
            this.pressed = null;
        } else if (mouse.type === "mouseMove" && this.pressed) {
            this.pressed.x = mouse.x;
            this.pressed.y = mouse.y;
        }
    }

    private handleNavigation(event: Electron.Event, url: string): void {
        const scheme = getNavigationScheme(url);
        if (scheme === "invalid") return;
        if (scheme === "chromium") this.unload.noteIntent({ kind: "load", url });
        else if (scheme === "blocked") {
            event.preventDefault();
            this.sendEvent("did-start-navigation", { url, blocked: true });
        } else if (scheme === "external") {
            event.preventDefault();
            this.handOffExternal(url);
        }
    }

    /** Hand a page-requested non-Chromium URL to this tab's browser editor, only right after a user
     *  gesture; the editor opens a board-claimed scheme once the user allows it for the page's origin. */
    private handOffExternal(url: string): void {
        if (this.activation.consume()) this.sendEvent("scheme-handoff", { url });
    }

    handleInput(event: Electron.Event, input: Electron.Input): void {
        const parentWindow = BrowserWindow.fromWebContents(this.senderWebContents);
        if (parentWindow) this.hooks.forwardVoiceTypingInput(parentWindow, event, input, this.webContents);
        if (input.type !== "keyDown" || event.defaultPrevented) return;
        this.activation.noteKey(event, input);
        if (input.key === "Escape" && this.htmlFullscreen) {
            event.preventDefault();
            void this.exitFullscreen().catch((): void => undefined);
            return;
        }
        const keyLower = input.key.toLowerCase();
        if (input.control && !input.alt && !input.meta && ["=", "+", "-", "0"].includes(input.key)) {
            event.preventDefault();
            this.sendEvent("zoom-intent", { zoomIntent: input.key === "0" ? "reset" : input.key === "-" ? "out" : "in" });
            return;
        }
        if (input.key === "F5" || (keyLower === "r" && input.control)) {
            event.preventDefault();
            if (input.key === "F5" ? input.control : input.shift) {
                this.unload.armBypass();
                this.webContents.reloadIgnoringCache();
            } else {
                this.unload.noteIntent({ kind: "reload" });
                this.webContents.reload();
            }
        } else if (input.key === "F12") {
            event.preventDefault();
            this.webContents.openDevTools();
        } else if (input.alt && (input.key === "ArrowLeft" || input.key === "ArrowRight")) {
            event.preventDefault();
            this.unload.noteIntent({ kind: input.key === "ArrowLeft" ? "back" : "forward" });
            if (input.key === "ArrowLeft") this.webContents.navigationHistory.goBack();
            else this.webContents.navigationHistory.goForward();
        }
    }

    async enterFullscreen(selector?: string): Promise<{ fullscreen: boolean }> {
        const generation = this.navigationGeneration;
        const mainFrame = this.webContents.mainFrame;
        const frames = selector === undefined ? [mainFrame, ...mainFrame.framesInSubtree.filter(frame => frame !== mainFrame)] : [mainFrame];
        const token = randomUUID();
        let best: { frame: WebFrameMain; url: string; area: number; playing: boolean } | undefined;
        for (const frame of frames) {
            this.assertCurrent(generation);
            const code = `(() => {
                const selector = ${JSON.stringify(selector ?? "video")};
                const videoMode = ${selector === undefined};
                const nodes = Array.from(document.querySelectorAll(selector));
                let best = null;
                for (const element of nodes) {
                    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
                    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight || style.display === 'none' || style.visibility !== 'visible') continue;
                    const area = rect.width * rect.height, playing = videoMode && !element.paused && !element.ended;
                    if (!best || (playing && !best.playing) || (playing === best.playing && area > best.area)) best = { element, area, playing };
                }
                if (!best) return null;
                globalThis[${JSON.stringify(token)}] = best.element;
                return { area: best.area, playing: best.playing };
            })()`;
            let candidate: { area: number; playing: boolean } | null;
            try { candidate = await frame.executeJavaScript(code, true) as typeof candidate; }
            catch (error) {
                if (selector !== undefined) throw new Error(`Invalid selector or unavailable frame: ${errMessage(error)}`, { cause: error });
                continue;
            }
            if (candidate && (!best || (candidate.playing && !best.playing) || (candidate.playing === best.playing && candidate.area > best.area))) {
                best = { frame, url: frame.url, ...candidate };
            }
        }
        if (!best) throw new Error(selector === undefined ? "No visible video found" : "No visible element matches the selector");
        this.assertSelectedFrame(best, generation);
        const code = `(async () => {
            const element = globalThis[${JSON.stringify(token)}]; delete globalThis[${JSON.stringify(token)}];
            if (!element || !element.isConnected || element.ownerDocument !== document) throw new Error('Selected element is no longer available');
            if (!element.matches(${JSON.stringify(selector ?? "video")})) throw new Error('Selected element no longer matches');
            const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
            if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight || style.display === 'none' || style.visibility !== 'visible') throw new Error('Selected element is no longer visible');
            await element.requestFullscreen();
        })()`;
        try {
            await Promise.race([best.frame.executeJavaScript(code, true), new Promise((_, reject) => setTimeout(() => reject(new Error("Fullscreen request timed out")), 4000))]);
        } catch (error) {
            throw new Error(`Browser fullscreen failed: ${errMessage(error)}. If iframe permission is denied, click the player's fullscreen button using browser automation.`, { cause: error });
        }
        this.assertCurrent(generation);
        const deadline = Date.now() + 3000;
        while (!this.htmlFullscreen) {
            this.assertCurrent(generation);
            if (Date.now() >= deadline) throw new Error("Timed out waiting for browser fullscreen transition");
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        return { fullscreen: this.htmlFullscreen };
    }

    private assertCurrent(generation: number): void {
        if (this.disposed || !this.hooks.isCurrent(this) || this.webContents.isDestroyed() || this.navigationGeneration !== generation) {
            throw new Error("Browser tab navigated or closed");
        }
    }

    private assertSelectedFrame(best: { frame: WebFrameMain; url: string }, generation: number): void {
        this.assertCurrent(generation);
        if (!this.webContents.mainFrame.framesInSubtree.includes(best.frame) || best.frame.url !== best.url) {
            throw new Error("Browser tab or selected frame navigated during fullscreen selection");
        }
    }

    async exitHtmlFullscreen(): Promise<void> {
        if (!this.htmlFullscreen || this.webContents.isDestroyed()) return;
        const webContents = this.webContents;
        const sender = this.senderWebContents;
        const fallback = setTimeout(() => {
            if (!this.htmlFullscreen) return;
            const win = BrowserWindow.fromWebContents(sender);
            if (win && !win.isDestroyed() && !this.hooks.host.getHostFullscreenIntent(sender)) win.setFullScreen(false);
        }, 1000);
        try {
            await Promise.race([
                webContents.executeJavaScript("document.fullscreenElement ? document.exitFullscreen() : undefined", true),
                new Promise((_, reject) => setTimeout(() => reject(new Error("Browser fullscreen exit timed out")), 2500)),
            ]);
            if (this.disposed || !this.hooks.isCurrent(this)) throw new Error("Browser tab navigated or closed during fullscreen exit");
            const deadline = Date.now() + 2500;
            while (this.htmlFullscreen) {
                if (this.disposed || !this.hooks.isCurrent(this) || this.webContents !== webContents || this.webContents.isDestroyed()) {
                    throw new Error("Browser tab navigated or closed during fullscreen exit");
                }
                if (Date.now() >= deadline) throw new Error("Timed out waiting for browser fullscreen exit");
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        } finally {
            clearTimeout(fallback);
        }
    }

    async exitFullscreen(): Promise<void> {
        await this.exitHtmlFullscreen();
    }

    async restoreHtmlFullscreen(): Promise<boolean> {
        return (await this.enterFullscreen()).fullscreen;
    }

    hardReload(): void {
        if (this.webContents.isDestroyed()) return;
        this.unload.armBypass();
        this.webContents.reloadIgnoringCache();
    }

    dispose(options: { keepCdpState?: boolean } = {}): void {
        if (this.disposed) return;
        this.disposed = true;
        this.hooks.settlePermissionRequests(this.webContents);
        for (const { event, handler } of this.listeners) {
            try {
                if (!this.webContents.isDestroyed()) (this.webContents as unknown as EventTarget).removeListener(event, handler);
            } catch { /* webContents may already be destroyed */ }
        }
        this.hooks.removeFromRegistry(this);
        if (this.htmlFullscreen) {
            this.hooks.host.markGuestTransition(this.senderWebContents);
            this.hooks.host.releaseHostFullscreen(this.senderWebContents);
            this.htmlFullscreen = false;
        }
        if (!options.keepCdpState) {
            this.hooks.clearNetworkLog(this.key);
            this.hooks.clearCdpTargetState(this.key);
        }
    }
}
