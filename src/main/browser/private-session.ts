import { session, type Session, type WebContents } from "electron";
import { errMessage } from "../../shared/utils";
import { appPartition } from "../core/constants";
import { torService } from "../network/tor-service";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { emptySession } from "./empty-session";

/**
 * Main owns the life of a private session (a Tor or an Incognito partition): which one is open, for which window,
 * and when it ends. It ends when the renderer releases its page, or when that window is destroyed, crashes or
 * reloads. An ended partition is never opened again.
 */

/** What one kind of private session does at its end, around the common emptying. */
export interface PrivateSessionEnd {
    /** Runs first, synchronously up to its first await: stop offering the session and keep it on its route. Never sets it direct. */
    keepRoute(): Promise<void>;
    /** Runs after the session was emptied: release what the page held. */
    afterEmptied?(): void;
}

interface OpenPrivateSession {
    host: WebContents;
    end: PrivateSessionEnd;
    stopWatching: () => void;
}

const openSessions = new Map<string, OpenPrivateSession>();
/** Partition ids are random per page and never reused, so an ended one stays refused for the run. */
const endedPartitions = new Set<string>();

const endListeners = new Set<(ses: Session) => void>();
const endedSessions = new WeakSet<Session>();

/** Calls `listener` once for each private session that ends, synchronously, before the session is emptied. */
export function onPrivateSessionEnded(listener: (ses: Session) => void): () => void {
    endListeners.add(listener);
    return () => { endListeners.delete(listener); };
}

export function isEndedPrivateSession(ses: Session): boolean {
    return endedSessions.has(ses);
}

/**
 * `host` is putting a page on `partition`'s route. False when the session may not be opened: it ended, the host is
 * destroyed, another window holds it, or the partition is not a private one (persistent, or the app's).
 */
export function openPrivateSession(partition: string, host: WebContents, end: PrivateSessionEnd): boolean {
    if (partition.startsWith("persist:") || partition === appPartition) return false;
    if (endedPartitions.has(partition) || host.isDestroyed()) return false;
    const current = openSessions.get(partition);
    if (current) return current.host === host;
    const stopWatching = onWebContentsGone(host, () => { void endPrivateSession(partition); });
    openSessions.set(partition, { host, end, stopWatching });
    return true;
}

/** Ends the session once. `requester` is the window releasing it; a window that does not hold it is ignored. */
export async function endPrivateSession(partition: string, requester?: WebContents): Promise<void> {
    const current = openSessions.get(partition);
    if (requester && current && current.host !== requester) return;
    if (endedPartitions.has(partition)) return;
    endedPartitions.add(partition); // before any await: a late arm/start/apply is refused
    if (!current) return;
    openSessions.delete(partition);
    current.stopWatching();
    const ses = session.fromPartition(partition);
    endedSessions.add(ses);
    for (const listener of endListeners) {
        try { listener(ses); }
        catch (error) { console.warn(`[private-session] Could not announce the end of ${partition}: ${errMessage(error)}`); }
    }
    await endStep(partition, "keep the route", () => current.end.keepRoute());
    for (const failure of await emptySession(ses)) {
        console.warn(`[private-session] Could not empty ${partition}: ${failure}`);
    }
    await endStep(partition, "release", async () => current.end.afterEmptied?.());
}

/** Runs one step of an end; a failure is logged and does not skip the others. */
async function endStep(partition: string, name: string, step: () => Promise<unknown>): Promise<void> {
    try {
        await step();
    } catch (error) {
        console.warn(`[private-session] Could not ${name} for ${partition}: ${errMessage(error)}`);
    }
}

/**
 * True when `ses` belongs to a private web page: a Tor page, or an Incognito page (an in-memory session),
 * and their popups. The app window's own session is in-memory too, but is not a web page. Proxied profiles
 * are persistent and are not private. This is the one definition of "private page session" in main.
 */
export function isPrivatePageSession(ses: Session): boolean {
    return torService.isTorSession(ses) || (!ses.isPersistent() && ses !== session.fromPartition(appPartition));
}
