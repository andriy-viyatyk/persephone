import { webContents, type Session } from "electron";
import { isExactSiteExtensionHost } from "../../shared/site-extension-validation";
import { compileRequestRules, validateSiteExtensionRequestRules } from "../../shared/site-extension-request-rules";
import { isPersistentBrowserProfilePartition } from "../browser/browser-partition-policy";
import { isPrivatePageSession } from "../browser/private-session";
import { sessionFor } from "../browser/session-partitions";

type CompiledSnapshot = Readonly<Record<string, (url: string) => boolean>>;

class SiteExtensionRequestService {
    private snapshot: CompiledSnapshot = Object.freeze(Object.create(null) as Record<string, (url: string) => boolean>);
    private readonly registeredSessions = new WeakSet<Session>();

    replaceSnapshot(raw: unknown): void {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid site-extension request-rule snapshot.");
        const next = Object.create(null) as Record<string, (url: string) => boolean>;
        for (const [host, rawRules] of Object.entries(raw)) {
            if (!isExactSiteExtensionHost(host)) throw new Error("Invalid host in site-extension request-rule snapshot.");
            const rules = validateSiteExtensionRequestRules(rawRules);
            if (!rules) throw new Error(`Invalid request rules for ${host}.`);
            if (rules.length) next[host] = compileRequestRules(rules);
        }
        this.snapshot = Object.freeze(next);
    }

    registerPartition(partition: unknown): void {
        if (!isPersistentBrowserProfilePartition(partition)) return;
        this.register(sessionFor(partition));
    }

    private register(ses: Session): void {
        if (this.registeredSessions.has(ses)) return;
        this.registeredSessions.add(ses);
        const listener = (details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void): void => {
            let cancel = false;
            try {
                if (details.resourceType !== "mainFrame" && Number.isSafeInteger(details.webContentsId)
                    && details.webContentsId >= 0) {
                    const contents = webContents.fromId(details.webContentsId);
                    if (contents && !contents.isDestroyed() && contents.getType() === "webview"
                        && !isPrivatePageSession(contents.session) && contents.session === ses) {
                        try {
                            const topLevel = new URL(contents.getURL());
                            if (topLevel.protocol === "https:") {
                                const matcher = this.snapshot[topLevel.hostname];
                                cancel = matcher?.(details.url) ?? false;
                            }
                        } catch { /* Invalid committed URLs and request URLs pass through. */ }
                    }
                }
            } catch (error: unknown) {
                console.error("Site-extension request rule evaluation failed.", error);
            }
            callback({ cancel });
        };
        ses.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, listener);
    }
}

export const siteExtensionRequestService = new SiteExtensionRequestService();
export function registerSiteExtensionRequestSession(partition: unknown): void {
    siteExtensionRequestService.registerPartition(partition);
}
