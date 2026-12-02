import { app, type IpcMainEvent } from "electron";
import type { BrowserSessionsApi } from "../contracts/browser-sessions";
import type { BrowserSessionOwner } from "../../shared/browser-session/browser-session-types";
import { browserSessions } from "../../main/browser-session/BrowserSessionService";
import { requireAppWindow, requireBrowserSessionWindow } from "../../main/ipc-sender-policies";
import { codedError } from "../../shared/coded-error";
import { browserSessionSiteScripts } from "../../main/browser-session/BrowserSessionSiteScripts";
import { bindDomain } from "./endpoint-registry";

/** A renderer-originated session is owned by the calling window; the owner is built here from the sender, never from the payload. */
function ownerOf(event: IpcMainEvent): BrowserSessionOwner {
    return { id: `window:${event.sender.id}`, label: app.name, hostWebContentsId: event.sender.id };
}

export function initBrowserSessionHandlers(): void {
    bindDomain<BrowserSessionsApi>({
        browserSessionWindowReady: async (event) => { browserSessions.markWindowReady(event.sender); },
        browserSessionOpen: (event, options) => browserSessions.open(ownerOf(event), options),
        browserSessionShow: async (event, id, options) => browserSessions.show(ownerOf(event).id, id, options),
        browserSessionHide: async (event, id) => browserSessions.hide(ownerOf(event).id, id),
        browserSessionClose: (event, id) => browserSessions.close(ownerOf(event).id, id),
        browserSessionOpenInBrowserTab: (event, id) => browserSessions.openInBrowserTab(ownerOf(event).id, id),
        browserSessionList: async (event) => browserSessions.list(ownerOf(event).id),
        browserSessionUserList: async () => browserSessions.listAll(),
        browserSessionUserShow: async (_event, id) => browserSessions.showByUser(id),
        browserSessionUserHide: async (_event, id) => browserSessions.hideByUser(id),
        browserSessionUserClose: (_event, id) => browserSessions.closeByUser(id),
        browserSessionReadSiteScript: async (event) => {
            const id = browserSessions.sessionIdOf(event.sender);
            if (!id) throw codedError("not-found", "Not a browser-session window.");
            return browserSessionSiteScripts.read(id);
        },
    }, {
        browserSessionWindowReady: { policy: requireBrowserSessionWindow },
        browserSessionOpen: { policy: requireAppWindow },
        browserSessionShow: { policy: requireAppWindow },
        browserSessionHide: { policy: requireAppWindow },
        browserSessionClose: { policy: requireAppWindow },
        browserSessionOpenInBrowserTab: { policy: requireAppWindow },
        browserSessionList: { policy: requireAppWindow },
        browserSessionUserList: { policy: requireAppWindow },
        browserSessionUserShow: { policy: requireAppWindow },
        browserSessionUserHide: { policy: requireAppWindow },
        browserSessionUserClose: { policy: requireAppWindow },
        browserSessionReadSiteScript: { policy: requireBrowserSessionWindow },
    });
}
