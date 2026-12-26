import { BrowserChannel, type BrowserInitScriptRemovalRequest, type BrowserInitScriptRequest, type BrowserInitScriptTargetRequest, type BrowserKeyContext, type BrowserKeyboardInputEvent, type PageDialogPolicy, type BrowserResponsePattern, type BrowserResponseWaitOptions, type BrowserStorageCookiesRequest, type BrowserSetStorageCookiesRequest, type BrowserDownloadWaitRequest, type BrowserRouteRequest, type BrowserRouteRemovalRequest } from "../browser-ipc";
import { cdpService, resolveTarget } from "../../main/cdp/cdp-service";
import { keyBelongsToFrame, sendElectronKeyboardInput } from "../../main/cdp/cdp-key-input";
import { guardedIpcHandle } from "../../main/ipc/ipc-sender-guard";

export function initCdpHandlers(): void {
    guardedIpcHandle(BrowserChannel.getPageEvents, (event, key: string) => cdpService.getPageEvents(event, key));
    guardedIpcHandle(BrowserChannel.markDialogReported, (event, key: string) => cdpService.markDialogReported(event, key));
    guardedIpcHandle(BrowserChannel.setDialogPolicy, (event, key: string, policy: PageDialogPolicy) => cdpService.setDialogPolicy(event, key, policy));
    guardedIpcHandle(BrowserChannel.handleDialog, (event, key: string, accept: boolean, promptText?: string) => cdpService.handleDialog(event, key, accept, promptText));
    guardedIpcHandle(BrowserChannel.automationBegin, (event, key: string, wake: boolean) => cdpService.automationBegin(event, key, wake));
    guardedIpcHandle(BrowserChannel.automationEnd, (_event, key: string) => cdpService.automationEnd(key));
    guardedIpcHandle(BrowserChannel.armNavigationWait, (_event, key: string, options: Parameters<typeof cdpService.armNavigationWait>[1]) => cdpService.armNavigationWait(key, options));
    guardedIpcHandle(BrowserChannel.awaitNavigationWait, (_event, token: string) => cdpService.awaitNavigationWait(token));
    guardedIpcHandle(BrowserChannel.armResponseWait, (event, key: string, pattern: string | BrowserResponsePattern, options: BrowserResponseWaitOptions) => cdpService.armResponseWait(event, key, pattern, options));
    guardedIpcHandle(BrowserChannel.awaitResponseWait, (_event, token: string) => cdpService.awaitResponseWait(token));
    guardedIpcHandle(BrowserChannel.waitForDownload, (event, request: BrowserDownloadWaitRequest) => cdpService.waitForDownload(event, request));
    guardedIpcHandle(BrowserChannel.armDragIntercept, (event, key: string, sessionId?: string) => cdpService.armDragIntercept(event, key, sessionId));
    guardedIpcHandle(BrowserChannel.takeDragIntercept, (_event, token: string, waitMs: number) => cdpService.takeDragIntercept(token, waitMs));
    guardedIpcHandle(BrowserChannel.cdpAttach, (event, key: string, options: Parameters<typeof cdpService.cdpAttach>[2]) => cdpService.cdpAttach(event, key, options));
    guardedIpcHandle(BrowserChannel.cdpDetach, (_event, key: string) => cdpService.cdpDetach(key));
    guardedIpcHandle(BrowserChannel.cdpSend, (event, key: string, method: string, params?: object, sessionId?: string) => cdpService.cdpSend(event, key, method, params, sessionId));
    guardedIpcHandle(BrowserChannel.cdpOwnedFrames, (event, key: string) => cdpService.cdpOwnedFrames(event, key));
    guardedIpcHandle(BrowserChannel.addInitScript, (event, request: BrowserInitScriptRequest) => cdpService.addInitScript(event, request));
    guardedIpcHandle(BrowserChannel.removeInitScript, (event, request: BrowserInitScriptRemovalRequest) => cdpService.removeInitScript(event, request));
    guardedIpcHandle(BrowserChannel.clearInitScripts, (event, request: BrowserInitScriptTargetRequest) => cdpService.clearInitScripts(event, request));
    guardedIpcHandle(BrowserChannel.getStorageStateCookies, (event, request: BrowserStorageCookiesRequest) => cdpService.getStorageStateCookies(event, request));
    guardedIpcHandle(BrowserChannel.setStorageStateCookies, (event, request: BrowserSetStorageCookiesRequest) => cdpService.setStorageStateCookies(event, request));
    guardedIpcHandle(BrowserChannel.addRequestRoute, (event, request: BrowserRouteRequest) => cdpService.addRequestRoute(event, request));
    guardedIpcHandle(BrowserChannel.removeRequestRoutes, (event, request: BrowserRouteRemovalRequest) => cdpService.removeRequestRoutes(event, request));
    guardedIpcHandle(BrowserChannel.cdpSendInputEvent, (event, key: string, input: BrowserKeyboardInputEvent, context: BrowserKeyContext) => {
        const target = resolveTarget(key, event.sender);
        if (target.kind === "board") return false;
        const webContents = target.webContents;
        if (!webContents) throw new Error("WebContents not found or destroyed");
        if (keyBelongsToFrame(target.kind, webContents, event.sender, input, context)) return false;
        sendElectronKeyboardInput(webContents, input);
        return true;
    });
}
