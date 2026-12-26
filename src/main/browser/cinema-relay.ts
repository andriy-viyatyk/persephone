import type { WebContents } from "electron";
import { BrowserChannel, isCinemaSessionId } from "../../ipc/browser-ipc";
import { guardedGuestIpcOn } from "../ipc/ipc-sender-guard";
import { requireBrowserGuestPage } from "./page-owner";

/** Passes a frame's "I entered Cinema mode" to its parent frame. A page cannot send this channel; main keeps no state. */
export function relayCinemaEnter(contents: WebContents): void {
    guardedGuestIpcOn(contents, BrowserChannel.guestCinemaEnter, requireBrowserGuestPage, (event, sessionId: unknown) => {
        if (!isCinemaSessionId(sessionId)) return;
        try {
            event.senderFrame?.parent?.send(BrowserChannel.cinemaChildEntered, sessionId);
        } catch {
            // the frame navigated away or was destroyed
        }
    });
}
