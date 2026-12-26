// Which partition a main-process browser session has, remembered when main first uses the session.
import path from "node:path";
import { session, type Session } from "electron";
import { parseBrowserPartition, type BrowserPartition } from "../../shared/browser-partition";

const partitions = new WeakMap<Session, BrowserPartition>();

/** `session.fromPartition` for a browser partition: main remembers what the session is. */
export function sessionFor(partition: string): Session {
    const ses = session.fromPartition(partition);
    const parsed = parseBrowserPartition(partition);
    if (parsed) {
        // Once per session, and before its first page loads.
        if (!partitions.has(ses)) {
            ses.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "preload-dns-opt-out.js") });
        }
        partitions.set(ses, parsed);
    }
    return ses;
}

/** The kind of a web page's session. An in-memory session main does not know counts as Tor, the strictest. */
export function webSessionKind(ses: Session): BrowserPartition["kind"] {
    return partitions.get(ses)?.kind ?? (ses.isPersistent() ? "profile" : "tor");
}

/** Undefined for a session that is not a known browser session. */
export function partitionOf(ses: Session): BrowserPartition | undefined {
    return partitions.get(ses);
}
