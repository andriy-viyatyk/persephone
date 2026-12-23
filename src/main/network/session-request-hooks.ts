/**
 * A session can have one listener per `webRequest` event. This module owns `onBeforeSendHeaders`,
 * `onCompleted` and `onErrorOccurred`, and calls the Windows sign-in step and the network log.
 */
import { app, Session } from "electron";
import { captureNetworkStart, logRequest, recordCompleted, recordFailed } from "./network-logger";
import { addWindowsSsoHeaders, redactWindowsSsoHeaders, wantsWindowsSso } from "../os/windows-sso";

/** Sessions already hooked — prevent double-hooking. */
const hookedSessions = new WeakSet<Session>();

/**
 * Attach webRequest listeners to a session for network logging.
 * Idempotent via WeakSet guard.
 */
function hookSession(ses: Session): void {
    if (hookedSessions.has(ses)) return;
    hookedSessions.add(ses);

    const filter = { urls: ["http://*/*", "https://*/*"] };

    ses.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
        captureNetworkStart(details);
        // Skip OPTIONS preflight requests — not useful as resources
        if (details.method === "OPTIONS") {
            callback({ requestHeaders: details.requestHeaders });
            return;
        }

        if (wantsWindowsSso(ses, details.url, details.resourceType)) {
            void addWindowsSsoHeaders(details.url, details.requestHeaders).then((requestHeaders) => {
                logRequest(details, redactWindowsSsoHeaders(requestHeaders));
                callback({ requestHeaders });
            });
            return;
        }

        logRequest(details, { ...details.requestHeaders });
        // Pass through unchanged
        callback({ requestHeaders: details.requestHeaders });
    });

    ses.webRequest.onCompleted(filter, (details) => recordCompleted(details));
    ses.webRequest.onErrorOccurred(filter, (details) => recordFailed(details));
}

export function initSessionRequestHooks(): void {
    app.on("session-created", (ses: Session) => hookSession(ses));
}
