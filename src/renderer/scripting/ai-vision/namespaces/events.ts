import {
    numberRule,
    validateCallArguments,
    type IAiMember,
    type IAiVisionDescriptor,
    type IAiEvent,
    type EventLog,
} from "ai-vision";

const RECENT_ARGUMENTS = [
    numberRule("limit", "events.recent(50)", { required: false }),
] as const;

const SINCE_ARGUMENTS = [
    numberRule("seq", "events.since(1)", { minimum: 0 }),
] as const;

const WAIT_ARGUMENTS = [
    numberRule("timeoutMs", "events.wait(50000)", { required: false, minimum: 1 }),
] as const;

const EVENTS_MEMBERS: readonly IAiMember[] = [
    { name: "recent", kind: "method", signature: "recent(limit = 50)", summary: "Newest retained events, newest first." },
    { name: "since", kind: "method", signature: "since(seq)", summary: "Retained events newer than seq.", help: "No limit beyond the 200 retained entries; use the call's maxLength to bound the text." },
    { name: "count", kind: "property", summary: "Events retained in this window's log (ring of 200)." },
    { name: "wait", kind: "method", signature: "wait(timeoutMs?)", summary: "Wait for the next event (default 50 s, max 110 s); if it returns pending: true, call it again." },
];

const EVENTS_HELP = "If `wait()` returns `pending: true`, call `events.wait()` again. Page switches you asked for yourself are not reported, nor are moves between two grouped pages. After a `page-activated` event the page you were working with is hidden: its `elements` report not visible and `window.screen.snapshot()` shows the active page, so call `pages.showPage(pageId)` before anything geometry-dependent. `shape-changed` and `board-reloaded` reach a session only for a page whose `editor.app` it has read; `events.recent()` and `events.since()` list all.";

interface EventsWaitResult {
    pending: boolean;
    waitedMs: number;
    event?: IAiEvent;
    timeoutMs?: number;
    clampedFrom?: number;
}

function timeoutMetadata(requestedTimeoutMs: number | undefined): Record<string, number> {
    return requestedTimeoutMs !== undefined && requestedTimeoutMs > 110_000
        ? { timeoutMs: 110_000, clampedFrom: requestedTimeoutMs }
        : {};
}

export class EventsNode {
    constructor(
        private readonly eventLog: EventLog,
        private readonly getCursor: () => number,
        /** Which events concern the caller; `recent` and `since` list all. */
        private readonly wants: (entry: IAiEvent) => boolean = () => true,
    ) {}

    recent(...args: unknown[]): readonly IAiEvent[] {
        const [limit] = validateCallArguments("events.recent", args, RECENT_ARGUMENTS, { maxArgs: 1 });
        return this.eventLog.recent(limit);
    }

    since(...args: unknown[]): readonly IAiEvent[] {
        const [seq] = validateCallArguments("events.since", args, SINCE_ARGUMENTS, { maxArgs: 1 });
        return this.eventLog.since(seq);
    }

    get count(): number {
        return this.eventLog.count;
    }

    wait(...args: unknown[]): Promise<EventsWaitResult> {
        const [requestedTimeoutMs] = validateCallArguments(
            "events.wait",
            args,
            WAIT_ARGUMENTS,
            { maxArgs: 1 },
        );
        const effectiveTimeoutMs = Math.min(requestedTimeoutMs ?? 50_000, 110_000);
        const metadata = timeoutMetadata(requestedTimeoutMs);
        const startedAt = Date.now();

        // A renderer restart resets this module's sequence space; an old main-side cursor can then
        // be ahead of lastSeq and would otherwise make the restarted session permanently deaf.
        const cursor = this.getCursor();
        const effectiveCursor = cursor > this.eventLog.lastSeq ? 0 : cursor;
        const immediate = this.eventLog.unseen(effectiveCursor).entries.find(this.wants);
        if (immediate) {
            return Promise.resolve({ pending: false, waitedMs: 0, event: immediate, ...metadata });
        }

        return new Promise<EventsWaitResult>((resolve) => {
            let settled = false;
            const cleanupState: {
                timer?: ReturnType<typeof setTimeout>;
                unsubscribe?: () => void;
            } = {};

            const finish = (result: EventsWaitResult): void => {
                if (settled) return;
                settled = true;
                if (cleanupState.timer !== undefined) clearTimeout(cleanupState.timer);
                cleanupState.unsubscribe?.();
                resolve(result);
            };

            const onEvent = (entry: IAiEvent): void => {
                if (entry.seq <= effectiveCursor || !this.wants(entry)) return;
                finish({
                    pending: false,
                    waitedMs: Math.max(0, Date.now() - startedAt),
                    event: entry,
                    ...metadata,
                });
            };

            cleanupState.unsubscribe = this.eventLog.subscribe(onEvent);
            cleanupState.timer = setTimeout(() => {
                finish({
                    pending: true,
                    waitedMs: Math.max(0, Date.now() - startedAt),
                    ...metadata,
                });
            }, effectiveTimeoutMs);

            const afterSubscribe = this.eventLog.unseen(effectiveCursor).entries.find(this.wants);
            if (afterSubscribe) {
                finish({
                    pending: false,
                    waitedMs: Math.max(0, Date.now() - startedAt),
                    event: afterSubscribe,
                    ...metadata,
                });
                return;
            }
        });
    }

    get aiVision(): IAiVisionDescriptor {
        return EVENTS_DESCRIPTOR;
    }
}

const EVENTS_DESCRIPTOR: IAiVisionDescriptor = {
    kind: "Events",
    summary: "Changes and user actions in this window; read them or wait for the next one. Switches you asked for yourself are not reported.",
    members: EVENTS_MEMBERS,
    help: EVENTS_HELP,
};

export function describeEvents(_instance: unknown): IAiVisionDescriptor {
    return EVENTS_DESCRIPTOR;
}
