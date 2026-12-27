import type { WebContents } from "electron";
import { getNavigationScheme } from "../../shared/browser-navigation-policy";
import { globalMuteService } from "../media/global-mute-service";
import { guardPageDialogs } from "./page-dialog-guard";

interface NavigationEventTarget {
    on(event: string, handler: (...args: unknown[]) => void): void;
}

/** The address of the frame that asked for a navigation; undefined (no local files) when it is unknown. */
export function navigationSourceUrl(details: { initiator?: Electron.WebFrameMain | null }): string | undefined {
    return details.initiator?.url;
}

/**
 * Scheme guards for a guest page or popup: its main frame navigates only to Chromium schemes, and no
 * redirect or subframe reaches a blocked (local) scheme, except a local page opening a local file.
 * A registered browser tab additionally hands external schemes to the host from `BrowserGuest`.
 */
export function attachNavigationSchemeGuards(contents: WebContents): void {
    const events = contents as unknown as NavigationEventTarget;
    events.on("will-navigate", ((details: Electron.Event & Electron.WebContentsWillNavigateEventParams) => {
        if (getNavigationScheme(details.url, navigationSourceUrl(details)) !== "chromium") details.preventDefault();
    }));
    events.on("will-redirect", ((event: Electron.Event, details: Electron.WebContentsWillRedirectEventParams) => {
        if (getNavigationScheme(details.url) === "blocked") event.preventDefault();
    }));
    events.on("will-frame-navigate", ((details: Electron.Event & Electron.WebContentsWillFrameNavigateEventParams) => {
        if (details.isMainFrame) return;
        if (getNavigationScheme(details.url, navigationSourceUrl(details)) === "blocked") details.preventDefault();
    }));
}

/**
 * Policy for a browser `<webview>` guest from the moment it exists. It is registered when it attaches
 * (`guest-registration.ts`), after its first load events; these guards cover those, and a guest that is
 * never registered. Window opening is denied until registration installs the real handler.
 */
export function guardBrowserGuestAtCreation(contents: WebContents): void {
    globalMuteService.register(contents, "webview");
    attachNavigationSchemeGuards(contents);
    guardPageDialogs(contents);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

const guardedPopups = new WeakSet<WebContents>();

/** The guards every popup window of a browser page has, applied exactly once per contents: mute registration,
 *  scheme guards and the one-box dialog guard. Called from the creation guard and from `guardPopupWindow`; the second call is a no-op
 *  (this also makes the non-idempotent `guardPageDialogs` safe to reach from both). */
export function applyPopupPageGuards(contents: WebContents): void {
    if (guardedPopups.has(contents)) return;
    guardedPopups.add(contents);
    globalMuteService.register(contents, "popup");
    attachNavigationSchemeGuards(contents);
    guardPageDialogs(contents);
}

/** Policy for a popup window of a browser page from the moment its WebContents exists, before `guardPopupWindow`
 *  (from `did-create-window`) registers it. */
export function guardBrowserPopupAtCreation(contents: WebContents): void {
    applyPopupPageGuards(contents);
    contents.setWindowOpenHandler(() => ({ action: "deny" })); // guardPopupWindow replaces it with the gated handler
}
