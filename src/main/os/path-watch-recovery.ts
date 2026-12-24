import path from "node:path";
import { pathKey } from "./path-watch-paths";

const RECOVERY_FIRST_MS = 250;        // also lets "delete and make again" finish
const RECOVERY_MISSING_MAX_MS = 5_000;
const RECOVERY_AWAY_MAX_MS = 30_000;  // also for "failed": EMFILE, ENOSPC, EPERM must not loop fast

/** `done`: forget the entry. The others say why it still waits. */
export type RecoveryOutcome = "done" | "missing" | "away" | "failed";

interface Entry { id: string; volume: string; attempt: number; due: number }
interface Volume { entries: Set<Entry>; running: boolean; timer?: NodeJS.Timeout; awayAttempt: number; notBefore: number }

const delayFor = (attempt: number, max: number) => Math.min(RECOVERY_FIRST_MS * 2 ** Math.min(attempt, 10), max);

/** When a waiting subscription is checked again: serial per volume, growing delays, no timer when nothing waits. */
export class PathWatchRecovery {
    private readonly entries = new Map<string, Entry>();
    private readonly volumes = new Map<string, Volume>();
    private disposed = false;

    constructor(private readonly check: (id: string, isCurrent: () => boolean) => Promise<RecoveryOutcome>) {}

    get size(): number { return this.entries.size; }

    wait(id: string, target: string, attempt: number): void {
        if (this.disposed) return;
        this.forget(id);
        const volume = pathKey(path.parse(target).root).key;
        const entry: Entry = { id, volume, attempt, due: Date.now() + delayFor(attempt, RECOVERY_MISSING_MAX_MS) };
        this.entries.set(id, entry);
        let state = this.volumes.get(volume);
        if (!state) this.volumes.set(volume, state = { entries: new Set(), running: false, awayAttempt: 0, notBefore: 0 });
        state.entries.add(entry);
        this.schedule(volume);
    }

    forget(id: string): void {
        const entry = this.entries.get(id);
        if (!entry) return;
        this.entries.delete(id);
        this.volumes.get(entry.volume)?.entries.delete(entry);
        this.schedule(entry.volume);
    }

    dispose(): void {
        this.disposed = true;
        for (const state of this.volumes.values()) clearTimeout(state.timer);
        this.volumes.clear();
        this.entries.clear();
    }

    private schedule(volume: string): void {
        const state = this.volumes.get(volume);
        if (!state) return;
        clearTimeout(state.timer);
        state.timer = undefined;
        if (state.running) return;            // the end of the check schedules again
        const next = this.next(state);
        if (!next) { this.volumes.delete(volume); return; }
        state.timer = setTimeout(() => void this.run(volume), Math.max(0, Math.max(next.due, state.notBefore) - Date.now()));
        state.timer.unref?.();
    }

    private next(state: Volume): Entry | undefined {
        let next: Entry | undefined;
        for (const entry of state.entries) if (!next || entry.due < next.due) next = entry;
        return next;
    }

    private async run(volume: string): Promise<void> {
        const state = this.volumes.get(volume);
        const entry = state && this.next(state);
        if (!state || !entry) return this.schedule(volume);
        state.running = true;
        const isCurrent = () => !this.disposed && this.entries.get(entry.id) === entry;
        const outcome = await this.check(entry.id, isCurrent).catch((): RecoveryOutcome => "failed");
        state.running = false;
        if (this.disposed) return;
        const now = Date.now();
        if (outcome === "away") {
            // One check per interval for a volume that is away, whatever the number of entries.
            state.notBefore = now + delayFor(state.awayAttempt++, RECOVERY_AWAY_MAX_MS);
        } else if (state.notBefore) {
            state.notBefore = 0;
            state.awayAttempt = 0;
            for (const waiting of state.entries) waiting.due = now;
        }
        if (isCurrent()) {
            if (outcome === "done") {
                this.entries.delete(entry.id);
                state.entries.delete(entry);
            } else {
                const max = outcome === "missing" ? RECOVERY_MISSING_MAX_MS : RECOVERY_AWAY_MAX_MS;
                entry.due = outcome === "away" ? state.notBefore : now + delayFor(++entry.attempt, max);
            }
        }
        this.schedule(volume);
    }
}
