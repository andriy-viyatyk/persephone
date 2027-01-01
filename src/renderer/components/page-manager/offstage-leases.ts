/**
 * Which hidden page and inner-tab slots are drawn behind the visible one. Chromium draws no frame for a webview or
 * iframe inside `display: none`, so input and layout reads on it wait or never answer. An automation operation takes a
 * lease on the slot it works on; the page managers then place that slot behind the visible page (`setSlotPresence`).
 * The leases of one id are counted, and the visible page and its content do not change.
 */
import { OFFSTAGE_ATTRIBUTE } from "../../../shared/offstage-slot";

type Listener = (id: string) => void;

const counts = new Map<string, number>();
const listeners = new Set<Listener>();

function notify(id: string): void {
    for (const listener of [...listeners]) listener(id);
}

export const offstageLeases = {
    /** Returns the release of this one lease; a second call of it does nothing. */
    acquire(id: string): () => void {
        const count = counts.get(id) ?? 0;
        counts.set(id, count + 1);
        let released = false;
        const release = (): void => {
            if (released) return;
            released = true;
            const rest = (counts.get(id) ?? 1) - 1;
            if (rest > 0) {
                counts.set(id, rest);
                return;
            }
            counts.delete(id);
            notify(id);
        };
        if (count === 0) {
            try {
                notify(id);
            } catch (error) {
                release();
                throw error;
            }
        }
        return release;
    },
    has(id: string): boolean {
        return counts.has(id);
    },
    /** Called when an id gets its first lease and when it loses its last one. */
    subscribe(listener: Listener): () => void {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
};

/** `offstage`: drawn in its own place behind the visible page, out of the pointer's way and of the accessibility tree. */
export type SlotPresence = "visible" | "offstage" | "hidden";

export function slotPresence(visible: boolean, id: string): SlotPresence {
    return visible ? "visible" : offstageLeases.has(id) ? "offstage" : "hidden";
}

/**
 * What is hidden loses the focus, but while the window itself has no focus the browser sends no `blur` for it. An editor
 * that is not told goes on as the focused one: Monaco then runs Ctrl+A and Ctrl+Z of the shown page in the hidden one.
 */
function releaseFocus(element: HTMLElement): void {
    const active = document.activeElement;
    if (document.hasFocus() || !(active instanceof HTMLElement) || !element.contains(active)) return;
    active.blur();
    active.dispatchEvent(new FocusEvent("blur"));
    active.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

/** The only writer of a slot's `display`; `shownDisplay` is the value of a slot that is drawn. */
export function setSlotPresence(element: HTMLElement, presence: SlotPresence, shownDisplay: string): void {
    if (presence === "offstage") {
        element.setAttribute(OFFSTAGE_ATTRIBUTE, "");
        element.setAttribute("aria-hidden", "true");
        element.style.zIndex = "-1";
        element.style.pointerEvents = "none";
        element.style.display = shownDisplay;
        return;
    }
    if (element.hasAttribute(OFFSTAGE_ATTRIBUTE)) {
        element.removeAttribute(OFFSTAGE_ATTRIBUTE);
        element.removeAttribute("aria-hidden");
        element.style.zIndex = "";
        element.style.pointerEvents = "";
    }
    if (presence === "hidden") releaseFocus(element);
    element.style.display = presence === "visible" ? shownDisplay : "none";
}

/** Whether a change of `id`'s lease changes how its slot is placed. A slot that is shown needs nothing. */
export function slotNeedsPlacement(element: HTMLElement, id: string): boolean {
    const behind = element.hasAttribute(OFFSTAGE_ATTRIBUTE);
    return offstageLeases.has(id) ? !behind && element.style.display === "none" : behind;
}
