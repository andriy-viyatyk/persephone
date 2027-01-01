import { isValidPageZoom } from "../../shared/browser-zoom";
/**
 * Main process browser service.
 *
 * Manages webContents for browser tab webviews. A guest is registered when its
 * `<webview>` attaches (`browser/guest-registration.ts`): event listeners on the
 * actual webContents relay events back to the renderer via IPC.
 * This provides reliable navigation and lifecycle events compared to the
 * <webview> DOM element's event API.
 *
 * Registration key is `${tabId}/${internalTabId}` to support multiple
 * internal browser tabs per persephone page tab.
 */
import { app, IpcMainEvent, IpcMainInvokeEvent, session } from "electron";
import { globalMuteService } from "../media/global-mute-service";
import { collectDom, collectLoadedResources } from "./browser-dom-snapshot";
import { whileAlive } from "../ipc/page-crash";
import type { BrowserGuest } from "./BrowserGuest";
import { createGuestHostHooks, GuestAttachPairing } from "./guest-registration";
import { browserGuests } from "./BrowserGuestRegistry";
import { unseenMode } from "../windows/unseen-mode";
import { pageOwnerOf } from "./page-owner";
import { relayCinemaEnter } from "./cinema-relay";
import { guardBrowserGuestAtCreation, guardBrowserPopupAtCreation } from "./navigation-scheme-guards";
import { applyPageDialogPreferences } from "./page-dialog-guard";
import {
    BrowserChannel,
    browserGuestKey,
    BrowserRegisterRequest,
    BrowserSetZoomRequest,
    BrowserSitePermissionRegistrationRequest,
    SetBrowserSitePermissionRequest,
    BrowserSitePermissions,
} from "../../ipc/browser-ipc";
import { appPartition, fileAccessPersistPartition } from "../core/constants";
import { clearProfilePermissionDecisions, getSitePermissionEntries, hasSavedProfilePermissionDecisions, listProfilePermissionDecisions, normalizeOrigin, removeProfilePermissionDecision, resetSitePermissionDecisions, setSitePermissionDecision } from "../permissions/site-permission-store";
import { resolvePermissionRequest } from "../permissions/permission-policy-service";
import { isPersistentBrowserProfilePartition } from "./browser-partition-policy";
import { sessionFor } from "./session-partitions";
import { emptySession, waitForNoContents } from "./empty-session";
import { browserNetworkService } from "../network/browser-network-service";
import { parseBrowserPartition } from "../../shared/browser-partition";
import { registerSiteExtensionRequestSession } from "../site-extensions/site-extension-request-service";

/** How long a deleted profile's open pages get to close before its data is emptied anyway. */
const DELETED_PROFILE_PAGES_MS = 10_000;

// Track sessions whose User-Agent has already been cleaned
const cleanedSessions = new WeakSet<Electron.Session>();

/**
 * The User-Agent Chrome itself would send: "persephone/x.x.x" and "Electron/x.x.x" removed,
 * and the version reduced to "Chrome/<major>.0.0.0" (Chrome's User-Agent reduction).
 */
function toChromeUserAgent(ua: string): string {
    return ua
        .replace(/\s*persephone\/\S+/i, "")
        .replace(/\s*Electron\/\S+/i, "")
        .replace(/Chrome\/(\d+)\.[\d.]+/, "Chrome/$1.0.0.0");
}

/**
 * Give a browser session the Chrome User-Agent.
 *
 * This covers the top frame only: a cross-origin iframe runs in its own renderer process and
 * reads `app.userAgentFallback` instead, so `initBrowserUserAgent()` must clean that too. A page
 * whose iframes still say "Electron" fails Cloudflare's challenge endlessly.
 */
function cleanUserAgent(ses: Electron.Session): void {
    if (cleanedSessions.has(ses)) return;
    cleanedSessions.add(ses);
    ses.setUserAgent(toChromeUserAgent(ses.getUserAgent()));
}

/**
 * Make the process-wide fallback User-Agent the Chrome one, so every frame of a browser page
 * (including cross-origin iframes such as Cloudflare's challenge) reports the same identity.
 * Must run before any renderer process starts.
 */
export function initBrowserUserAgent(): void {
    app.userAgentFallback = toChromeUserAgent(app.userAgentFallback);
}

function validZoomPercent(value: unknown): value is number {
    return isValidPageZoom(value);
}

/** Exit a guest fullscreen transition and restore the host window when Electron does not. */
async function exitHtmlFullscreen(key: string): Promise<void> {
    await browserGuests.get(key)?.exitHtmlFullscreen();
}

/** `dom-ready` of a guest the sender hosts: its page id and zoom. Never creates a guest. */
function registerWebview(event: IpcMainEvent, request: BrowserRegisterRequest): void {
    const guest = browserGuests.owned(browserGuestKey(request.tabId, request.internalTabId), event.sender);
    if (!guest || guest.webContents.id !== request.webContentsId) return;
    guest.pageId = request.pageId;
    if (validZoomPercent(request.zoomPercent)) guest.zoomPercent = request.zoomPercent;
    guest.applyZoom();
}

/** A late message from another window cannot drop a page: only the guest's own host may. */
function unregisterWebview(event: IpcMainEvent, key: string): void {
    browserGuests.owned(key, event.sender)?.dispose();
}

/**
 * Initialize browser observers and configure the service collaborators.
 */
export function initializeBrowserService(): void {
    app.on("web-contents-created", (_event, contents) => {
        const type = contents.getType();
        if (type === "webview") {
            guardBrowserGuestAtCreation(contents);
            relayCinemaEnter(contents);
        } else if (type === "window" && pageOwnerOf(contents)?.kind === "pending") guardBrowserPopupAtCreation(contents);
        const pairing = new GuestAttachPairing(contents, createGuestHostHooks());
        contents.on("will-attach-webview", (event, webPreferences, params) => {
            let argumentsList = webPreferences.additionalArguments || [];
            const browserPreload = typeof params.preload === "string" && params.preload.toLowerCase().includes("preload-webview");
            pairing.expect(webPreferences, browserPreload); // first: the identity never reaches the guest
            const partition = webPreferences.partition ?? params.partition ?? "";
            // Second guard behind the view, which mounts no webview without a route. The partition is not logged.
            if (!browserNetworkService.mayHostGuest(partition)) {
                console.warn("[browser] refused a webview on a partition whose route was never set");
                event.preventDefault();
                return;
            }
            if (browserPreload) {
                webPreferences.nodeIntegrationInSubFrames = true;
                webPreferences.contextIsolation = true;
                webPreferences.nodeIntegration = false;
                // Isolate browser-tab zoom from other guests sharing the origin.
                webPreferences.zoomMode = "isolated";
                // Paint the page's own canvas like a normal browser. With Electron's default transparent guest,
                // a page whose root color-scheme resolves to dark (Chromium's text/plain and JSON viewers declare
                // "light dark") gets light text but no dark background, so it showed white-on-white.
                webPreferences.transparent = false;
                applyPageDialogPreferences(webPreferences);
                webPreferences.additionalArguments = [
                    ...argumentsList.filter((argument) => argument !== "--persephone-unseen-mode-enabled"),
                    ...(unseenMode.enabled ? ["--persephone-unseen-mode-enabled"] : []),
                ];
                argumentsList = webPreferences.additionalArguments;
            }
            if (parseBrowserPartition(partition)) sessionFor(partition);
            if (!isPersistentBrowserProfilePartition(params.partition)) {
                if (argumentsList.includes("--persephone-webmcp-enabled")) {
                    webPreferences.additionalArguments = argumentsList.filter(
                        (argument) => argument !== "--persephone-webmcp-enabled",
                    );
                }
                return;
            }
            registerSiteExtensionRequestSession(params.partition);
            if (!argumentsList.includes("--persephone-webmcp-enabled")) {
                webPreferences.additionalArguments = [...argumentsList, "--persephone-webmcp-enabled"];
            }
        });
    });

    // Clean User-Agent for every browser partition session as soon as it's created.
    // This must happen before any request is made, so we hook session-created
    // rather than waiting for webview registration.
    app.on("session-created", (ses) => {
        cleanUserAgent(ses);
    });

}

function ownedRegistration(event: IpcMainInvokeEvent, key: unknown): BrowserGuest | undefined {
    return browserGuests.owned(key, event.sender);
}

function requireFullscreenRegistration(event: IpcMainInvokeEvent, key: unknown): BrowserGuest {
    const registration = ownedRegistration(event, key);
    if (!registration) throw new Error("Browser tab is unregistered or unavailable");
    return registration;
}

function isBrowserPermissionSession(registration: BrowserGuest): boolean {
    return registration.webContents.session !== session.fromPartition(appPartition)
        && registration.webContents.session !== session.fromPartition(fileAccessPersistPartition);
}

function validProfileName(name: unknown): name is string {
    return typeof name === "string" && name.trim().length > 0;
}

export const browserService = {
    async enterFullscreen(event: IpcMainInvokeEvent, request: { key: string; selector?: string }) {
        if (!request || (request.selector !== undefined && typeof request.selector !== "string")) throw new Error("Invalid fullscreen request");
        return requireFullscreenRegistration(event, request.key).enterFullscreen(request.selector);
    },
    async exitFullscreen(event: IpcMainInvokeEvent, request: { key: string }) {
        const registration = requireFullscreenRegistration(event, request?.key);
        if (!registration.htmlFullscreen) return { fullscreen: false };
        await exitHtmlFullscreen(request.key);
        return { fullscreen: false };
    },
    setZoom(event: IpcMainInvokeEvent, request: BrowserSetZoomRequest): boolean {
        if (!request || !validZoomPercent(request.zoomPercent)) return false;
        const registration = ownedRegistration(event, request.registrationKey);
        if (!registration) return false;
        registration.zoomPercent = request.zoomPercent;
        registration.applyZoom();
        return true;
    },
    getSitePermissions(event: IpcMainInvokeEvent, request: BrowserSitePermissionRegistrationRequest): BrowserSitePermissions {
        const empty: BrowserSitePermissions = { origin: "", entries: [] };
        const registration = ownedRegistration(event, request?.registrationKey);
        if (!registration || !isBrowserPermissionSession(registration)) return empty;
        const origin = registration.webContents.getURL();
        try {
            const parsed = new URL(origin);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return empty;
            return { origin: parsed.origin, entries: getSitePermissionEntries(registration.webContents.session, origin) };
        } catch { return empty; }
    },
    setSitePermission(event: IpcMainInvokeEvent, request: SetBrowserSitePermissionRequest): boolean {
        if (!request || typeof request !== "object") return false;
        const registration = ownedRegistration(event, request.registrationKey);
        if (!registration || !isBrowserPermissionSession(registration) || typeof request.key !== "string"
            || (request.decision !== "allow" && request.decision !== "block")) return false;
        // The answer is for the origin that the popover showed, not for the page the tab has moved to.
        if (typeof request.origin !== "string" || normalizeOrigin(registration.webContents.getURL()) !== request.origin) return false;
        return setSitePermissionDecision(registration.webContents.session, request.origin, request.key, request.decision);
    },
    resetSitePermissions(event: IpcMainInvokeEvent, request: BrowserSitePermissionRegistrationRequest): boolean {
        const registration = ownedRegistration(event, request?.registrationKey);
        if (!registration || !isBrowserPermissionSession(registration)) return false;
        return resetSitePermissionDecisions(registration.webContents.session, registration.webContents.getURL());
    },
    resolvePermissionRequest(_event: IpcMainInvokeEvent, request: { requestId: string; decision: "allow" | "block" }): boolean {
        if (!request || typeof request.requestId !== "string" || (request.decision !== "allow" && request.decision !== "block")) return false;
        return resolvePermissionRequest(request.requestId, request.decision);
    },
    listPermissionDecisions(profileName: string) {
        if (!validProfileName(profileName)) return [];
        if (profileName !== "default" && !hasSavedProfilePermissionDecisions(profileName)) return [];
        return listProfilePermissionDecisions(profileName);
    },
    removePermissionDecision(request: { profileName: string; origin: string; permission: string }): boolean {
        if (!request || !validProfileName(request.profileName) || typeof request.origin !== "string" || typeof request.permission !== "string") return false;
        if (!hasSavedProfilePermissionDecisions(request.profileName)) return false;
        removeProfilePermissionDecision(request.profileName, request.origin, request.permission);
        return true;
    },
    clearPermissionDecisions(profileName: string): boolean {
        if (!validProfileName(profileName) || !hasSavedProfilePermissionDecisions(profileName)) return false;
        clearProfilePermissionDecisions(profileName);
        return true;
    },
    registerWebview(event: Electron.IpcMainEvent, request: BrowserRegisterRequest): void { registerWebview(event, request); },
    unregisterWebview(event: Electron.IpcMainEvent, key: string): void { unregisterWebview(event, key); },
    setAudioMuted(key: string, muted: boolean): void {
        const registration = browserGuests.get(key);
        if (registration && !registration.webContents.isDestroyed()) globalMuteService.setLocalMuted(registration.webContents, muted);
    },
    exitHtmlFullscreen(key: string): void { void exitHtmlFullscreen(key).catch((): void => undefined); },
    hardReload(key: string): void {
        const registration = browserGuests.get(key);
        registration?.hardReload();
    },
    /**
     * `deleted`: the profile is gone, so its session stops until a new profile of that name opens a page, and is emptied
     * with its saved permissions once its pages have closed.
     */
    async clearProfileData(partition: string, deleted = false): Promise<void> {
        if (!isPersistentBrowserProfilePartition(partition)) {
            console.warn(`[IPC] Rejected invalid partition for ${BrowserChannel.clearProfileData}`);
            return;
        }
        const ses = sessionFor(partition);
        const empty = async (): Promise<void> => {
            const failures = await emptySession(ses);
            // The renderer keeps the profile and tells the user, so they can try again.
            if (failures.length) throw new Error(failures.join("; "));
        };
        if (!deleted) return empty();
        await browserNetworkService.retire(partition, async () => {
            try {
                await waitForNoContents(ses, DELETED_PROFILE_PAGES_MS);
                await empty();
            } finally {
                const parsed = parseBrowserPartition(partition);
                if (parsed?.kind === "profile") clearProfilePermissionDecisions(parsed.profileName);
            }
        });
    },
    async clearCache(partition: string): Promise<void> {
        if (!isPersistentBrowserProfilePartition(partition)) {
            console.warn(`[IPC] Rejected invalid partition for ${BrowserChannel.clearCache}`);
            return;
        }
        const ses = sessionFor(partition);
        // Page caches only — cookies, localStorage, IndexedDB and File System are site data and stay, and so do service
        // workers and cache storage, which another open page of the profile uses.
        await Promise.all([
            ses.clearCache(),
            ses.clearCodeCaches({}),
            ses.clearSharedDictionaryCache(),
            ses.clearStorageData({ storages: ["shadercache"] }),
        ]);
    },
    collectDom(key: string) {
        const guest = browserGuests.get(key);
        if (!guest || guest.webContents.isDestroyed()) return collectDom(undefined);
        return whileAlive(guest.webContents, () => collectDom(guest));
    },
    collectLoadedResources(key: string) {
        const guest = browserGuests.get(key);
        if (!guest || guest.webContents.isDestroyed()) return collectLoadedResources(undefined);
        return whileAlive(guest.webContents, () => collectLoadedResources(guest));
    },
};
