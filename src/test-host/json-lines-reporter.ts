import { Console } from "node:console";
import type { TestLogEvent } from "./test-log.js";
import { displayPath } from "./source-location.js";
import { isTestStatus, type RunTotals } from "./run-summary.js";
import type { TestResult } from "./results.js";
import { testIdentityKey } from "./test-identity.js";

export function redirectGlobalConsoleToStderr(): void {
    globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
}

export class JsonLinesReporter {
    private readonly startedKeys = new Set<string>();
    private readonly endedKeys = new Set<string>();

    constructor(private readonly cwd: string) {}

    runStart(startedAt: string, fileCount: number, testCount: number, testWindow?: { index: number; windowId: number; name?: string }): void {
        this.write({ version: 1, event: "run-start", startedAt, fileCount, testCount, ...(testWindow ? { testWindow } : {}) });
    }

    testEvent(event: TestLogEvent): void {
        this.track(event);
        this.emit(event);
    }

    /** Stream-only events for selected descriptors the run never reached; results and tests.log stay as in the default mode.
     *  `redact` is the run log's redactor (identity when there is no log). */
    completeUnreached(selected: ReadonlyArray<{ file: string; name: string }>, results: ReadonlyArray<TestResult>, reason: string | undefined, redact: (event: TestLogEvent) => TestLogEvent): void {
        for (const descriptor of selected) {
            const key = testIdentityKey(descriptor);
            const result = results.find((item) => testIdentityKey(item) === key)
                ?? { ...descriptor, status: "not-run" as const, durationMs: 0, ...(reason ? { error: reason, reason } : {}) };
            if (!this.startedKeys.has(key)) this.emit(redact({ event: "test-start", file: descriptor.file, test: descriptor.name }));
            if (!this.endedKeys.has(key)) this.emit(redact({ event: "test-outcome", file: descriptor.file, test: descriptor.name, status: result.status, durationMs: result.durationMs, ...(result.error ? { error: result.error } : {}), ...(result.cleanupErrors?.length ? { cleanupErrors: result.cleanupErrors } : {}), ...(result.attempts ? { attempts: result.attempts } : {}) }));
        }
    }

    private track(event: TestLogEvent): void {
        if (event.file && event.test && (event.event === "test-start" || event.event === "test-outcome")) {
            const key = testIdentityKey({ file: String(event.file), name: String(event.test) });
            (event.event === "test-start" ? this.startedKeys : this.endedKeys).add(key);
        }
    }

    private emit(event: TestLogEvent): void {
        if (event.event === "test-start") {
            const identity = this.identity(event);
            if (identity) this.write({ version: 1, event: "test-start", ...identity });
        } else if (event.event === "test-outcome") {
            const identity = this.identity(event);
            if (!identity || !isTestStatus(event.status)) return;
            const errors = [event.error, ...(Array.isArray(event.cleanupErrors) ? event.cleanupErrors : [])];
            this.write({ version: 1, event: "test-end", ...identity, status: event.status, durationMs: finiteDuration(event.durationMs), errorSummary: errorSummary(errors), ...(event.status === "skipped" && typeof event.skipReason === "string" ? { skipReason: event.skipReason } : {}), retryCount: Array.isArray(event.attempts) ? Math.max(0, event.attempts.length - 1) : 0 });
        } else if (event.event === "hook-result" && event.ok === false) {
            const identity = this.identity(event);
            const summary = errorSummary([event.error]);
            if (!identity || summary === null || !isHookName(event.hook)) return;
            this.write({ version: 1, event: "hook-failure", ...identity, hook: event.hook, durationMs: finiteDuration(event.durationMs), errorSummary: summary, ...(Number.isInteger(event.attempt) && Number(event.attempt) > 0 ? { attempt: Number(event.attempt) } : {}) });
        }
    }

    runEnd(startedAt: string, finishedAt: string, durationMs: number, totals: RunTotals, reportDirectory: string | null, error: string | undefined): void {
        this.write({ version: 1, event: "run-end", startedAt, finishedAt, durationMs: finiteDuration(durationMs), ...totals, reportDirectory, errorSummary: errorSummary([error]) });
    }

    private identity(event: TestLogEvent): { file: string; test: string } | undefined {
        if (typeof event.file !== "string" || typeof event.test !== "string") return undefined;
        return { file: displayPath(this.cwd, event.file), test: event.test };
    }

    private write(event: Record<string, unknown>): void {
        process.stdout.write(`${JSON.stringify(event)}\n`);
    }
}

function isHookName(value: unknown): value is "beforeAll" | "beforeEach" | "afterEach" | "afterAll" | "file cleanup" {
    return value === "beforeAll" || value === "beforeEach" || value === "afterEach" || value === "afterAll" || value === "file cleanup";
}

function finiteDuration(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function errorSummary(values: unknown[]): string | null {
    for (const value of values) {
        if (typeof value !== "string") continue;
        const line = value.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
        if (line) return line;
    }
    return null;
}
