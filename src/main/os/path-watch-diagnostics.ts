import type { PathWatchBatch, PathWatchChange } from "../../ipc/api-types";
import type { WatchEventType } from "./path-watch-changes";

// Bounded history and counts of the path-watch service, for `main.watchers`.

const MAX_DIAGNOSTIC_ENTRIES = 500;
const MAX_DIAGNOSTIC_CHANGES = 20;
const MAX_RECENT_MOVES = 100;

type RawEventRecord = { at: string; kind: "raw"; watcherRoot: string; eventType: WatchEventType; filename: string | null };
type BatchRecord = { at: string; kind: "batch"; subscriptionId: string; changes: PathWatchChange[]; changeCount: number; rescan?: true; ended?: PathWatchBatch["ended"] };
export type DiagnosticEntry = RawEventRecord | BatchRecord;

interface RecentMove { from: string; to: string; source: "intent" | "identity"; time: string }

const diagnosticEntries: DiagnosticEntry[] = [];
const recentMoves: RecentMove[] = [];
const totals = { events: 0, batches: 0, rescans: 0 };

function append(entry: DiagnosticEntry): void {
    diagnosticEntries.push(entry);
    if (diagnosticEntries.length > MAX_DIAGNOSTIC_ENTRIES) diagnosticEntries.shift();
}

export function recordRawEvent(at: string, watcherRoot: string, eventType: WatchEventType, filename: string | null): void {
    totals.events += 1;
    append({ at, kind: "raw", watcherRoot, eventType, filename: filename?.slice(0, 512) ?? null });
}

export function recordBatch(at: string, subscriptionId: string, batch: PathWatchBatch): void {
    totals.batches += 1;
    if (batch.rescan) totals.rescans += 1;
    append({
        at,
        kind: "batch",
        subscriptionId,
        changes: batch.changes.slice(0, MAX_DIAGNOSTIC_CHANGES).map(change => ({ ...change })),
        changeCount: batch.changes.length,
        ...(batch.rescan ? { rescan: true as const } : {}),
        ...(batch.ended ? { ended: batch.ended } : {}),
    });
}

export function recordConfirmedMove(from: string, to: string, source: "intent" | "identity"): void {
    recentMoves.push({ from, to, source, time: new Date().toISOString() });
    if (recentMoves.length > MAX_RECENT_MOVES) recentMoves.shift();
}

export function getTotals(): { events: number; batches: number; rescans: number } {
    return { ...totals };
}

export function getRecentMoves(): RecentMove[] {
    return recentMoves.map(move => ({ ...move }));
}

export function getRecent(limit = 50): DiagnosticEntry[] {
    const boundedLimit = Number.isFinite(limit) ? Math.max(0, Math.min(MAX_DIAGNOSTIC_ENTRIES, Math.floor(limit))) : 50;
    if (boundedLimit === 0) return [];
    return diagnosticEntries.slice(-boundedLimit).map(entry => entry.kind === "batch"
        ? { ...entry, changes: entry.changes.map(change => ({ ...change })) }
        : { ...entry });
}
