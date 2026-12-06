import { BoardBrowserSessions } from "../BoardBrowserSessions";
import type { BoardBridgeConnections } from "../BoardBridgeConnections";
import type { BoardRpcSlice } from "./types";

type BrowserSessionDomainKeys =
    | "browserSessionOpen" | "browserSessionShow" | "browserSessionHide"
    | "browserSessionClose" | "browserSessionOpenInBrowserTab" | "browserSessionCall";

export function createBrowserSessionHandlers(dependencies: {
    connections: BoardBridgeConnections;
    currentTimeout: () => number | undefined;
}) {
    const sessions = new BoardBrowserSessions(dependencies);
    const handlers = {
        browserSessionOpen: { permission: "browser-session", liveFrameOnly: true, handle: (entry, id, options) => sessions.open(entry, id, options) },
        browserSessionShow: { permission: "browser-session", liveFrameOnly: true, handle: (entry, sessionId, options) => sessions.show(entry, sessionId, options) },
        browserSessionHide: { permission: "browser-session", liveFrameOnly: true, handle: (entry, sessionId) => sessions.hide(entry, sessionId) },
        // No gate: a board may always close what it owns.
        browserSessionClose: { handle: (entry, sessionId) => sessions.close(entry, sessionId) },
        browserSessionOpenInBrowserTab: { permission: "browser-session", liveFrameOnly: true, handle: (entry, sessionId) => sessions.openInBrowserTab(entry, sessionId) },
        browserSessionCall: {
            permission: "browser-session",
            liveFrameOnly: true,
            handle: (entry, sessionId, method, args, options) => sessions.call(entry, sessionId, method, args ?? [], options),
        },
    } satisfies BoardRpcSlice<BrowserSessionDomainKeys>;
    return {
        handlers,
        closeBrowserSessions: (boardId: string): void => sessions.closeAll(boardId),
        recheckBrowserSessions: (boardRoot: string): Promise<void> => sessions.recheck(boardRoot),
    };
}
