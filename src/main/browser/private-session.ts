import { session, type Session, type WebContents } from "electron";
import { errMessage } from "../../shared/utils";
import { appPartition } from "../core/constants";
import { torService } from "../network/tor-service";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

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
    await endStep(partition, "keep the route", () => current.end.keepRoute());
    await emptyPrivateSession(session.fromPartition(partition), partition);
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
 * Release everything an ended private session still holds. Electron never destroys a session, so without this a
 * closed page's storage, caches and pooled connections stay in memory until the app quits. The proxy is not
 * touched here: an ended session is never set direct.
 */
async function emptyPrivateSession(ses: Session, partition: string): Promise<void> {
    await endStep(partition, "close connections", () => ses.closeAllConnections());
    await Promise.all([
        endStep(partition, "clear storage", () => ses.clearStorageData()), // cookies, service workers, cache storage
        endStep(partition, "clear the cache", () => ses.clearCache()),
        endStep(partition, "clear the code caches", () => ses.clearCodeCaches({})),
        endStep(partition, "clear the host resolver cache", () => ses.clearHostResolverCache()),
        endStep(partition, "clear the auth cache", () => ses.clearAuthCache()),
    ]);
}

/**
 * True when `ses` belongs to a private web page: a Tor page, or an Incognito page (an in-memory session),
 * and their popups. The app window's own session is in-memory too, but is not a web page. Proxied profiles
 * are persistent and are not private. This is the one definition of "private page session" in main.
 */
export function isPrivatePageSession(ses: Session): boolean {
    return torService.isTorSession(ses) || (!ses.isPersistent() && ses !== session.fromPartition(appPartition));
}
