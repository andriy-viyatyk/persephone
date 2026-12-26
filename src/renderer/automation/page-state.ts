const { ipcRenderer } = require("electron"); // eslint-disable-line @typescript-eslint/no-var-requires
import { BrowserChannel, type NetworkLogEntry } from "../../ipc/browser-ipc";
import { resolveElementLocator } from "./locator";
import { actOn } from "./action-pipeline";
import { boxInPage } from "./frame-geometry";
import { AUTOMATION_TIMEOUTS, clampAutomationTimeout, SCREENSHOT_STABLE_WAIT_MS } from "../../shared/automation-timeouts";
import { errMessage } from "../../shared/utils";
import { isCoded } from "../../shared/coded-error";
import { answerFromDrawnPage } from "./render-lease";
import type { IAutomationTarget, ISyntheticInputHost, ITabInfoTarget } from "./types";
import type { LocatorInput } from "./locator";


export type ScreenshotFormat = "png" | "jpeg";
export interface ScreenshotOptions {
    tabId?: string; target?: LocatorInput; fullPage?: boolean; format?: ScreenshotFormat; quality?: number;
    /** Zero-based among visible matches when a `target` selector matches several. */
    nth?: number;
    /** How long to wait for the `target` element. */
    timeout?: number;
    /** Facade supplied to enforce host-specific capture behavior. */
    host?: "browser" | "board" | "app";
    /** Throws to refuse a capture that is a clip of the app window; asked together with `assertCanCapture`. */
    captureAccess?: () => void;
    returnUndefinedIfUnavailable?: boolean;
}
export interface ViewportOptions { tabId?: string; width: number; height: number; deviceScaleFactor?: number }
export interface ScreenshotResult {
    type: "image";
    data: string;
    mimeType: "image/png" | "image/jpeg";
}

export async function takeScreenshot(
    target: IAutomationTarget & ISyntheticInputHost,
    tabId?: string,
    options: ScreenshotOptions = {},
): Promise<ScreenshotResult | undefined> {
    // Refused before anything is read, and checked again before the capture: meanwhile the user can leave the page,
    // or put something private over it.
    const assertCapture = (): void => {
        options.captureAccess?.();
        target.assertCanCapture?.();
    };
    assertCapture();
    // Errors of finding the element are the caller's answer, not an unavailable capture.
    let locating = false;
    try {
        const format = options.format ?? "png";
        if (format !== "png" && format !== "jpeg") throw new Error("Screenshot format must be png or jpeg.");
        if (options.quality !== undefined && (format !== "jpeg" || !Number.isInteger(options.quality) || options.quality < 0 || options.quality > 100)) {
            throw new Error("Screenshot quality must be an integer from 0 to 100 and is only valid for jpeg.");
        }
        if (options.target !== undefined && options.fullPage) throw new Error("screenshot target and fullPage are mutually exclusive.");
        if (options.fullPage && options.host !== "browser") throw new Error("fullPage screenshots are not supported on this host");
        const cdp = target.cdp(tabId);
        const params: Record<string, unknown> = { format, ...(options.quality !== undefined ? { quality: options.quality } : {}) };
        if (options.fullPage) {
            const metrics = await cdp.send("Page.getLayoutMetrics");
            const content = metrics.cssContentSize ?? metrics.contentSize;
            if (!content || !(content.width > 0) || !(content.height > 0)) throw new Error("Could not determine the page content size for a fullPage screenshot.");
            params.clip = { x: 0, y: 0, width: content.width, height: content.height, scale: 1 };
            params.captureBeyondViewport = true;
        } else if (options.target !== undefined) {
            const locator = resolveElementLocator(options.target);
            locating = true;
            await actOn(target, locator, {
                tabId, nth: options.nth, timeout: options.timeout,
                // A disabled or covered element is a valid capture target.
                hitTest: false, requireEnabled: false, hoverFirst: false, stableWaitMs: SCREENSHOT_STABLE_WAIT_MS,
            }, {
                act: async (action) => {
                    // The clip is in document coordinates; on a board, main adds the iframe's rect to a viewport clip.
                    const scroll = options.host === "board" ? undefined : (await cdp.send("Page.getLayoutMetrics")).cssVisualViewport;
                    const center = action.documentPoint ?? action;
                    const own = { x: center.x - action.width / 2, y: center.y - action.height / 2, width: action.width, height: action.height };
                    const box = action.frames ? await boxInPage(action.cdp, action.sessionId, action.frames, own) : own;
                    params.clip = {
                        x: box.x + (scroll?.pageX ?? 0),
                        y: box.y + (scroll?.pageY ?? 0),
                        width: box.width, height: box.height, scale: 1,
                    };
                },
            });
            locating = false;
        }
        assertCapture();
        const { data } = await answerFromDrawnPage(cdp.send("Page.captureScreenshot", params),
            clampAutomationTimeout("wait", options.timeout ?? AUTOMATION_TIMEOUTS.wait.defaultMs), "the screenshot");
        if (!data) return undefined;
        return { type: "image", data, mimeType: format === "jpeg" ? "image/jpeg" : "image/png" };
    } catch (error: unknown) {
        // A coded refusal or limit is the answer, not an unavailable capture.
        if (isCoded(error)) throw error;
        const message = errMessage(error, "Screenshot failed.");
        if (options.returnUndefinedIfUnavailable && /Protocol error|Debugger is not attached|WebContents not found|target closed while handling command/i.test(message)) return undefined;
        if (!locating && options.returnUndefinedIfUnavailable && !/fullPage|Screenshot|screenshot|quality|jpeg|png|mutually exclusive/i.test(message)) return undefined;
        throw error;
    }
}

export async function setViewport(target: IAutomationTarget, options: ViewportOptions): Promise<void> {
    if (!Number.isInteger(options.width) || options.width <= 0 || !Number.isInteger(options.height) || options.height <= 0) {
        throw new Error("Viewport width and height must be positive integers.");
    }
    const scale = options.deviceScaleFactor ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) throw new Error("deviceScaleFactor must be a positive finite number.");
    await target.cdp(options.tabId).send("Emulation.setDeviceMetricsOverride", {
        width: options.width, height: options.height, deviceScaleFactor: scale, mobile: false,
    });
}

export async function clearViewport(target: IAutomationTarget, options: { tabId?: string } = {}): Promise<void> {
    await target.cdp(options.tabId).send("Emulation.clearDeviceMetricsOverride");
}

export async function networkRequests(target: IAutomationTarget & ITabInfoTarget, tabId?: string, options: { includeBodies?: boolean; maxBodyBytes?: number } = {}): Promise<NetworkLogEntry[]> {
    // BrowserTargetModel includes live popup targets here without exposing them in the public tab strip.
    const tab = tabId ? target.tabs.find(item => item.id === tabId) : target.activeTab;
    if (!tab) throw new Error(tabId ? `No tab with id "${tabId}"` : "No active tab");
    return ipcRenderer.invoke(BrowserChannel.getNetworkLog, target.cdp(tab.id).registrationKey, options);
}
