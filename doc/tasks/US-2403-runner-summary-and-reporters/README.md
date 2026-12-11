# US-2403: Run summary, human reporter and attached session (AUT-9)

**Epic:** [EPIC-249: Test host and test mode](../../epics/EPIC-249.md) (task 5 of 5; implement after US-2402)
**Finding:** AUT-9 in [05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md)
(context: AUT-8, done by US-2402). Roadmap item 5.3 of [refactoring-review-2026-12.md](../../reviews/refactoring-review-2026-12.md).

## Goal

Split `run()` in `src/test-host/runner.ts` (one ~160-line function with an ~80-line `finally`) into three single-job
collaborators: `run-summary.ts` (status taxonomy, totals, the failing predicate, the exit code), `HumanReporter`
(the console run report) and `AttachedSession` (the attached unseen-mode baseline/restore and test-window disposal).
Every console line, the JSON-lines stream, `tests.log` events, `report.json`/`report.md`/`last-failed.json` and the exit
codes 0/1/3 stay byte-for-byte as they are.

## Background

### What `run()` does today (`src/test-host/runner.ts`, search by symbol)

- `run(configuration, attachPort?)` builds `timeouts`, `launcher`, an optional `JsonLinesReporter` (when
  `configuration.reporter === "json-lines"`), then a `try { setup + runSelectedFiles } catch { fold into
  environmentStop / setupFailure } finally { ... }`.
- The `finally` does, in this order: (1) attached test-window disposal / identity check, (2) attached unseen-mode
  restore, (3) `launcher.retain()` or `launcher.stop()`, (4) `launcher.close()`, (5) synthetic JSON-lines events for
  descriptors the run never reached, (6) `writeReports(...)`, (7) totals + `run-summary` log event + `log.close()`,
  (8) JSON-lines `run-end`, (9) the console report. Then `return` the exit code.
- `run()` runs in the test-host utility process (`src/test-host/index.ts`). With `--reporter json-lines`
  `redirectGlobalConsoleToStderr()` (in `json-lines-reporter.ts`, called from `index.ts`) turns `console.log` into
  stderr, so the human lines are always printed (to stderr in JSON mode) and stdout carries only the JSON lines. The
  `HumanReporter` therefore always runs; it must keep using the global `console.log` / `console.error` (looked up at call
  time, not captured at construction) so the redirect keeps working.

### Duplicated rules found (verified in the source)

| Rule | Where it is spelled today |
|---|---|
| Status list (7 values) | `results.ts` `TestResult["status"]` union; `json-lines-reporter.ts` private `TestStatus` type and `isTestStatus`; `runner.ts` the `labels` record inside the "Summary:" block |
| Per-status counts | `runner.ts` `count(...)` helper; the `totals` object (`RunTotals`); the `run-summary` log event; the console "Test run" line; and `results.ts` `writeReports` (seven `results.filter(...)` lines, the `summary` payload and the `Passed: .. Failed: ..` markdown line) |
| `failed + (setupFailure ? 1 : 0)` | `runner.ts` x3 (totals, `run-summary` event, console line) and `results.ts` `writeReports` x2 |
| "Run failed" predicate (`failed` or `unexpected-pass`) | `runner.ts` retain condition (`configuration.keepOpen && ...`), `runner.ts` exit-code `return`, `results.ts` `failedForRerun` |
| Exit code 0/1/3 | `runner.ts` last statement: `environmentStop ? 3 : (isFailing any || setupFailure) ? 1 : 0` |

Not part of the duplication (keep as-is): `results.ts` `failed` (the plain `status === "failed"` filter, now `totals().failed`
minus the setup bump), `test-file-run.ts` lines that test `result.result.status === "failed"` (a different question:
"did this hook/attempt fail", not "is the run failing"), `test-result.ts` (builds statuses, does not list them).

### Console output order today (the checklist to compare against)

Everything below is printed by `run()`. `[out]` = `console.log` (stdout, stderr under `--reporter json-lines`),
`[err]` = `console.error` / `console.warn` (stderr).

Mid-run (inside the `try`, before the `finally`):
1. `[err]` `No saved failed tests were discovered; see stale identities in report.md.` (only `--rerun-failed` with an empty selection; `console.warn`)
2. `[out]` `Focused run: executing test.only descriptors only.` (only when a selected descriptor is `mode === "only"`)
3. (app stdout/stderr lines piped by `launcher` while the app starts and runs; not printed by `run()`)
4. `[out]` ``Test window: [<index>]<  "name"> (windowId <id>)`` (once, after the test window starts; the name part only when a name exists)

End of run (the `finally`, after JSON `run-end`):
5. `[out]` ``Test run <started ISO>: <p> passed, <f> failed, <s> skipped, <n> not run, <ef> expected failure, <up> unexpected passes, <fl> flaky.`` followed, when `environmentStop`, by ``` Environment stop: <scrubbed>``` on the same line
6. unless `--summary-only`, for each result whose status is not `passed`, in `results` order:
   1. `[out]` ``<STATUS UPPERCASE e.g. EXPECTED-FAILURE> <displayPath(cwd,file)> — <name>[ — <scrubbed step>][ — <scrubbed reason>][\n<scrubbed error>]``
   2. `[err]` `CLEANUP <scrubbed>` per `cleanupErrors`
   3. `[out]` `Screenshot: <outputDirectory ? join(outputDirectory, shot) : shot>` per `screenshots`
   4. `[err]` `CAPTURE <scrubbed>` per `captureErrors`
7. `[out]` per stale identity: ``STALE <displayPath(cwd,file)> — <name> (saved as failed, no longer exists; skipped)``
8. `[out]` `Results: <outputDirectory>` when `outputDirectory`, else `Log: <logFile>` when `configuration.logFile`, else nothing
9. `[err]` `Test runner setup failed: <scrubbed errMessage(setupFailure)>` when `setupFailure`
10. `[out]` `Owned app retained after failure (PID <pid>, MCP <url>).` when `retainedApp`
11. when any non-passed result: `[out]` `Summary:` then one line per non-passed result:
    ``<LABEL> — <name> — <result.location ?? displayPath(cwd,file)>[ — <compactStep(scrub(step))>][ — <scrubbed detail>]``
    where `LABEL` is the human label (`EXPECTED FAILURE`, `UNEXPECTED PASS`, `NOT RUN`; note the space, unlike the
    uppercase status in step 6.1) and `detail` is `skipReason` for `skipped`, `reason` for `expected-failure`, else
    `firstErrorLine(error ?? first attempt error, step) ?? reason`.

Other channels that must not change: JSON-lines stdout (below), `tests.log` events, `report.json`, `report.md`,
`last-failed.json`, exit code.

JSON-lines format (version 1), emitted by `JsonLinesReporter` and checked against `json-lines-reporter.ts`: `run-start`
(`startedAt`, `fileCount`, `testCount`, optional `testWindow`), `test-start`, `test-end` (`status`, `durationMs`,
`errorSummary`, optional `skipReason`, `retryCount`), `hook-failure` (`hook`, `durationMs`, `errorSummary`, optional
`attempt`), `run-end` (`startedAt`, `finishedAt`, `durationMs`, the seven totals, `reportDirectory`, `errorSummary`).

### Reporter hooks today

`JsonLinesReporter` has `runStart(startedAt, fileCount, testCount, testWindow?)`, `testEvent(event)` (fed from
`TestLog`'s `onEvent` callback, so it sees already-redacted `tests.log` events) and `runEnd(startedAt, finishedAt,
durationMs, totals, reportDirectory, error)`. The human report has no live hooks: everything prints in the `finally`.

### Dependency on US-2402 (implemented first)

US-2402 introduces `RunSession` (`src/test-host/run-session.ts`: configuration, timeouts, setup, log, outputDirectory,
testWindow, launcher and a `client` getter backed by the launcher, replacing `launcher.client ?? client`) and `RunPlan`
(selected descriptors computed once, replacing `selectedDescriptors` / `selectedTestCount` in `runner.ts`). This plan
names both: "today" = the symbol in `runner.ts` now; "after US-2402" = its replacement. The code in this task works
against either, because the new classes take the few values they need as structural parameters (below), not the whole
session. If US-2402 landed, pass `session` / `plan` fields; if not, pass the locals.

## Decisions (owners named, guardrail 4)

| New rule | Owner | Reuses |
|---|---|---|
| The status taxonomy (`TEST_STATUSES`, `TestStatus`, `isTestStatus`, `STATUS_LABELS`) | `src/test-host/run-summary.ts` | replaces the copies in `results.ts`, `json-lines-reporter.ts`, `runner.ts` |
| `totals(results, setupFailed)`, `isFailing(result)`, `exitCode(...)` | `src/test-host/run-summary.ts` | `RunTotals` moves here from `json-lines-reporter.ts` |
| The human console report (every line in the checklist above, `firstErrorLine`, `compactStep`) | `src/test-host/human-reporter.ts` (`HumanReporter`) | `displayPath` (`source-location.ts`), `STATUS_LABELS`, `RunTotals`/`totals` |
| Synthetic stream events for descriptors the run never reached | `JsonLinesReporter.completeUnreached(...)` (it is JSON-stream-only) | `testIdentityKey`, `isFailing` not needed |
| Attached unseen-mode baseline + restore, attached test-window dispose/identity check, and how their errors fold | `src/test-host/attached-session.ts` (`AttachedSession`) | `TestWindowOwner` (`test-window.ts`, unchanged), `EnvironmentStopError`, `errMessage` |

- **No shared reporter interface.** `HumanReporter` and `JsonLinesReporter` take different inputs at the end (human needs
  results, stale list, directory, retained app; JSON needs totals and an error summary) and the human reporter has no
  `testEvent`. A common interface would need an empty `testEvent` and an `any`-ish end payload. The shared thing that
  matters is the one `RunTotals` shape from `run-summary.ts`. The runner calls the two reporters explicitly
  (`human.runEnd(...)`, `jsonLines?.runEnd(...)`), in today's order (JSON first, then human). Revisit only if a third
  reporter appears (guardrail 9: extract on the second copy, not before).
- **Synthetic events belong to `JsonLinesReporter`.** They are "stream-only events" (the existing comment says so); they
  need the `startedTestKeys` / `endedTestKeys` sets that `forwardLogEvent` in `runner.ts` maintains purely for them. The
  reporter already receives every `test-start` / `test-outcome` in `testEvent`, so it tracks the two key sets itself and
  the runner's `forwardLogEvent` wrapper disappears (the `TestLog` callback becomes `jsonLines.testEvent` directly).
- **`AttachedSession.start(client)` takes only the client**, not `(client, configuration)` as the finding words it.
  `configuration.attach` is the runner's guard (it also gates `retain`); passing the whole configuration for one boolean
  the caller already checked adds a dependency for nothing.
- **"Test window:" line lives in `HumanReporter.testWindow(...)`**, called at the same point (after the JSON `run-start`,
  before the first test), so all human output is in one place and the order is preserved. The two plan-time lines (`No
  saved failed tests ...` warning, `Focused run: ...`) stay in `runner.ts`: they depend on selection state that US-2402's
  `RunPlan` owns, and moving them would couple the two tasks.
- **`RunTotals` and the exit code are plain functions, not a class.**

## Implementation plan

### 1. `src/test-host/run-summary.ts` (new)

- [x] Create the file:

```ts
/** The run outcome rules: status list, labels, totals, the failing predicate and the exit code. */

export const TEST_STATUSES = ["passed", "failed", "skipped", "expected-failure", "unexpected-pass", "flaky", "not-run"] as const;
export type TestStatus = typeof TEST_STATUSES[number];

export function isTestStatus(value: unknown): value is TestStatus {
    return typeof value === "string" && (TEST_STATUSES as readonly string[]).includes(value);
}

/** Console labels of the "Summary:" block (the per-result detail lines use the raw status upper-cased instead). */
export const STATUS_LABELS: Record<TestStatus, string> = {
    passed: "PASSED", failed: "FAILED", skipped: "SKIPPED", "expected-failure": "EXPECTED FAILURE",
    "unexpected-pass": "UNEXPECTED PASS", flaky: "FLAKY", "not-run": "NOT RUN",
};

export interface RunTotals {
    passed: number; failed: number; skipped: number; expectedFailure: number; unexpectedPass: number; flaky: number; notRun: number;
}

/** A setup failure counts as one failed test. Key order is the `report.json` / `run-end` order. */
export function totals(results: ReadonlyArray<{ status: TestStatus }>, setupFailed: boolean): RunTotals {
    const count = (status: TestStatus) => results.filter((result) => result.status === status).length;
    return { passed: count("passed"), failed: count("failed") + (setupFailed ? 1 : 0), skipped: count("skipped"), expectedFailure: count("expected-failure"), unexpectedPass: count("unexpected-pass"), flaky: count("flaky"), notRun: count("not-run") };
}

/** The "this result fails the run" rule: a failed test, or an expected failure that passed. */
export function isFailing(result: { status: TestStatus }): boolean {
    return result.status === "failed" || result.status === "unexpected-pass";
}

/** 3 environment stop, 1 any failing result or a setup failure, else 0. */
export function exitCode(results: ReadonlyArray<{ status: TestStatus }>, setupFailed: boolean, environmentStop: string | undefined): 0 | 1 | 3 {
    return environmentStop ? 3 : results.some(isFailing) || setupFailed ? 1 : 0;
}
```

The structural `{ status: TestStatus }` parameters keep `run-summary.ts` free of a `results.ts` import (no cycle).
`setupFailed` callers pass `Boolean(setupFailure)`: today's tests are truthiness tests on an `unknown`, keep that.

- [x] `src/test-host/results.ts`:
  - `TestResult.status` becomes `TestStatus` (import `type TestStatus` from `./run-summary.js`).
  - In `writeReports`, replace the seven `results.filter(...)` locals, the `summary` payload and the markdown count
    line with `totals`. Before:

```ts
const failed = results.filter((result) => result.status === "failed");
const failedForRerun = results.filter((result) => result.status === "failed" || result.status === "unexpected-pass" || (options.environmentStop && result.status === "not-run"));
const passed = results.filter((result) => result.status === "passed");
... // skipped, expectedFailure, unexpectedPass, flaky, notRun
summary: { passed: passed.length, failed: failed.length + (options.setupFailure ? 1 : 0), skipped: skipped.length, expectedFailure: expectedFailure.length, unexpectedPass: unexpectedPass.length, flaky: flaky.length, notRun: notRun.length },
...
`Passed: ${passed.length}  Failed: ${failed.length + (options.setupFailure ? 1 : 0)}  Skipped: ${skipped.length}  Not run: ${notRun.length}  Expected failure: ${expectedFailure.length}  Unexpected pass: ${unexpectedPass.length}  Flaky: ${flaky.length}`
```

  After:

```ts
const summary = totals(results, Boolean(options.setupFailure));
const failedForRerun = results.filter((result) => isFailing(result) || (options.environmentStop && result.status === "not-run"));
...
summary,   // same keys, same order as the old literal
...
`Passed: ${summary.passed}  Failed: ${summary.failed}  Skipped: ${summary.skipped}  Not run: ${summary.notRun}  Expected failure: ${summary.expectedFailure}  Unexpected pass: ${summary.unexpectedPass}  Flaky: ${summary.flaky}`
```

  The markdown line keeps its own (different) field order. `failedForRerun` keeps the `environmentStop && not-run`
  clause; only the first two disjuncts use `isFailing`. Leave the `status === "expected-failure" || "unexpected-pass"`
  reason-label test at the `Expected failure reason` line alone (a different rule: "result carries an expected-failure
  reason").

### 2. `src/test-host/json-lines-reporter.ts`

- [x] Delete the private `TestStatus` type, `RunTotals` and `isTestStatus`; import `isTestStatus`, `type RunTotals` from
  `./run-summary.js`. Keep `isHookName`, `finiteDuration`, `errorSummary`, `redirectGlobalConsoleToStderr` here.
  `index.ts` still imports `redirectGlobalConsoleToStderr` from this file (no change). Optionally re-export nothing; update
  the `runner.ts` import of `RunTotals`.
- [x] Own the start/end key sets. Today the synthetic events bypass `forwardLogEvent`, so they are never tracked; keep
  that: `testEvent` = `track` + `emit`, and `completeUnreached` calls `emit` only. `track` records keys exactly as
  `forwardLogEvent` does today (any event with truthy `file` and `test`; only the two event kinds), even when `emit` then
  drops an event with an invalid status:

```ts
private readonly startedKeys = new Set<string>();
private readonly endedKeys = new Set<string>();

testEvent(event: TestLogEvent): void {
    this.track(event);
    this.emit(event);
}

private track(event: TestLogEvent): void {
    if (event.file && event.test && (event.event === "test-start" || event.event === "test-outcome")) {
        const key = testIdentityKey({ file: String(event.file), name: String(event.test) });
        (event.event === "test-start" ? this.startedKeys : this.endedKeys).add(key);
    }
}

private emit(event: TestLogEvent): void {
    ... // the current testEvent body, unchanged (test-start / test-outcome / hook-result branches)
}
```

  (import `testIdentityKey` from `./test-identity.js`.)
- [x] Add `completeUnreached` (moved verbatim from the `if (reporter)` block in `runner.ts`):

```ts
/**
 * Stream-only events for selected descriptors the run never reached; results and tests.log stay as in the default mode.
 * `redact` is the run log's redactor (identity when there is no log).
 */
completeUnreached(selected: ReadonlyArray<{ file: string; name: string }>, results: ReadonlyArray<TestResult>, reason: string | undefined, redact: (event: TestLogEvent) => TestLogEvent): void {
    for (const descriptor of selected) {
        const key = testIdentityKey(descriptor);
        const result = results.find((item) => testIdentityKey(item) === key)
            ?? { ...descriptor, status: "not-run" as const, durationMs: 0, ...(reason ? { error: reason, reason } : {}) };
        if (!this.startedKeys.has(key)) this.emit(redact({ event: "test-start", file: descriptor.file, test: descriptor.name }));
        if (!this.endedKeys.has(key)) this.emit(redact({ event: "test-outcome", file: descriptor.file, test: descriptor.name, status: result.status, durationMs: result.durationMs, ...(result.error ? { error: result.error } : {}), ...(result.cleanupErrors?.length ? { cleanupErrors: result.cleanupErrors } : {}), ...(result.attempts ? { attempts: result.attempts } : {}) }));
    }
}
```

  `import type { TestResult } from "./results.js";` is type-only and `results.ts` does not import this file, so no cycle.

### 3. `src/test-host/human-reporter.ts` (new)

- [x] Create `HumanReporter`. It owns every console line of the end-of-run report plus the "Test window:" line.

```ts
export interface HumanRunReport {
    started: string;
    results: ReadonlyArray<TestResult>;
    stale: ReadonlyArray<{ file: string; name: string }>;
    outputDirectory: string | undefined;
    logFile: string | undefined;
    setupFailure: unknown;
    environmentStop: string | undefined;
    retainedApp: { pid: number; url: string } | undefined;
}

export class HumanReporter {
    constructor(private readonly options: { cwd: string; summaryOnly: boolean; scrub?: (value: string) => string }) {}

    /** Prints the "Test window:" line (called once, after the test window starts). */
    testWindow(identity: { index: number; windowId: number; name?: string }): void { ... }

    runEnd(report: HumanRunReport): void { ... }   // checklist steps 5..11, in order
}
```

  Body of `runEnd` is the current runner code moved unchanged, reading counts from `totals(report.results,
  Boolean(report.setupFailure))` (steps 5 uses `passed`, `failed`, `skipped`, `notRun`, `expectedFailure`,
  `unexpectedPass`, `flaky` in the **same printed order** as today: passed, failed, skipped, not run, expected failure,
  unexpected passes, flaky). Keep `console.log` / `console.error` call sites exactly as in the checklist (log vs error
  per line). `firstErrorLine` and `compactStep` move here as private module functions; the `labels` record is replaced
  with `STATUS_LABELS`.
- [x] `scrub`: the redactor belongs to the run log, which is created after the reporter. Pass a lazy function from the
  runner: `scrub: (value) => log?.redactor.scrub(value) ?? value` (today's `scrub` also maps `undefined` to `undefined`;
  the call sites only scrub defined strings: `step`, `reason`, `error`, `cleanupErrors`, `captureErrors`,
  `environmentStop`, `errMessage(setupFailure)`, `detail`, so a `string -> string` function suffices; keep the existing
  `result.step ? ... : ""`-style guards). Default when omitted: identity. After US-2402 the closure reads `session.log`.
- [x] `testWindow(...)` prints ``Test window: [${index}]${name ? ` "${name}"` : ""} (windowId ${windowId})`` via `console.log`.
  (The existing source writes `\"` inside a template literal, which is just `"`; keep `"`.)

### 4. `src/test-host/attached-session.ts` (new)

`AttachedSession` owns the attach-mode-only state and teardown. `TestWindowOwner.start(...)` stays in the runner (it is
called in owned mode too and its result is a run field, `testWindow`).

```ts
import { EnvironmentStopError } from "./attention-policy.js";
import type { McpClient } from "./client.js";
import { errMessage } from "../shared/utils.js";
import type { TestWindowOwner } from "./test-window.js";

/** What `dispose` needs, supplied by the runner (after US-2402: the `RunSession`, which has these two members). */
export interface AttachedTarget { client: McpClient | undefined; testWindow: TestWindowOwner | undefined; }
export interface AttachedOutcome { setupFailure: unknown; environmentStop: string | undefined; }

export class AttachedSession {
    private baseline: boolean | undefined;
    private restorePending = false;

    /** Reads the app's unseen-mode state and turns it on for the run (attach mode only; the caller checks `configuration.attach`). */
    async start(client: McpClient): Promise<void> {
        const previousState = await client.call("main.unseenMode.enabled");
        if (typeof previousState !== "boolean") throw new Error("main.unseenMode.enabled did not return a boolean.");
        this.baseline = previousState;
        this.restorePending = true;
        await client.call("main.unseenMode.enable", []);
    }

    /** Disposes the created test window (or checks the selected window's identity) and restores unseen mode. */
    async dispose(target: AttachedTarget, outcome: AttachedOutcome): Promise<AttachedOutcome> { ... }
}
```

- [x] `start` is the moved code from the `if (configuration.attach)` block; `restorePending` is set **before**
  `main.unseenMode.enable` is called, exactly as today (so a failing `enable` still triggers a restore).
  `start(client, configuration)` per the finding: the `configuration.attach` check stays one `if` in the runner (the
  class does not take `configuration`; nothing in it needs more than the client). Record this deviation from the
  finding's signature.
- [x] `dispose` is the moved code from the `finally`, same order: window step first, then restore. Folding rules to keep
  exactly (note the `??=` vs `=` differences):

```ts
async dispose(target: AttachedTarget, outcome: AttachedOutcome): Promise<AttachedOutcome> {
    let { setupFailure, environmentStop } = outcome;
    const { testWindow } = target;
    if (testWindow) {   // the runner only builds an AttachedSession in attach mode
        try {
            const client = target.client;
            if (!client) setupFailure ??= new Error("MCP client was not initialized during test-window teardown.");
            else if (testWindow.mode === "attached-created") await testWindow.disposeCreatedWindow(client);
            else await testWindow.assertIdentity(client);
        } catch (error) { if (error instanceof EnvironmentStopError) environmentStop ??= error.message; else setupFailure ??= error; }
    }
    if (this.restorePending) {
        const client = target.client;
        if (!client) {
            setupFailure = fold(setupFailure, new Error("Attached unseen-mode restoration failed: MCP client was not initialized."));
        } else try {
            await client.call(this.baseline ? "main.unseenMode.enable" : "main.unseenMode.disable", []);
        } catch (error) {
            setupFailure = fold(setupFailure, new Error(`Attached unseen-mode restoration failed: ${errMessage(error)}`, { cause: error }));
        }
    }
    return { setupFailure, environmentStop };
}

/** An earlier setup failure keeps its text and gains the restore error on the next line. */
function fold(existing: unknown, restoreError: Error): unknown {
    return existing ? new Error(`${errMessage(existing)}\n${restoreError.message}`, { cause: existing }) : restoreError;
}
```

  `this.restorePending` is never cleared today; keep it (dispose runs once).
- [x] `target.client` is `launcher.client ?? client` today (two spots in `finally`) and the US-2402 `session.client`
  getter afterwards. Pre-US-2402 code: `await attached.dispose({ client: launcher.client ?? client, testWindow }, { setupFailure, environmentStop })`.
  If the US-2402 getter throws when the launcher has not started (rather than returning `undefined`), pass a small
  adapter so the "client was not initialized" branches still produce the same messages; see Concerns.

### 5. `src/test-host/runner.ts`

- [x] Imports: drop `TestWindowOwner`'s disposal use but keep the import for `TestWindowOwner.start`; drop `RunTotals`
  from the `json-lines-reporter` import; add `totals`, `exitCode`, `isFailing` from `./run-summary.js`, `HumanReporter`,
  `AttachedSession`. Drop `displayPath`, `errMessage` only if no longer used (`errMessage` still is: the synthetic
  `reason`, the `run-summary` event, the `run-end` error).
- [x] Replace the reporter setup and `forwardLogEvent`. Before:

```ts
const reporter = configuration.reporter === "json-lines" ? new JsonLinesReporter(configuration.cwd) : undefined;
...
const startedTestKeys = new Set<string>(), endedTestKeys = new Set<string>();
const forwardLogEvent = (event: ...): void => { ...; reporter?.testEvent(event); };
...
log = new TestLog(path.join(outputDirectory, "tests.log"), reporter ? forwardLogEvent : undefined);
} else log = new TestLog(configuration.logFile, reporter ? forwardLogEvent : undefined);
```

  After:

```ts
const jsonLines = configuration.reporter === "json-lines" ? new JsonLinesReporter(configuration.cwd) : undefined;
const human = new HumanReporter({ cwd: configuration.cwd, summaryOnly: configuration.summaryOnly, scrub: (value) => log?.redactor.scrub(value) ?? value });
const onLogEvent = jsonLines ? (event: TestLogEvent) => jsonLines.testEvent(event) : undefined;
...
log = new TestLog(path.join(outputDirectory, "tests.log"), onLogEvent);
} else log = new TestLog(configuration.logFile, onLogEvent);
```

  (`log` is declared with `let` before the closure is called, as today; the closure reads it lazily.)
- [x] Attached session start. Before: the `if (configuration.attach) { ...baseline... }` block (7 lines) and the
  `attachedUnseenModeBaseline` / `attachedUnseenModeRestorePending` locals. After:

```ts
const attached = configuration.attach ? new AttachedSession() : undefined;
...
client = await launcher.start();
if (log) client.setStorageStateRedactor(log.redactor);
await attached?.start(client);
testWindow = await TestWindowOwner.start(client, configuration.attach, configuration.window, configuration.windowName);
```

- [x] Test-window line. Before: the `if (testWindow.identityInfo) { ...console.log(...) }` block. After (order preserved:
  JSON `run-start` first, then the window line):

```ts
jsonLines?.runStart(started, discoveredFileCount, selectedTestCount, testWindow.identityInfo);
runStartEmitted = Boolean(jsonLines);
if (testWindow.identityInfo) human.testWindow(testWindow.identityInfo);
```

  `selectedTestCount` / `selectedDescriptors` are the current locals; after US-2402 read `plan.testCount` /
  `plan.selected` (whatever US-2402 names them).
- [x] The `finally`, after the change (step numbers match the order above; every step is in the same position as today):

```ts
} finally {
    ({ setupFailure, environmentStop } = await (attached?.dispose({ client: launcher.client ?? client, testWindow }, { setupFailure, environmentStop }) ?? { setupFailure, environmentStop }));
    try {
        if (configuration.keepOpen && !configuration.attach && (results.some(isFailing) || setupFailure)) retainedApp = await launcher.retain();
        else await launcher.stop();
    } catch (error) { setupFailure ??= error; }
    try { launcher.close(); } catch (error) { setupFailure ??= error; }
    if (jsonLines) {
        if (!runStartEmitted) jsonLines.runStart(started, discoveredFileCount, selectedTestCount);
        const redact = (event: TestLogEvent) => (log ? log.redactor.redact(event) : event) as TestLogEvent;
        jsonLines.completeUnreached(selectedDescriptors, results, setupFailure ? errMessage(setupFailure) : environmentStop, redact);
    }
    if (outputDirectory) {
        try { await writeReports(results, { ...same options... }); }
        catch (error) { setupFailure ??= error; }
    }
    const runTotals = totals(results, Boolean(setupFailure));
    try { log?.write({ event: "run-summary", startedAt: started, ...runTotals, ...(environmentStop ? { environmentStop } : {}), ...(setupFailure ? { setupFailure: errMessage(setupFailure) } : {}) }); }
    finally { log?.close(); }
    jsonLines?.runEnd(started, new Date().toISOString(), Date.now() - startedAtMs, runTotals, outputDirectory ?? null, log?.redactor.scrub((setupFailure ? errMessage(setupFailure) : environmentStop) ?? ""));
    human.runEnd({ started, results, stale, outputDirectory, logFile: configuration.logFile, setupFailure, environmentStop, retainedApp });
}
return exitCode(results, Boolean(setupFailure), environmentStop);
```

  Checks against the old code: the `run-summary` event keys must stay `startedAt, passed, failed, skipped,
  expectedFailure, unexpectedPass, flaky, notRun, environmentStop?, setupFailure?` in that key order; `RunTotals` order
  is `passed, failed, skipped, expectedFailure, unexpectedPass, flaky, notRun`, the same, so the spread is exact (JSON
  key order of `tests.log` lines is unchanged). `attached?.dispose(...) ?? {...}` can be written as a plain `if
  (attached) ({ setupFailure, environmentStop } = await attached.dispose(...))` for readability; do that.
  `Date.now()` / `new Date()` stay evaluated at the same point (after `log.close`).
- [x] The `exitCode` return keeps `3` winning over `1`.
- [x] Expected size: `run()` drops to roughly 70 lines plus the `finally` at ~25 lines; `discover` stays in `runner.ts`.
  `firstErrorLine` / `compactStep` leave `runner.ts`.

### 6. Verification

No unit tests (project rule). The two checks are the UI suite and the web-app test runner template. Procedure:

1. Copy `assets/test-suite-template` to a scratch folder and add the extra test files there: a failing test (plus a
   throwing hook), a `skip`, an expected-failure and an unexpected-pass test, and a flaky test (used with `--retries`).
2. On HEAD, **before editing any source**, run `electron . --test <scratch>/tests --log-dir <dir-before>` once per
   scenario below, saving stdout, stderr and the exit code, and keep the report files (`report.json`, `report.md`,
   `last-failed.json`, `tests.log`) in `<dir-before>`.
3. Implement, then repeat the same runs with `--log-dir <dir-after>` and diff everything.

Scenarios:

- [ ] All-pass run: exit 0; console is the "Test run ..." line, `Results: ...`, no Summary block; `report.md` counts.
- [ ] Failing test (plus a throwing hook): exit 1; per-result detail line with the error, `CLEANUP` / `Screenshot:` /
  `CAPTURE` lines where applicable, `Summary:` block with `FAILED`; `last-failed.json` lists it.
- [ ] Skipped test (`skip`) and an `expected-failure` / `unexpected-pass` test: Summary labels `SKIPPED — ... — <skip
  reason>`, `EXPECTED FAILURE`, `UNEXPECTED PASS`; detail lines use the hyphenated `EXPECTED-FAILURE` / `UNEXPECTED-PASS`;
  unexpected pass exits 1; flaky (`--retries 2`) shows `FLAKY`.
- [ ] `--summary-only`: no per-result detail lines; everything else present.
- [ ] `--reporter json-lines`: stdout is only JSON lines (version 1: `run-start`, `test-start`, `test-end`,
  `hook-failure`, `run-end`); the human lines are on stderr; check the run-end totals equal the summary totals.
- [ ] `--rerun-failed` with a stale identity: `STALE ...` line and the `No saved failed tests ...` warning when nothing is
  left; `--test-selection`/`--grep` run still prints the Test window line.
- [ ] `--attach` against a running Persephone (`electron . --test <path> --attach <port>`): the `Test window:` line,
  the window disposed afterwards, `main.unseenMode` restored to its previous value (check with the MCP `main.unseenMode`
  read before and after, both enabled and disabled baselines). Run it as a normal run against the dev app; the
  environment-stop path (window closed mid-run) is not scriptable and is not part of this check.
- [ ] Setup failure (a bad `--test-setup` path or a thrown discover error): `Test runner setup failed: ...` on stderr,
  failed count +1, exit 1; `--keep-open` with a failing test prints `Owned app retained after failure (...)`.
- [ ] Redaction: a failing test whose step or error carries a seeded storage-state secret prints the scrubbed text in
  every printed line (details, `Summary:`, `Environment stop`, setup failure).
- [ ] Diff `report.json`, `report.md`, `last-failed.json` and `tests.log` (ignore `at` timestamps and `runAt`/`startedAt`)
  and the stdout/stderr captures of a before and an after run. Zero textual differences expected.
- [ ] `npm run typecheck`, `npm run lint` (import zones in `eslint.config.mjs`), `npm run test:ui` (the integration
  suite starts the test host paths only indirectly; run it to catch breakage in shared code).

## Implementation status

Implemented 2026-12-11 against the US-2402 `RunSession`/`RunPlan` shape (`session?.currentClient`, `session?.hasTestWindow`/`testWindow`, `plan?.identities()`). `runner.ts` 220 -> 135 lines. `npm run typecheck` and `npm run lint` clean. Section 6 (before/after output comparison, UI suite) not run by the implementer.

## Concerns

1. **`client` for `AttachedSession.dispose` (decided).** Today `launcher.client ?? client` is `undefined` when
   `launcher.start()` never succeeded, and `dispose` has an explicit branch for that ("MCP client was not initialized
   ..."). `AttachedTarget.client` is `McpClient | undefined`. Today the runner passes `launcher.client ?? client`
   (equivalently `session.launcher.client ?? <the client returned by launcher.start()>`); after US-2402 the
   implementer passes whatever undefined-returning accessor US-2402 provides (`launcher.client` is `undefined` before
   start), never a getter that throws. The two "not initialized" messages stay as they are.
2. **Duplicate test names in one file.** The key-tracking sets move from the runner to the reporter. Follow the
   tracking rule in the plan (`track` only from `testEvent`, never from `completeUnreached`) so duplicate-named
   descriptors behave exactly as before.
3. **Default `scrub`.** When no log exists (an early failure before `TestLog` is created) the old `scrub` returned the
   value unchanged; the lazy closure `log?.redactor.scrub(value) ?? value` keeps that.
4. **No new i18n, bridge or protocol surface.** Guardrails 1, 6 and the catalog rule do not apply; no strict-typecheck
   folder is touched (`src/test-host/` is not listed in `scripts/typecheck-strict.mjs`; check before finishing and
   keep the new files null-safe regardless).
5. **Console redirect.** `HumanReporter` must call `console.log` / `console.error` at call time (a module-level
   `const log = console.log` would capture the pre-redirect console and print JSON-mode human lines to stdout,
   corrupting the stream).

## Acceptance criteria

- [ ] `run-summary.ts` is the only place that lists the seven statuses, their labels, the per-status totals, the
  failing predicate and the 0/1/3 exit rule; `results.ts`, `json-lines-reporter.ts` and `runner.ts` import from it
  (no remaining `"unexpected-pass"` literal pairs outside `run-summary.ts`, `test-result.ts` construction and the
  `report.md` reason label).
- [ ] `count("failed") + (setupFailure ? 1 : 0)` appears nowhere; `totals(...)` is called once in `runner.ts` and once
  in `writeReports`.
- [ ] `HumanReporter` prints every line of the console-order checklist, in that order, with the same stream
  (`console.log` vs `console.error`); `runner.ts` no longer contains `firstErrorLine`, `compactStep`, a `labels` record
  or any report `console.log`/`console.error` except the two plan-time lines (concern 3).
- [ ] `AttachedSession` owns the unseen-mode baseline and restore and the test-window disposal; error folding matches
  today (EnvironmentStopError -> `environmentStop ??=`, other -> `setupFailure ??=`, restore errors concatenated onto an
  existing setup failure with the `Attached unseen-mode restoration failed` text).
- [ ] The synthetic stream events live in `JsonLinesReporter.completeUnreached`; `forwardLogEvent` and the two key sets
  are gone from `runner.ts`.
- [ ] Before/after output comparison (section 6) shows no difference in console output, JSON lines, `tests.log`,
  `report.json`, `report.md`, `last-failed.json` or exit codes, for the listed scenarios including `--attach`.
- [ ] `npm run typecheck`, `npm run lint` and `npm run test:ui` pass.

## Files changed

| File | Change |
|---|---|
| `src/test-host/run-summary.ts` | New: `TEST_STATUSES`, `TestStatus`, `isTestStatus`, `STATUS_LABELS`, `RunTotals`, `totals`, `isFailing`, `exitCode` |
| `src/test-host/human-reporter.ts` | New: `HumanReporter` (Test window line, end-of-run console report, `firstErrorLine`, `compactStep`) |
| `src/test-host/attached-session.ts` | New: `AttachedSession` (`start`, `dispose`, error folding) |
| `src/test-host/runner.ts` | `run()` shrinks; uses the three collaborators; `forwardLogEvent`, labels, `count`, report block removed |
| `src/test-host/json-lines-reporter.ts` | Imports `isTestStatus`/`RunTotals`; owns started/ended key sets and `completeUnreached` |
| `src/test-host/results.ts` | `TestResult.status` is `TestStatus`; `writeReports` uses `totals` and `isFailing` |
| `doc/epics/EPIC-249.md` | Linked-tasks row status when the task is done (at completion) |

Documentation at completion (`/document`): `doc/architecture/key-files.md` rows for the three new files, plus any test-host
section that names `runner.ts` as the owner of reporting (search `key-files.md` and `doc/architecture/` for
`json-lines-reporter`). No user-guide change expected (`/userdoc`: the console/JSON output is unchanged).

## Files that need NO changes

- `src/test-host/index.ts` (still imports `redirectGlobalConsoleToStderr` from `json-lines-reporter.ts`).
- `src/test-host/test-window.ts` (`TestWindowOwner`: start, `disposeCreatedWindow`, `assertIdentity` unchanged).
- `src/test-host/test-log.ts`, `src/test-host/test-identity.ts`, `src/test-host/storage-state-redaction.ts`.
- `src/test-host/launcher.ts` (`retain`, `stop`, `close`, `client`), `src/test-host/test-file-run.ts`,
  `test-attempt.ts`, `file-hook-run.ts`, `test-result.ts` (they build/compare statuses locally; their `=== "failed"`
  tests answer a different question; US-2402 reshapes them).
- `src/main/test-mode/arguments.ts`, `src/main/test-mode/controller.ts` (reporter option parsing and the main-process
  console redirect; US-2401 territory).
- App log file names and `DEFAULT_TEST_TIMEOUT_MS` (US-2401); `RunSession` / `RunPlan` themselves (US-2402).
- `assets/test-suite-template/` and `assets/guides/` (output unchanged).
