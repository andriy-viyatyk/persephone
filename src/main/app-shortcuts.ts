/**
 * Which key chords the app takes in main, before a page sees them. The window handlers act on the answer, and
 * automation asks it to decide which way a key goes.
 */
import { isShortcutKey, letterShortcuts } from "../shared/shortcut-keys";

/** The fields of `Electron.Input` that the shortcuts read. */
export interface ShortcutInput {
    key: string;
    code: string;
    control: boolean;
    shift: boolean;
    alt: boolean;
    meta: boolean;
}

export type ZoomStep = "in" | "out" | "reset";

export type GuestShortcut =
    | { kind: "zoom"; zoom: ZoomStep }
    | { kind: "reload"; hard: boolean }
    | { kind: "devtools" }
    | { kind: "history"; back: boolean };

/** Zoom of the app window. */
export function windowZoomShortcut(input: ShortcutInput): ZoomStep | undefined {
    if (!input.control && !input.meta) return undefined;
    if (input.key === "+" || input.key === "=") return "in";
    if (input.key === "-") return "out";
    return input.key === "0" ? "reset" : undefined;
}

/** The shortcuts of a browser page. */
export function guestShortcut(input: ShortcutInput): GuestShortcut | undefined {
    if (input.control && !input.alt && !input.meta && ["=", "+", "-", "0"].includes(input.key)) {
        return { kind: "zoom", zoom: input.key === "0" ? "reset" : input.key === "-" ? "out" : "in" };
    }
    if (input.key === "F5" || (input.control && !input.alt && isShortcutKey(input, letterShortcuts.reload))) {
        return { kind: "reload", hard: input.key === "F5" ? input.control : input.shift };
    }
    if (input.key === "F12") return { kind: "devtools" };
    if (input.alt && (input.key === "ArrowLeft" || input.key === "ArrowRight")) {
        return { kind: "history", back: input.key === "ArrowLeft" };
    }
    return undefined;
}
