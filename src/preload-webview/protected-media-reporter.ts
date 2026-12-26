import { BrowserGuestMessageChannel, sendToHost } from "../ipc/browser-guest-messages";

/**
 * A refused `encrypted-media` of this document: the host may ask the user (Incognito). A page can call the API in a
 * loop, so one document reports at most once.
 */
export function installProtectedMediaReporter(): void {
    const { ipcRenderer } = require("electron");
    let reported = false;
    const observer = new ReportingObserver((reports) => {
        if (reported) return;
        if (!reports.some((report) => (report.body as { featureId?: string } | null)?.featureId === "encrypted-media")) return;
        reported = true;
        observer.disconnect();
        sendToHost(ipcRenderer, { channel: BrowserGuestMessageChannel.protectedMediaRefused });
    }, { types: ["permissions-policy-violation"], buffered: true });
    observer.observe();
}
