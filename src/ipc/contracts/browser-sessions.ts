import type {
    BrowserSessionEvent,
    BrowserSessionOpenOptions,
    BrowserSessionState,
} from "../../shared/browser-session/browser-session-types";
import type { EventObject } from "./event-object";

export interface BrowserSessionsApi {
    /** Session renderer only: the window finished booting and can receive typed requests. */
    browserSessionWindowReady: () => Promise<void>;
    browserSessionOpen: (options: BrowserSessionOpenOptions) => Promise<BrowserSessionState>;
    browserSessionShow: (id: string, options?: { message?: string }) => Promise<BrowserSessionState>;
    browserSessionHide: (id: string) => Promise<BrowserSessionState>;
    browserSessionClose: (id: string) => Promise<void>;
    browserSessionOpenInBrowserTab: (id: string) => Promise<{ pageId?: string; sameProfile: boolean }>;
    browserSessionList: () => Promise<BrowserSessionState[]>;
    /** The user acting through Persephone's own UI (the sessions tab button); any session, app windows only. */
    browserSessionUserList: () => Promise<BrowserSessionState[]>;
    browserSessionUserShow: (id: string) => Promise<BrowserSessionState>;
    browserSessionUserHide: (id: string) => Promise<BrowserSessionState>;
    browserSessionUserClose: (id: string) => Promise<void>;
    /** Session renderer only: the current text of the board site script, re-read and re-checked by main on every call. */
    browserSessionReadSiteScript: () => Promise<string>;
}

export interface BrowserSessionsEvents {
    eBrowserSessionEvent: EventObject<BrowserSessionEvent>;
}
