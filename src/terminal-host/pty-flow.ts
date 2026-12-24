import type { IPty } from "./session-types";
import { isProcessAlive } from "./session-kill";

/** A paused pty of an ended process is resumed within this; node-pty drops its held output after 200 ms (Linux) / 1 s (Windows). */
const EXIT_WATCH_MS = 50;

export type PtyHold = "consumer" | "channel" | "attach" | "mirror";

/**
 * The one place that decides whether the pty may run: paused while at least one hold is set, never after the process
 * ended. Nobody else calls `pause()` or `resume()`.
 */
export class PtyFlow {
    private readonly holds = new Set<PtyHold>();
    private pty: IPty | undefined;
    private paused = false;
    private over = false;
    private exitWatch: ReturnType<typeof setInterval> | undefined;

    /** Holds set before the spawn apply now. */
    start(pty: IPty): void { this.pty = pty; this.apply(); }
    hold(reason: PtyHold): void { this.holds.add(reason); this.apply(); }
    release(reason: PtyHold): void { this.holds.delete(reason); this.apply(); }
    /** The process ended or the session closes: run for good, so that node-pty hands out what it holds. */
    end(): void { this.over = true; this.apply(); }

    private apply(): void {
        const pty = this.pty;
        if (!pty) return;
        const pause = !this.over && this.holds.size > 0;
        if (pause === this.paused) return;
        this.paused = pause;
        if (pause) {
            pty.pause();
            this.exitWatch = setInterval(() => { if (!isProcessAlive(pty.pid)) this.end(); }, EXIT_WATCH_MS);
        } else {
            clearInterval(this.exitWatch);
            this.exitWatch = undefined;
            pty.resume();
        }
    }
}
