import type { BrowserSessionsApi } from "../contracts/browser-sessions";
import { browserSessions } from "../../main/browser-session/BrowserSessionService";
import { requireAppWindow, requireBrowserSessionWindow } from "../../main/ipc/ipc-sender-policies";
import { codedError } from "../../shared/coded-error";
import { bindDomain } from "./endpoint-registry";

export function initBrowserSessionHandlers(): void {
    bindDomain<BrowserSessionsApi>({
        browserSessionWindowReady: async (event) => { browserSessions.markWindowReady(event.sender); },
        browserSessionUserList: async () => browserSessions.listAll(),
        browserSessionUserShow: async (_event, id) => browserSessions.showByUser(id),
        browserSessionUserHide: async (_event, id) => browserSessions.hideByUser(id),
        browserSessionUserClose: (_event, id) => browserSessions.closeByUser(id),
        browserSessionReadSiteScript: async (event) => {
            const id = browserSessions.sessionIdOf(event.sender);
            if (!id) throw codedError("not-found", "Not a browser-session window.");
            return browserSessions.readSiteScript(id);
        },
    }, {
        browserSessionWindowReady: { policy: requireBrowserSessionWindow },
        browserSessionUserList: { policy: requireAppWindow },
        browserSessionUserShow: { policy: requireAppWindow },
        browserSessionUserHide: { policy: requireAppWindow },
        browserSessionUserClose: { policy: requireAppWindow },
        browserSessionReadSiteScript: { policy: requireBrowserSessionWindow },
    });
}
