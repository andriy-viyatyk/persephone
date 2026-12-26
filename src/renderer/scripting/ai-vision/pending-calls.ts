import type { ICallResult } from "ai-vision";
import type { ICallAttention } from "../../../shared/mcp-result-type";
import type { McpScriptResult } from "../ScriptRunner";
import { watchForPendingDialog } from "./attention";
import type { PageDialogScope } from "../../automation/page-dialog-scope";

/** A finished result is freed this long after it finished. */
const PENDING_RESULT_TTL_MS = 5 * 60_000;
/** At most this many finished results are kept; the oldest goes first. Running calls do not count. */
const MAX_FINISHED_RESULTS = 32;

export type PendingSubject = "script" | "call";

/** A script run keeps its raw result (shaped again per reader); any other call keeps its shaped envelope. */
export type PendingPayload =
    | { readonly kind: "script"; readonly result: McpScriptResult }
    | { readonly kind: "call"; readonly path: string; readonly envelope: ICallResult };

export type PendingOutcome =
    | { readonly ok: true; readonly value: PendingPayload }
    | { readonly ok: false; readonly error: unknown };

export type RacedCall =
    | { readonly kind: "settled"; readonly outcome: PendingOutcome }
    | { readonly kind: "dialog"; readonly attention: ICallAttention; readonly fromPage?: boolean }
    | { readonly kind: "running" };

/** A promise that never rejects, so an abandoned call cannot raise `unhandledrejection`. */
export function settleCall(run: () => Promise<PendingPayload>): Promise<PendingOutcome> {
    return (async () => run())().then(
        (value): PendingOutcome => ({ ok: true, value }),
        (error: unknown): PendingOutcome => ({ ok: false, error }),
    );
}

export function payloadOf(outcome: PendingOutcome): PendingPayload {
    if (outcome.ok === false) throw outcome.error;
    return outcome.value;
}

interface IPendingEntry {
    readonly subject: PendingSubject;
    readonly outcome: Promise<PendingOutcome>;
    /** The browser tabs the run drives, for a later reader that waits for it. */
    readonly pageDialogs?: PageDialogScope;
}

class PendingCallRegistry {
    private readonly entries = new Map<string, IPendingEntry>();
    /** Expiry timers of finished entries, in completion order. */
    private readonly finished = new Map<string, ReturnType<typeof setTimeout>>();

    /**
     * Waits for the work, a dialog it opens, or `waitMs`. Stores nothing: a caller that answers "pending" passes
     * `work` to `keep`, which still receives a result that settled in the same tick as the timer or the dialog.
     * `pageDialogs` adds the dialogs of the web pages that the work drives.
     */
    async race(
        start: () => Promise<PendingOutcome>,
        waitMs: number,
        pageDialogs?: PageDialogScope,
    ): Promise<{ raced: RacedCall; work: Promise<PendingOutcome> }> {
        // Before start(): only dialogs opened from here on count.
        const watcher = watchForPendingDialog(pageDialogs);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const work = start();
            const raced = await Promise.race<RacedCall>([
                work.then((outcome): RacedCall => ({ kind: "settled", outcome })),
                watcher.pending.then(({ attention, fromPage }): RacedCall => ({ kind: "dialog", attention, fromPage })),
                new Promise<RacedCall>((resolve) => { timer = setTimeout(() => resolve({ kind: "running" }), waitMs); }),
            ]);
            return { raced, work };
        } finally {
            watcher.dispose();
            if (timer !== undefined) clearTimeout(timer);
        }
    }

    keep(subject: PendingSubject, outcome: Promise<PendingOutcome>, pageDialogs?: PageDialogScope): string {
        const runId = globalThis.crypto.randomUUID();
        this.entries.set(runId, { subject, outcome, pageDialogs });
        void outcome.then(() => this.expireLater(runId));
        return runId;
    }

    /** Reading never removes an entry. */
    get(runId: string): IPendingEntry | undefined {
        return this.entries.get(runId);
    }

    private expireLater(runId: string): void {
        this.finished.set(runId, setTimeout(() => this.remove(runId), PENDING_RESULT_TTL_MS));
        while (this.finished.size > MAX_FINISHED_RESULTS) {
            this.remove(this.finished.keys().next().value as string);
        }
    }

    private remove(runId: string): void {
        clearTimeout(this.finished.get(runId));
        this.finished.delete(runId);
        this.entries.delete(runId);
    }
}

export const pendingCalls = new PendingCallRegistry();
