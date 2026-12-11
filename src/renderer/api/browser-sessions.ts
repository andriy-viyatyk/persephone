import { api } from "../../ipc/renderer/api";
import rendererEvents from "../../ipc/renderer/renderer-events";
import type {
    BrowserSessionEvent,
    BrowserSessionState,
} from "../../shared/browser-session/browser-session-types";

/** Internal client of the main-process browser-session service (not part of `IApp` or the script API). */
export const browserSessions = {
    /** The user acting through Persephone's own UI: any session. */
    user: {
        list: (): Promise<BrowserSessionState[]> => api.browserSessionUserList(),
        show: (id: string): Promise<BrowserSessionState> => api.browserSessionUserShow(id),
        hide: (id: string): Promise<BrowserSessionState> => api.browserSessionUserHide(id),
        close: (id: string): Promise<void> => api.browserSessionUserClose(id),
    },
    onEvent: (listener: (event: BrowserSessionEvent) => void): (() => void) => rendererEvents.eBrowserSessionEvent.subscribe(listener),
};
