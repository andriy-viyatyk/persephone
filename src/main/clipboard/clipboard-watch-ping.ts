import { PendingRequests } from "../../shared/pending-requests";

const PING_LINE = '{"type":"ping"}';
const SILENT_PING_COUNT = 3;
const SILENT_AFTER_MS = 3_000;

/** Pings to the clipboard watcher. It answers every ping once, in order: the n-th pong answers the n-th ping. */
export class ClipboardWatcherPing {
    private sent = 0;
    private answered = 0;
    private readonly questions = new PendingRequests<number>();
    /** Pings that asked for the sequence; their pongs do not judge the watcher's health. */
    private readonly questionPings = new Set<number>();
    private healthPingsUnanswered = 0;
    private lastPongAt = 0;

    constructor(private readonly write: (line: string) => boolean) {}

    /** A health ping. False when the watcher does not accept it. */
    sendHealthPing(): boolean {
        if (!this.send()) return false;
        this.healthPingsUnanswered += 1;
        return true;
    }

    /** The clipboard sequence number now, or null when the watcher gives no answer in time. */
    currentSequence(timeoutMs: number): Promise<number | null> {
        if (!this.send()) return Promise.resolve(null);
        this.questionPings.add(this.sent);
        const { promise } = this.questions.create(timeoutMs, undefined, { id: this.sent });
        return promise.catch((): null => null);
    }

    /** Take a pong. True when it answers a health ping. */
    accept(sequence: number): boolean {
        this.answered += 1;
        this.healthPingsUnanswered = 0;
        this.lastPongAt = Date.now();
        if (!this.questionPings.delete(this.answered)) return true;
        this.questions.settle(this.answered, sequence);
        return false;
    }

    /** Start the silence measurement again (health monitoring starts). */
    resetSilence(): void {
        this.healthPingsUnanswered = 0;
        this.lastPongAt = Date.now();
    }

    /** Both are needed: a pause of the computer passes time without pings. */
    isSilent(): boolean {
        return this.healthPingsUnanswered >= SILENT_PING_COUNT && Date.now() - this.lastPongAt >= SILENT_AFTER_MS;
    }

    /** The watcher process is new or gone: waiting questions get null. */
    reset(): void {
        this.sent = 0;
        this.answered = 0;
        this.questionPings.clear();
        this.questions.failAll(new Error("The clipboard watcher stopped."));
        this.resetSilence();
    }

    private send(): boolean {
        if (!this.write(PING_LINE)) return false;
        this.sent += 1;
        return true;
    }
}
