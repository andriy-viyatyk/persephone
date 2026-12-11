import { errMessage } from "../../shared/utils";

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
];

export function isAutomationContextLoss(error: unknown): boolean {
    const message = errMessage(error).toLowerCase();
    return CONTEXT_LOSS_MESSAGES.some(text => message.includes(text));
}
