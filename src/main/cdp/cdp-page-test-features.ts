/** Init scripts, request routes, storage state and download capture for browser pages: attach hooks, restore and IPC handlers. */
import { PAGE_CRASHED_MESSAGE } from "../../shared/browser-page-globals";
import type { WebContents } from "electron";
import type {
    BrowserDownloadWaitRequest,
    BrowserInitScriptRemovalRequest,
    BrowserInitScriptRequest,
    BrowserInitScriptTargetRequest,
    BrowserRouteRemovalRequest,
    BrowserRouteRequest,
    BrowserSetStorageCookiesRequest,
    BrowserStorageCookiesRequest,
} from "../../ipc/browser-ipc";
import { browserGuests } from "../browser/BrowserGuestRegistry";
import { downloadCapture } from "../downloads/download-capture";
import type { BoardFrameRegistration } from "../board-host/BoardFrameRegistry";
import type { CdpFeatureTarget, CdpTarget } from "./CdpTarget";
import * as cdpInitScripts from "./cdp-init-scripts";
import * as cdpPageEvents from "./cdp-page-events";
import * as cdpRequestRoutes from "./cdp-request-routes";
import * as cdpStorageState from "./cdp-storage-state";

export type TargetResolver = (key: string, sender: WebContents | undefined, scope?: "all" | "browser-only") => CdpFeatureTarget;
export type BoardSessionResolver = (registration: BoardFrameRegistration) => Promise<string | undefined>;

interface RestoreRecord { cdp: CdpTarget; generation: number; done: Promise<void> }
const restores = new Map<string, RestoreRecord>();

export function clearBrowserTestCdpState(key: string): void {
    restores.delete(key);
    cdpInitScripts.clearKey(key);
    cdpRequestRoutes.clearKey(key);
}

export function onBrowserTestTargetAttached(webContents: WebContents, target: CdpFeatureTarget): void {
    cdpInitScripts.onTargetAttached(webContents);
    const guest = browserGuests.getByWebContents(webContents);
    if (guest) cdpRequestRoutes.onTargetAttached(guest.key, webContents, target.attach(webContents));
}

export function onBrowserTestTargetDetached(webContents: WebContents): void {
    cdpInitScripts.onTargetDetached(webContents);
    cdpRequestRoutes.onTargetDetached(webContents);
}

/**
 * Re-arm init scripts and routes once per attach session of the target; later calls in the same session
 * share the result. A re-attach changes `attachGeneration`, so the next call restores again.
 */
export async function restoreBrowserTestTargetState(
    key: string,
    webContents: WebContents,
    target: CdpFeatureTarget,
    resolveBoardSession: BoardSessionResolver,
): Promise<void> {
    const cdp = target.attach(webContents); // may attach, so read the generation after it
    const generation = cdp.attachGeneration;
    const current = restores.get(key);
    if (current && current.cdp === cdp && current.generation === generation) return current.done;
    const done = (async () => {
        await cdpInitScripts.restoreInitScripts({ key, webContents, cdp },
            () => cdpPageEvents.preparePageErrorCapture(key, target, resolveBoardSession));
        await cdpRequestRoutes.restoreRoutes(key, webContents, cdp);
    })();
    const record: RestoreRecord = { cdp, generation, done };
    restores.set(key, record);
    // A failed restore is retried by the next command.
    done.catch((): void => { if (restores.get(key) === record) restores.delete(key); });
    return done;
}

function browserTarget(resolveTarget: TargetResolver, key: string, sender: WebContents | undefined) {
    const target = resolveTarget(key, sender, "browser-only");
    const webContents = target.webContents;
    if (target.kind !== "browser" || !webContents || webContents.isDestroyed()) {
        throw new Error("WebContents not found or destroyed");
    }
    if (webContents.isCrashed()) throw new Error(PAGE_CRASHED_MESSAGE);
    return { target, webContents };
}

/** Request handlers for the browser test-power CDP features composed by cdp-service. */
export function createBrowserTestCdpMethods(resolveTarget: TargetResolver, resolveBoardSession: BoardSessionResolver) {
    return {
        waitForDownload(event: Electron.IpcMainInvokeEvent, request: BrowserDownloadWaitRequest) {
            if (!browserGuests.owned(request?.registrationKey, event.sender)) {
                throw new Error("Browser page is closed or does not belong to this window.");
            }
            const { webContents } = browserTarget(resolveTarget, request.registrationKey, event.sender);
            return downloadCapture.wait(webContents, request.options);
        },
        async addInitScript(event: Electron.IpcMainInvokeEvent, request: BrowserInitScriptRequest): Promise<string> {
            const { registrationKey: key, source } = request;
            const { target, webContents } = browserTarget(resolveTarget, key, event.sender);
            return cdpInitScripts.registerInitScript({ key, webContents, cdp: target.attach(webContents) }, source,
                () => cdpPageEvents.preparePageErrorCapture(key, target, resolveBoardSession));
        },
        async removeInitScript(event: Electron.IpcMainInvokeEvent, request: BrowserInitScriptRemovalRequest): Promise<boolean> {
            const { registrationKey: key, id } = request;
            const { target, webContents } = browserTarget(resolveTarget, key, event.sender);
            return cdpInitScripts.removeInitScript({ key, webContents, cdp: target.attach(webContents) }, id);
        },
        async clearInitScripts(event: Electron.IpcMainInvokeEvent, request: BrowserInitScriptTargetRequest): Promise<number> {
            const { registrationKey: key } = request;
            const { target, webContents } = browserTarget(resolveTarget, key, event.sender);
            return cdpInitScripts.clearInitScripts({ key, webContents, cdp: target.attach(webContents) });
        },
        async getStorageStateCookies(event: Electron.IpcMainInvokeEvent, request: BrowserStorageCookiesRequest) {
            const { target, webContents } = browserTarget(resolveTarget, request.registrationKey, event.sender);
            return cdpStorageState.getCookies({ webContents, cdp: target.attach(webContents) }, request.urls);
        },
        async setStorageStateCookies(event: Electron.IpcMainInvokeEvent, request: BrowserSetStorageCookiesRequest): Promise<void> {
            const { target, webContents } = browserTarget(resolveTarget, request.registrationKey, event.sender);
            await cdpStorageState.setCookies({ webContents, cdp: target.attach(webContents) }, request.cookies);
        },
        async addRequestRoute(event: Electron.IpcMainInvokeEvent, request: BrowserRouteRequest): Promise<string> {
            const { target, webContents } = browserTarget(resolveTarget, request.registrationKey, event.sender);
            return cdpRequestRoutes.addRoute(request.registrationKey, webContents, target.attach(webContents), request);
        },
        async removeRequestRoutes(event: Electron.IpcMainInvokeEvent, request: BrowserRouteRemovalRequest): Promise<number> {
            const { target, webContents } = browserTarget(resolveTarget, request.registrationKey, event.sender);
            return cdpRequestRoutes.removeRoutes(request.registrationKey, webContents, target.attach(webContents), request);
        },
    };
}
