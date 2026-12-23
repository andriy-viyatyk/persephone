// Which partition a main-process browser session has, remembered when main first uses the session.
import { session, type Session } from "electron";
import { parseBrowserPartition, type BrowserPartition } from "../../shared/browser-partition";

const partitions = new WeakMap<Session, BrowserPartition>();

/** `session.fromPartition` for a browser partition: main remembers what the session is. */
export function sessionFor(partition: string): Session {
    const ses = session.fromPartition(partition);
    const parsed = parseBrowserPartition(partition);
    if (parsed) partitions.set(ses, parsed);
    return ses;
}

/** Undefined for a session that is not a known browser session. */
export function partitionOf(ses: Session): BrowserPartition | undefined {
    return partitions.get(ses);
}
