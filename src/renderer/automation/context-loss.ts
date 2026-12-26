import { errMessage } from "../../shared/utils";

// Main's wording for a CDP session that ended, lower case.
const SESSION_GONE_MESSAGE = "session with given id not found";

const CONTEXT_LOSS_MESSAGES = [
    "cannot find context with specified id",
    "inspected target navigated or closed",
    "target closed while handling command",
    // Main's answer when the guest WebContents is already gone (a popup that closed itself on press).
    "webcontents not found or destroyed",
    // `<webview>.executeJavaScript` (board session calls) when the guest or its frame vanished mid-call.
    "object has been destroyed",
    "render frame was disposed",
    "execution context was destroyed",
    // The frame of the command went away, and its CDP session with it.
    SESSION_GONE_MESSAGE,
];

export function isAutomationContextLoss(error: unknown): boolean {
    const message = errMessage(error).toLowerCase();
    return CONTEXT_LOSS_MESSAGES.some(text => message.includes(text));
}

// A locator wait reads these as "not yet". A closed page or a gone frame session is not listed: it fails at once.
const LOST_NODE_MESSAGES = ["no node with given id", "does not belong to the document"];
const REPLACED_DOCUMENT_MESSAGES = [
    "cannot find context with specified id",
    "execution context was destroyed",
    "inspected target navigated or closed",
];

/** The frame of the command went away, and its CDP session with it. */
export function isFrameSessionGone(error: unknown): boolean {
    return errMessage(error).toLowerCase().includes(SESSION_GONE_MESSAGE);
}

/** A node was removed between the query that found it and the command that used it. */
export function isLostNodeError(error: unknown): boolean {
    const message = errMessage(error).toLowerCase();
    return LOST_NODE_MESSAGES.some(text => message.includes(text));
}

/** The page changed under a locator query: ask again. */
export function isTransientLocatorError(error: unknown): boolean {
    const message = errMessage(error).toLowerCase();
    return isLostNodeError(error) || REPLACED_DOCUMENT_MESSAGES.some(text => message.includes(text));
}

export function transientLocatorReason(error: unknown): string {
    return isLostNodeError(error) ? "Element is detached." : "The page is navigating.";
}
