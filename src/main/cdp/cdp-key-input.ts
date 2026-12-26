import { BrowserWindow, type WebContents } from "electron";
import type { BrowserKeyContext, BrowserKeyboardInputEvent } from "../../ipc/browser-ipc";
import { guestShortcut, windowZoomShortcut } from "../app-shortcuts";
import { openWindows } from "../windows/open-windows";

/**
 * True when a key must go through CDP: it is for another process's frame and the app does not take it.
 * `sendInputEvent` reaches only the main frame's widget.
 */
export function keyBelongsToFrame(
    kind: "browser" | "app", webContents: WebContents, owner: WebContents,
    input: BrowserKeyboardInputEvent, context: BrowserKeyContext,
): boolean {
    if (webContents.isDestroyed()) return false;
    const held = new Set(input.modifiers);
    const shortcut = {
        key: context.key,
        code: context.code,
        control: held.has("control"),
        shift: held.has("shift"),
        alt: held.has("alt"),
        meta: held.has("meta"),
    };
    if (kind === "browser" ? guestShortcut(shortcut) : windowZoomShortcut(shortcut)) return false;
    const window = BrowserWindow.fromWebContents(owner);
    if (window && openWindows.findByWindow(window)?.isVoiceTypingShortcut(shortcut)) return false;
    if (context.inFrame) return true;
    const frame = webContents.focusedFrame;
    // The app window also reports the frames of a <webview> page; only a board frame takes its keys.
    return !!frame && frame.processId !== webContents.mainFrame.processId
        && (kind === "browser" || frame.url.startsWith("board:"));
}

/** Dispatch a keyboard event to an already-resolved Electron web contents. */
export function sendElectronKeyboardInput(webContents: WebContents, input: BrowserKeyboardInputEvent): void {
    if (webContents.isDestroyed()) throw new Error("WebContents not found or destroyed");
    webContents.sendInputEvent(input);
}
