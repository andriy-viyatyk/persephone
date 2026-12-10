import { session, type Session } from "electron";
import { appPartition } from "../constants";
import { torService } from "../tor-service";

/**
 * True when `ses` belongs to a private web page: a Tor page, or an Incognito page (an in-memory session),
 * and their popups. The app window's own session is in-memory too, but is not a web page. Proxied profiles
 * are persistent and are not private. This is the one definition of "private page session" in main.
 */
export function isPrivatePageSession(ses: Session): boolean {
    return torService.isTorSession(ses) || (!ses.isPersistent() && ses !== session.fromPartition(appPartition));
}
