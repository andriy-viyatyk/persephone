import { api } from "../../ipc/renderer/api";
import rendererEvents from "../../ipc/renderer/renderer-events";
import type {
    BrowserSessionEvent,
    BrowserSessionOpenOptions,
    BrowserSessionState,
} from "../../shared/browser-session/browser-session-types";

/** Internal client of the main-process browser-session service (not part of `IApp` or the script API). */
export const browserSessions = {
    open: (options: BrowserSessionOpenOptions): Promise<BrowserSessionState> => api.browserSessionOpen(options),
    show: (id: string, options?: { message?: string }): Promise<BrowserSessionState> => api.browserSessionShow(id, options),
    hide: (id: string): Promise<BrowserSessionState> => api.browserSessionHide(id),
    close: (id: string): Promise<void> => api.browserSessionClose(id),
    openInBrowserTab: (id: string): Promise<{ pageId?: string; sameProfile: boolean }> => api.browserSessionOpenInBrowserTab(id),
    list: (): Promise<BrowserSessionState[]> => api.browserSessionList(),
    /** The user acting through Persephone's own UI: any session, not just this window's. */
    user: {
        list: (): Promise<BrowserSessionState[]> => api.browserSessionUserList(),
        show: (id: string): Promise<BrowserSessionState> => api.browserSessionUserShow(id),
        hide: (id: string): Promise<BrowserSessionState> => api.browserSessionUserHide(id),
        close: (id: string): Promise<void> => api.browserSessionUserClose(id),
    },
    onEvent: (listener: (event: BrowserSessionEvent) => void): (() => void) => rendererEvents.eBrowserSessionEvent.subscribe(listener),
};
