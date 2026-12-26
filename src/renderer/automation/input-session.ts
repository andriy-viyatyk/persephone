import type { CdpSession } from "./CdpSession";
import type { IInputSession } from "./types";

/** Create the shared input session of one CDP session; points are in that session's viewport. */
export function createInputSession(cdp: CdpSession, sessionId?: string): IInputSession {
    return { cdp, sessionId };
}
