/** Attach/detach lifecycle of a webContents debugger: the attach hook list, transient state cleanup, and the cdpAttach/cdpDetach handlers. */
import type { WebContents } from "electron";
import type { CdpAttachOptions } from "../../ipc/browser-ipc";
import { CdpTarget } from "./CdpTarget";
import * as cdpAiVisionBinding from "./cdp-ai-vision-binding";
import * as cdpNavigationWait from "./cdp-navigation-wait";
import * as cdpNetworkCollector from "./cdp-network-collector";
import * as cdpPageEvents from "./cdp-page-events";
import * as cdpPageTestFeatures from "./cdp-page-test-features";
import * as cdpWaits from "./cdp-waits";

export function clearTransientTargetState(key: string): void {
    cdpWaits.clearKey(key);
    cdpNavigationWait.clearKey(key);
    cdpNetworkCollector.clearKey(key);
    cdpPageEvents.clearKey(key);
}

/** A board frame went away. Its console history and page errors belong to the board editor and stay. */
export function clearBoardFrameCdpState(key: string): void {
    cdpWaits.clearKey(key);
    cdpNavigationWait.clearKey(key);
    cdpNetworkCollector.clearKey(key);
    cdpPageTestFeatures.clearBrowserTestCdpState(key);
}

export function clearCdpTargetState(key: string): void {
    clearTransientTargetState(key);
    cdpPageTestFeatures.clearBrowserTestCdpState(key);
}

export function attachTarget(wc: WebContents): CdpTarget {
    const target = CdpTarget.for(wc);
    if (!target.ensureAttached()) return target;
    cdpAiVisionBinding.onTargetAttached(wc);
    cdpPageTestFeatures.onBrowserTestTargetAttached(wc, {
        kind: "browser", webContents: wc, cdp: target, attach: () => target,
    });
    target.onDetached(() => {
        cdpAiVisionBinding.onTargetDetached(wc);
        cdpPageTestFeatures.onBrowserTestTargetDetached(wc);
        cdpNetworkCollector.onTargetDetached(wc);
        cdpWaits.onTargetDetached(wc);
        cdpNavigationWait.onTargetDetached(wc);
        cdpPageEvents.onTargetDetached(wc);
    });
    return target;
}

export function createCdpLifecycleMethods(
    resolveTarget: cdpPageTestFeatures.TargetResolver,
    resolveBoardSession: cdpPageTestFeatures.BoardSessionResolver,
    // A getter, not the callback itself: cdp-service builds these methods at module load, before
    // startCdpService() supplies the callback.
    getAiVisionSignal: () => ((webContents: WebContents, payload: string, executionContextId: number, mainContext: boolean) => void) | undefined,
) {
    return {
        async cdpAttach(event: Electron.IpcMainInvokeEvent, key: string, options?: CdpAttachOptions): Promise<boolean> {
            const onAiVisionSignal = getAiVisionSignal();
            const target = resolveTarget(key, event.sender);
            if (target.kind === "app") {
                const wc = target.webContents;
                if (!wc || wc.isDestroyed()) return false;
                try { target.attach(wc); return true; } catch { return false; }
            }
            if (target.kind === "board") {
                if (target.registration.host.isDestroyed()) return false;
                try { target.attach(target.registration.host); return true; } catch { return false; }
            }
            const wc = target.webContents;
            if (!wc || wc.isDestroyed() || wc.isCrashed()) return false;
            if (options?.aiVisionBinding === true && !onAiVisionSignal) return false;
            try {
                target.attach(wc);
                await cdpPageTestFeatures.restoreBrowserTestTargetState(key, wc, target, resolveBoardSession);
                if (options?.aiVisionBinding === true && onAiVisionSignal) {
                    await cdpAiVisionBinding.ensureAiVisionBinding(wc, target.attach, onAiVisionSignal);
                }
                return true;
            } catch { return false; }
        },
        async cdpDetach(key: string): Promise<void> {
            const target = resolveTarget(key, undefined);
            if (target.kind === "app") return;
            if (target.kind === "board") {
                clearTransientTargetState(key);
                return;
            }
            const wc = target.webContents;
            if (!wc || wc.isDestroyed() || !target.cdp?.attached) return;
            target.cdp.detach();
            cdpAiVisionBinding.clearAiVisionBinding(wc);
            clearTransientTargetState(key);
        },
    };
}
