import { OFFSTAGE_SELECTOR } from "../../../shared/offstage-slot";

/**
 * Whether `element` is in a slot that is drawn behind the visible page. What happens there (focus, a pointer event,
 * a mount) is automation's, not the user's, and nothing there is on screen.
 */
export function isDrawnBehind(element: Element): boolean {
    return element.closest(OFFSTAGE_SELECTOR) !== null;
}
