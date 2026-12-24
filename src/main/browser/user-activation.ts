import { USER_ACTIVATION_WINDOW_MS } from "../../shared/browser-navigation-policy";

/**
 * Recent user activation of one browser guest: a mouse press/release or key press inside the page.
 * Page actions Chrome gates on a gesture (opening a tab or window, a repeated download, handing a URL to
 * the host) consume it, so one gesture allows one such action.
 */
export class UserActivation {
    private at = 0;

    note(): void {
        this.at = Date.now();
    }

    isActive(): boolean {
        return Date.now() - this.at <= USER_ACTIVATION_WINDOW_MS;
    }

    consume(): boolean {
        const active = this.isActive();
        this.at = 0;
        return active;
    }

    /** Note a gesture from a `before-mouse-event` payload: a mouse press or release. */
    noteMouse(mouse: Electron.MouseInputEvent): void {
        if (mouse.type === "mouseDown" || mouse.type === "mouseUp") this.note();
    }

    /** Note a gesture from a `before-input-event` payload: a key press the page or host has not cancelled.
     *  Escape is not a gesture, as in Chrome. */
    noteKey(event: Electron.Event, input: Electron.Input): void {
        if (input.type === "keyDown" && input.key !== "Escape" && !event.defaultPrevented) this.note();
    }
}

/**
 * Feeds `activation` from the real input of one webContents (mouse press/release, key press). The single
 * definition of what counts as a gesture, used by popup windows; browser tabs call the same
 * `noteMouse` / `noteKey` rules from their own input handlers.
 */
export function trackUserActivation(contents: Electron.WebContents, activation: UserActivation): void {
    contents.on("before-mouse-event", (_event, mouse) => activation.noteMouse(mouse));
    contents.on("before-input-event", (event, input) => activation.noteKey(event, input));
}
