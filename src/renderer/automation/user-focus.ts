import { isDrawnBehind } from "../core/utils/offstage";

/**
 * The keyboard focus of the app window belongs to the user. A trusted mouse press on a guest moves it there, also when
 * the guest is drawn behind the visible page, and trusted keys go to the guest that holds it, not to the one that a
 * command addresses.
 */

/** What had the focus before automation moved it. Kept here so that a parallel operation does not take it for ours. */
let userFocus: HTMLElement | undefined;

/** Record where the user is. Focus in a page that is drawn behind is automation's own and is not recorded. */
export function noteUserFocus(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !isDrawnBehind(active)) userFocus = active;
}

/**
 * Before an operation on the documents whose `<webview>` or `<iframe>` `hosts()` returns. `sendsKeys`: take the focus
 * from another guest first, or the keys go to it. Returns the step that gives the user's focus back.
 */
export function holdUserFocus(hosts: () => Element[], sendsKeys: boolean): () => void {
    noteUserFocus();
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const saved = userFocus;
    const addressed = hosts();
    const behind = addressed.some(isDrawnBehind);
    let blurred = false;
    if (sendsKeys && addressed.length && active && /^(WEBVIEW|IFRAME)$/.test(active.tagName) && !addressed.includes(active)) {
        active.blur();
        blurred = true;
    }

    return () => {
        if (!behind && !blurred) return;
        const now = document.activeElement;
        const ours = !now || (now !== saved && (hosts().includes(now) || isDrawnBehind(now))) || (blurred && now === document.body);
        // The operation, or the user, put the focus somewhere else: leave it there.
        if (!ours) return;
        const back = saved && saved !== document.body && saved.isConnected && saved.getClientRects().length ? saved : undefined;
        // With nowhere to go back to, a page that the user has switched to meanwhile keeps the focus.
        if (now instanceof HTMLElement && now !== document.body && (back || isDrawnBehind(now))) {
            // A webview gives the focus up only when it is taken from it first.
            now.blur();
        }
        back?.focus({ preventScroll: true });
    };
}
