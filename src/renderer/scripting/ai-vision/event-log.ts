import { EventLog, parsePath } from "ai-vision";
import type { IAiEvent } from "ai-vision";
import type { ModelReads } from "./model-reads";
import { onDialogClosed } from "../../api/dialogs/dialogs-state";
import rendererEvents from "../../../ipc/renderer/renderer-events";

/** Events that only say "read this page's model again": a session that has not read it need not hear them. */
const MODEL_EVENT_KINDS = new Set(["shape-changed", "board-reloaded"]);

/** Whether an event concerns a caller. Without `reads` (the user's own script, a board) every event does. */
export function isEventFor(entry: IAiEvent, reads: ModelReads | undefined): boolean {
    if (!reads || !MODEL_EVENT_KINDS.has(entry.kind) || !entry.path) return true;
    // Read from the entry itself: subscribers are called from inside `push`, before it returns.
    const page = parsePath(entry.path)[1];
    return page?.type !== "index" || reads.wants(String(page.key), entry.seq);
}

/** `format` of the library over a filtered view; `since` and `recent` stay complete. */
class SessionEventLog extends EventLog {
    private reads?: ModelReads;

    override unseen(cursor: number) {
        const found = super.unseen(cursor);
        return { ...found, entries: found.entries.filter((entry) => isEventFor(entry, this.reads)) };
    }

    /** The events block of one caller. */
    formatFor(cursor: number, reads: ModelReads | undefined) {
        this.reads = reads;
        try {
            return this.format(cursor);
        } finally {
            this.reads = undefined;
        }
    }
}

/** The event history shared by all AiVision calls in this renderer window. */
export const eventLog = new SessionEventLog({ cap: 200, hostOrigin: "persephone" });

/** Record a Windows session lock transition in this renderer's MCP event history. */
export function logSessionLockChanged(locked: boolean, text: string): void {
    eventLog.push({
        kind: locked ? "session-locked" : "session-unlocked",
        text,
    });
}

rendererEvents.eSessionLockChanged.subscribe(({ locked, text }) => logSessionLockChanged(locked, text));

function pagePath(pageId: string, suffix: string): string {
    return `pages[${JSON.stringify(pageId)}]${suffix}`;
}

/** Record a board remote publishing a changed object-model shape. */
export function logShapeChanged(pageId: string): void {
    const path = pagePath(pageId, ".editor.app");
    eventLog.push({
        kind: "shape-changed",
        path,
        text: `The board shape changed; re-read ${path}.`,
    });
}

/** Record a browser page publishing a changed object-model shape. */
export function logBrowserShapeChanged(pageId: string): void {
    const path = pagePath(pageId, ".editor.app");
    eventLog.push({
        kind: "shape-changed",
        path,
        text: `The browser page's shape changed; re-read ${path}.`,
    });
}

/** Record a board frame re-registering after a host-triggered reload. */
export function logBoardReloaded(pageId: string): void {
    const path = pagePath(pageId, ".editor.app");
    eventLog.push({
        kind: "board-reloaded",
        path,
        text: `The board reloaded; re-read ${path}.`,
    });
}

/** Record navigation in a browser page whose tab has been used by an agent. */
export function logBrowserNavigated(pageId: string): void {
    const path = pagePath(pageId, ".editor");
    eventLog.push({
        kind: "navigated",
        path,
        text: `The browser page navigated; re-read ${path}.`,
    });
}

/**
 * Record a real pop-up window opening from a browser page the agent may access.
 * The URL is left out on purpose: sign-in pop-ups carry tokens in it, and `popups` already lists it.
 */
export function logBrowserPopupOpened(pageId: string, popupId: string, openerId: string): void {
    const path = pagePath(pageId, ".editor");
    eventLog.push({
        kind: "popup-opened",
        path,
        text: `A pop-up window ${JSON.stringify(popupId)} opened from ${JSON.stringify(openerId)}; read ${path}.popups, `
            + `drive it with { tabId: ${JSON.stringify(popupId)} } and close it with ${path}.closePopup(${JSON.stringify(popupId)}).`,
    });
}

/** Record a real pop-up window of a browser page closing, whether the page, the user or the agent closed it. */
export function logBrowserPopupClosed(pageId: string, popupId: string): void {
    const path = pagePath(pageId, ".editor");
    eventLog.push({
        kind: "popup-closed",
        path,
        text: `The pop-up window ${JSON.stringify(popupId)} of ${path} closed.`,
    });
}

/**
 * Record the active page changing under an agent that was working with one of the two.
 *
 * Deliberately does NOT say the user did it. Switches the agent itself asks for are suppressed
 * where they are synchronous, but an agent that OPENS a page activates it asynchronously, past
 * the suppression flag — so attributing the change to the user would be wrong a good share of the
 * time. What the agent needs is the consequence, not the culprit.
 */
export function logPageActivated(previousPageId: string, activePageId: string): void {
    const previous = pagePath(previousPageId, "");
    eventLog.push({
        kind: "page-activated",
        path: previous,
        // "hidden" rather than "no longer active" is exact: the one case where a non-active page
        // keeps rendering — the other half of a side-by-side group — is filtered out before this
        // is called, so anything reported here really has lost its layout box.
        text: `The active page is now ${pagePath(activePageId, "")}; ${previous} is hidden, so its `
            + "elements report not visible and window.screen.snapshot() shows the active page. "
            + `Re-activate it with pages.showPage(${JSON.stringify(previousPageId)}) before `
            + "geometry-dependent reads.",
    });
}

/** Record a native renderer dialog reaching its resolution callback. */
export function logDialogAnswered(): void {
    eventLog.push({
        kind: "dialog-answered",
        text: "The user answered a dialog.",
    });
}

/** Install renderer-lifetime logging for every native dialog close. */
export function installDialogAnswerEvents(): () => void {
    return onDialogClosed.subscribe(logDialogAnswered);
}

/** Record a safe Log View dialog answer without its input or selection values. */
export function logLogViewDialogAnswered(
    pageId: string | undefined,
    dialogId: string,
    button: string,
): void {
    const path = pageId ? pagePath(pageId, ".editor") : undefined;
    const target = path ? `; re-read ${path}` : "";
    eventLog.push({
        kind: "dialog-answered",
        ...(path ? { path } : {}),
        text: `The user answered Log View dialog ${JSON.stringify(dialogId)} with ${JSON.stringify(button)}${target}.`,
    });
}

/**
 * The only event producer that stamps remote-authored prose with a board/page origin.
 * Shape and navigation text is host-authored and keeps EventLog's default origin.
 */
export function logRemoteNotify(text: string, path?: string, origin: "board" | "page" = "board"): void {
    const singleLineText = text.replace(/\s+/g, " ").trim();
    eventLog.push({
        kind: "remote-notify",
        ...(path ? { path } : {}),
        text: singleLineText,
        origin,
    });
}

/**
 * Record a toast the agent should know about without being told to look.
 *
 * `ui.alerts` made toasts readable, but only on request, so an error raised by the
 * agent's own last call stayed invisible until it thought to ask — and the whole point of an
 * error toast is that nobody was expecting it. This pushes the same information through the
 * event feed, which every MCP reply already carries.
 *
 * Only `error` and `warning` are reported. `info`/`success` toasts are routine confirmations
 * and would drown the feed in noise for every save and copy.
 */
export function logAlertRaised(key: number, type: "error" | "warning", message: string, hidden?: boolean): void {
    if (hidden) {
        eventLog.push({
            kind: "alert-raised",
            text: `${type === "error" ? "An error" : "A warning"} notification of a private page appeared. Its text is `
                + `hidden from agents. Tell the user; ui.alerts.close(${key}) dismisses it.`,
        });
        return;
    }
    const singleLineText = message.replace(/\s+/g, " ").trim();
    eventLog.push({
        kind: "alert-raised",
        text: `${type === "error" ? "An error" : "A warning"} notification appeared: ${singleLineText} `
            + `Read them all with ui.alerts.list() and dismiss it with ui.alerts.close(${key}).`,
    });
}

export interface GuideButtonSignal {
    readonly stepId: string;
    readonly target: string;
    readonly button: string;
    readonly event: IAiEvent;
}

const guideButtonListeners = new Set<(signal: GuideButtonSignal) => void>();

export function subscribeGuideButton(listener: (signal: GuideButtonSignal) => void): () => void {
    guideButtonListeners.add(listener);
    return () => guideButtonListeners.delete(listener);
}

/** Record a guided-overlay button press and publish its renderer-local correlation signal. */
export function logGuideButton(
    target: string,
    button: string,
    stepId: string,
    path?: string,
): void {
    const event = eventLog.push({
        kind: "guide-button",
        ...(path ? { path } : {}),
        text: `The user pressed ${JSON.stringify(button)} on the guided step for ${JSON.stringify(target)}.`,
    });
    const signal: GuideButtonSignal = { stepId, target, button, event };
    for (const listener of guideButtonListeners) {
        try {
            listener(signal);
        } catch {
            // A local waiter cannot prevent the event from reaching other waiters.
        }
    }
}
