import { isDrawnBehind } from "../../core/utils/offstage";

/**
 * Tells this document about a press in a frame, which it cannot see: a browser page, a board, the HTML viewer. Each frame
 * reports its own presses (`guest-pointerdown`, `board:interact`, `html:interact`), and what is open above the page
 * closes as after any press outside of it. The frame's element is the target, because a press in a frame inside of the
 * page popover must keep that open (`PagesView`).
 *
 * `pointerdown`, and not `mousedown`: a drag gesture may suppress the latter, so nothing listens for it.
 */
export function reportFramePress(frame: Element): void {
    // A frame drawn behind the visible page takes automation's input, not the user's.
    if (isDrawnBehind(frame)) return;
    frame.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

/**
 * Automation's input in a page drawn behind moves the focus there for a moment. To the kit that is a press in the frame,
 * which would close the user's menu; so its listeners don't get the event. Call it before anything opens.
 */
export function ignoreFocusBehind(): () => void {
    const onBlur = (event: Event): void => {
        const frame = document.activeElement;
        if (event.target === window && frame?.matches("iframe, webview") && isDrawnBehind(frame)) event.stopImmediatePropagation();
    };
    window.addEventListener("blur", onBlur, true);
    return () => window.removeEventListener("blur", onBlur, true);
}
