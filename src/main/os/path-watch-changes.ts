import path from "node:path";
import type { PathWatchChange } from "../../ipc/api-types";
import { errMessage } from "../../shared/utils";
import { isPathInside } from "../core/utils";
import { isMissingPathError, pathKey, statFileIdentity, statOrThrow, type FileIdentity } from "./path-watch-paths";

// What the raw events of a batch say happened: the net change of one path, a rename found by file identity,
// and a move that Persephone itself announced.

const MAX_RECENT_RENAME_PATHS = 256;
const RECENT_RENAME_PATH_TTL_MS = 5_000;

export type WatchEventType = "rename" | "change";
export type ChangeType = Extract<PathWatchChange, { type: "created" | "changed" | "deleted" }>["type"];
/** Paths that a watcher saw renamed lately, by key. */
export type RecentRenamePaths = Map<string, { path: string; observedAt: number }>;

/**
 * W3 classification of one path's raw events in a batch. A `rename` toggles existence, so the
 * rename count's parity plus the path's state at flush gives the net effect: odd + present =
 * created, odd + missing = deleted, even + present = changed (deleted then recreated, as an
 * atomic save does), even + missing = created then deleted (dropped). Without renames the path
 * existed throughout unless it is gone now.
 */
export function classify(events: WatchEventType[], existsNow: boolean): ChangeType | undefined {
    const renames = events.filter(eventType => eventType === "rename").length;
    if (renames % 2 === 1) return existsNow ? "created" : "deleted";
    if (renames > 0) return existsNow ? "changed" : undefined;
    return existsNow ? "changed" : "deleted";
}

export function pruneRecentRenamePaths(recent: RecentRenamePaths, at = Date.now()): void {
    for (const [key, candidate] of recent) {
        if (at - candidate.observedAt >= RECENT_RENAME_PATH_TTL_MS) recent.delete(key);
    }
}

export function recordRecentRenamePath(recent: RecentRenamePaths, candidatePath: string): void {
    const candidate = pathKey(candidatePath);
    const at = Date.now();
    pruneRecentRenamePaths(recent, at);
    recent.delete(candidate.key);
    recent.set(candidate.key, { path: candidate.path, observedAt: at });
    while (recent.size > MAX_RECENT_RENAME_PATHS) {
        const oldestKey = recent.keys().next().value;
        if (oldestKey === undefined) break;
        recent.delete(oldestKey);
    }
}

/** Where the missing file `oldPath` went: a lately renamed path with its identity, confirmed twice. */
export async function findIdentityMove(
    recent: RecentRenamePaths,
    oldPath: string,
    saved: FileIdentity,
    stale: () => boolean,
): Promise<string | undefined> {
    const oldKey = pathKey(oldPath).key;
    const isSaved = (identity: FileIdentity | undefined) => identity?.dev === saved.dev && identity.ino === saved.ino;
    for (const [destinationKey, renamed] of recent) {
        if (Date.now() - renamed.observedAt >= RECENT_RENAME_PATH_TTL_MS || destinationKey === oldKey) continue;
        const identity = await statFileIdentity(renamed.path);
        if (stale()) return undefined;
        if (!isSaved(identity)) continue;

        let oldPathMissing = false;
        try {
            await statOrThrow(oldPath);
        } catch (error: unknown) {
            if (isMissingPathError(error)) oldPathMissing = true;
            else console.warn(`Path-watch move validation failed: ${errMessage(error)}`);
        }
        if (!oldPathMissing) continue;

        const confirmed = await statFileIdentity(renamed.path);
        if (stale()) return undefined;
        if (!isSaved(confirmed) || Date.now() - renamed.observedAt >= RECENT_RENAME_PATH_TTL_MS) continue;
        return renamed.path;
    }
    return undefined;
}

export interface MoveIntent {
    moveId: string;
    from: string;
    fromKey: string;
    to: string;
    toKey: string;
    phase: "begun" | "completed";
    createdAt: string;
    expiresAt: number;
    matchedSubscriptionIds: Set<string>;
    suspendedWatcherIds: Set<string>;
    confirmedPaths: Set<string>;
}

export function intentMatchesPath(intent: MoveIntent, candidatePath: string): boolean {
    const candidate = pathKey(candidatePath);
    return candidate.key === intent.fromKey || isPathInside(intent.from, candidate.path);
}

export function mapMovePath(intent: MoveIntent, candidatePath: string): string {
    const relative = path.relative(intent.from, candidatePath);
    return relative ? path.resolve(intent.to, relative) : intent.to;
}
