import type { BoardFrameSessionId, PageId } from "../board/board-ids";

export type BrowserSessionProfile =
    | { kind: "profile"; name?: string }   // name omitted = settings "browser-default-profile", else the built-in default
    | { kind: "private" }
    | { kind: "tor" };

/** Who controls the session: the board frame connection that opened it. */
export interface BrowserSessionOwner {
    frameSessionId: BoardFrameSessionId;   // the connection that opened it; the session closes with it
    pageId?: PageId;               // the page (tab) that shows the session; absent without a page
    label: string;                 // shown in the window title ("Persephone board name"); data, not catalog text
    hostWebContentsId: number;  // the renderer window hosting the owner's UI; session closes when it is gone
}

export interface BrowserSessionOpenOptions {
    url: string;                   // http(s) only
    profile: BrowserSessionProfile;
    hosts: string[];               // "host" or "host:port" authorities, validated by the caller (US-2273)
    visible: boolean;
    message?: string;              // optional text for the window title while shown
}

export type BrowserSessionAttentionReason = "navigation-blocked";
export interface BrowserSessionAttention { reason: BrowserSessionAttentionReason; url: string }

export interface BrowserSessionState {
    id: string;
    frameSessionId: BoardFrameSessionId;
    pageId?: PageId;               // the page (tab) that shows the session; from BrowserSessionOwner.pageId
    ownerLabel?: string;           // data for the tab tooltip/popover (board name)
    visible: boolean;
    url: string;                 // last committed main-frame URL of the active guest
    title: string;
    profile: BrowserSessionProfile;
    hosts: string[];
    attention?: BrowserSessionAttention;
    message?: string;
}

export type BrowserSessionCloseReason = "owner" | "user" | "owner-gone" | "renderer-gone" | "app-quit";
export type BrowserSessionEvent =
    | { type: "navigate"; state: BrowserSessionState }
    | { type: "visibility"; state: BrowserSessionState }
    | { type: "attention"; state: BrowserSessionState }
    | { type: "close"; state: BrowserSessionState; reason: BrowserSessionCloseReason };

export type BrowserSessionErrorCode =
    "invalid-argument" | "not-found" | "profile-unknown" | "refused" | "off-hosts" | "timeout";
