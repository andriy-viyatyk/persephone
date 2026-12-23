# US-2518: Run reports that stay correct and complete

Epic: [EPIC-266](../../epics/EPIC-266.md). Findings: AUT-B16, AUT-B18 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A test that copies or writes a short text no longer corrupts `report.json`, `report.md`, `tests.log` or the JSON Lines
stream, and the suite report shows what a cleanup said.

## Differences from the epic design

- **The named list has a second level in three places.** `attempts[]` of a result and of an event, and `pages[]` of a
  failure bundle, are records the run builds itself, so each has its own explicit list. Nothing is kept by key name at
  any depth.
- **Some own fields depend on the event.** `path` and `target` are the run's own in `screenshot` / `capture` events and
  call text in `step-*` and `wait-*` events.
- **Clipboard values shorter than 8 characters are no longer scrubbed.** A copied six-digit code then appears in reports, the same as a
  six-digit storage value does today. Unlike storage values, long digit strings stay scrubbed: a copied number can be an account or card number.
- **AUT-B18 is mostly fixed already.** `collectModuleReport` keeps failed `<beforeAll>` / `<afterAll>` results
  (EPIC-254). Only `cleanupErrors` is still dropped.

## Background

- `src/test-host/storage-state-redaction.ts`: `registerClipboard` adds any non-empty string; `registerState` uses
  `shouldRegister` (8 characters or more, not numeric, not `true`/`false`/`null`/`undefined`). `redact` rewrites every
  string at any depth.
- Users of the redactor:

| User | Call | Change |
|------|------|--------|
| `results.ts` `writeReports` (`report.json`, `report.md`) | `redact(results)`; `scrub` for setup failure and environment stop | per-result `redactResult`; `scrub` calls stay |
| `test-log.ts` `TestLog.write` (`tests.log`, and through `onEvent` the JSON Lines stream) | `redact(event)` | `redactEvent` |
| `runner.ts` `completeUnreached` callback (JSON Lines only) | `redact(event)` | `redactEvent` |
| `json-lines-reporter.ts` | reads the already redacted event; drops a `test-end` whose status is unknown | none |
| `runner.ts` `run-end` `errorSummary` | `scrub` | none |
| `human-reporter.ts` | `scrub` of step, reason, error, cleanup and capture errors only; never file, name or status | none |
| stale list (`options.stale`, `STALE` console line) | not redacted | none (`rerun-stale` event: kept by the event list) |
| `last-failed.json` | written from the unredacted results | none |
| `failure-bundle.ts` | `redact({ pages, downloads })` | keep the own fields of each page row |
| `step-format.ts`, `test-log.ts` `stepEventArguments` / `resultPreview`, `client.ts`, `context-operations.ts`, `poll.ts`, `captured-downloads.ts` | call arguments, results, page text | none: deep scrubbing is right |

`totals` and `exitCode` read the unredacted `results`, so redaction never changed the exit code. It corrupted files and
made the JSON Lines reporter drop events.

### `TestResult` fields (`results.ts`)

| Field | Class | Why |
|-------|-------|-----|
| `file`, `name` | own | discovered path, author's test name |
| `status`, `durationMs`, `location` | own | written by the run (`location` is `<relative test file>:<line>`) |
| `requirements` | own | fixed tags |
| `screenshots`, `failureBundle` | own | report-relative paths the run creates |
| `step` | scrub | `formatStep` of a call, with its arguments |
| `error`, `reason`, `skipReason`, `captureErrors`, `cleanupErrors` | scrub | can quote page or app text (`reason` can be a setup failure or environment stop message) |
| `attachments` | scrub | `suggestedFilename`, `url`, `mimeType` and `path` (made from the suggested name) come from the page |
| `attempts[].attempt`, `.status`, `.location` | own | |
| `attempts[].error`, `.step` | scrub | |

### `TestLogEvent` keys (every `log.write` in `src/test-host/`)

| Keys | Class |
|------|-------|
| `at`, `event`, `file`, `test`, `name` (`rerun-stale` only), `status`, `hook`, `startedAt`, `outputDirectory`, `configuration` (`run-start`: the run's own options), `action`, `phase`, `pageId`, `popupId`, `pageIds` | own |
| `path`, `target` in a `screenshot` event; `target` in a `capture` event | own |
| `attempts` | per item, as above |
| `args`, `result`, `error`, `errors`, `lastError`, `priorFailure`, `message`, `reason`, `skipReason`, `step`, `cleanupErrors`, `environmentStop`, `setupFailure`, `operation`, `path` (call path, may carry inline arguments), `target` (wait target), `title` (dialog title), `choice` | scrub |
| `durationMs`, `attempt`, `ok`, `polls`, `timeout`, totals, `wasActive`, `removed`, `alreadyGone`, `inaccessible`, `items`, `limit` | numbers/booleans (never rewritten) |

A key that is in neither list is scrubbed (the safe default).

## Implementation plan

- [x] `src/test-host/storage-state-redaction.ts`
  - `registerClipboard` uses the shared minimum length, and only that:
    ```ts
    // before
    if (typeof item === "string" && item.length > 0) this.secrets.add(item);
    // after
    if (typeof item === "string" && item.length >= TUNING_CONSTANTS.MIN_SECRET_LENGTH_FOR_REDACTION) this.secrets.add(item);
    ```
  - Add the one mechanism for "own fields":
    ```ts
    /** A record the run builds: the named fields are its own words and stay; every other value is scrubbed at any depth. */
    redactRecord<T extends object>(record: T, own: ReadonlySet<string>): T {
        return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, own.has(key) ? value : this.redact(value)])) as T;
    }
    ```
- [x] `src/test-host/results.ts` (owns the result lists)
  - ```ts
    /** Every result field says whose text it holds, so a new field does not compile until it is classed. */
    const RESULT_FIELDS: Record<keyof TestResult, "run" | "text" | "attempts"> = { file: "run", name: "run", status: "run",
        durationMs: "run", location: "run", requirements: "run", screenshots: "run", failureBundle: "run", step: "text",
        error: "text", skipReason: "text", reason: "text", cleanupErrors: "text", captureErrors: "text",
        attachments: "text", attempts: "attempts" };
    ```
    with `ATTEMPT_OWN = new Set(["attempt", "status", "location"])`, and export `redactAttempts(value, redactor)`
    (array → `redactRecord` per item, anything else → `redact`) and `redactResult(result, redactor)`:
    `redactRecord(result, ownResultFields)` plus `attempts: redactAttempts(...)` when present. It returns a copy and
    never changes `result`.
  - `writeReports`: `const sanitizedResults = redactor ? results.map((result) => redactResult(result, redactor)) : results;`
- [x] `src/test-host/test-log.ts` (owns the event lists)
  - `EVENT_OWN` = the common keys of the table; `EVENT_OWN_EXTRA = { screenshot: ["path", "target"], capture: ["target"] }`.
  - Export `redactEvent(event, redactor): TestLogEvent`: `redactRecord` with the set for `event.event`, then
    `attempts` through `redactAttempts`.
  - `write`: `const redacted = redactEvent({ at: new Date().toISOString(), ...event }, this.redactor);`
- [x] `src/test-host/runner.ts`: the `completeUnreached` callback becomes
  `(event) => log ? redactEvent(event, log.redactor) : event`.
- [x] `src/test-host/failure-bundle.ts`:
  ```ts
  // before
  log.redactor.redact({ pages: captured, downloads: attachments })
  // after
  { pages: captured.map((page) => log.redactor.redactRecord(page, CAPTURE_PAGE_OWN)), downloads: log.redactor.redact(attachments) }
  ```
  with `CAPTURE_PAGE_OWN = new Set(["pageId", "kind", "screenshot"])`.
- [x] `integration-test/lib/aggregate-report.mjs` `collectModuleReport` (AUT-B18):
  ```js
  // before
  ...(item.error ? { failure: { message: item.error, step: item.step ?? "", path: "", response: "" } } : {}) };
  // after (message = item.error, then one "Cleanup: <text>" line per item.cleanupErrors)
  const message = [item.error, ...(item.cleanupErrors ?? []).map((text) => `Cleanup: ${text}`)].filter(Boolean).join("\n");
  ...(message ? { failure: { message, step: item.step ?? "", path: "", response: "" } } : {}) };
  ```
- [x] `doc/standards/integration-tests.md`: one or two sentences on what reports scrub (secrets of 8 characters or more;
  file, test name, status, time and report paths are never changed).

### What AUT-B18 still loses, checked

| Case | Today | Action |
|------|-------|--------|
| Failed `<beforeAll>` / `<afterAll>`, also beside a failed test | in the suite report | none (fixed) |
| File cleanup failure (`<afterAll>` with `cleanupErrors`) | only "File cleanup failed." | fixed above |
| Hook failure and file cleanup failure together | only the hook error | fixed above |
| Test cleanup errors and `afterEach` notes | dropped | fixed above |
| Unexpected pass, expected failure, flaky | cannot happen in the suite: `lib/context.mjs` `test()` has no modes and the wrapper passes no `--retries` | none |
| Environment stop | exit 3, `environmentStop` in `latest.json` / `latest.md`, unreached tests `not-run` | none |
| `<module import>` result | not a selected identity, so dropped; not reachable, because the wrapper imports every test module before it starts | none |
| Setup failure that comes after every test has a result (app stop or attach teardown) | exit 1 and a console message without the cause; no result in `latest.md` | not a hook or cleanup failure; left out, report as a separate finding |

## Exit codes (unchanged by this task)

| Case | Product runner (`run-summary.ts` `exitCode`) | Suite wrapper (`run.mjs`) |
|------|------|------|
| Failing test | result `failed` → 1 | `collectModuleReport` `failed` → `summary.failed` → 1 |
| Failing `beforeAll` / `afterAll` | `<beforeAll>` / `<afterAll>` result `failed` → 1 | kept through `isFileHookName` → 1 |
| Failing `beforeEach` / `afterEach` | test `failed` → 1 | → 1 |
| Failing file cleanup | `addCleanupResult` `failed` → 1 | → 1 |
| Environment stop | 3 | `environmentStop` → 3 |
| Setup failure / app lost | 1 | failed results, or `unhandledFailure` → 1 |
| Runner child killed | no report | `runProduct` resolves 1 for a signal; "Could not read product runner report" → 1 |

The changes touch only copies that are written to disk or stdout, and only the text of `failure.message` in the wrapper.
No status changes.

## Tests

New file `integration-test/tests/tools/test-runner/report-text.test.mjs`, both `requires: ["launch"]`, both use
`runProduct` from `helpers.mjs`. Run:

`npm run test:ui -- --area tools/test-runner --test "report text:" --with virtual-desktop,git --desktop 2`

1. **`report text: a short clipboard text leaves the reports readable`**
   - Nested file `clip.test.mjs`; the outer test puts `ctx.httpUrl("/browser/automation/input-clipboard.html")` into it.
     Test `armed clipboard passes`: `const editor = await ctx.openBrowser(url); await editor.clipboard.arm(); await
     editor.clipboard.writeText("a");`. Test `armed clipboard keeps-this-name fails`: the same, then
     `writeText("keeps-this-name")`, then `throw new Error("banana leaked keeps-this-name")`. Only the page clipboard is
     armed and written; the system clipboard is not touched.
   - Assert: exit code 1; the JSON Lines `test-end` events carry both names with `passed` / `failed`; `report.json` has
     the same names, statuses and file; `report.md` has `## PASSED: armed clipboard passes`; every line of `tests.log`
     parses and no `event` or `file` value contains `[redacted]`; the failed error and `errorSummary` are exactly
     `banana leaked [redacted]`; every path in the failed result's `screenshots` and `failureBundle` exists on disk
     (their file names contain `keeps-this-name`).
   - Fails today: `"a"` is registered, so `passed` and `test-start` are rewritten and events are dropped.
   - Deterministic: registration is in call order; no timing.
2. **`report text: the suite report shows what a cleanup said`**
   - Nested file: one test and an `afterAll` export, each running
     `await ctx.script('setTimeout(() => app.ui.confirm("made-up question"), 0); true;'); await
     ctx.waitFor("dialogs.count", (n) => n > 0, { dialog: true });`. The cleanup after the test and the file cleanup
     after `afterAll` each find the dialog, report `The test left a renderer dialog open; cleanup dismissed it.` and
     close it.
   - Assert: exit code 1; then call `collectModuleReport(path.join(run.folder, "test-results"), [{ file, absoluteFile:
     file, name, requires: [] }], { name: "dev", attach: false, with: [] })` with the nested file's absolute path; the
     test's entry and the `<afterAll>` entry both have `failure.message` containing `left a renderer dialog open`. No
     screenshot is involved, so nothing is copied into the suite's report folder.
   - Fails today: the message is only the generic "cleanup failed" sentence.
   - Deterministic: the `waitFor` makes the dialog exist before the cleanup starts. Confirm once that the `setTimeout`
     form opens the dialog without an attention error from `script.execute`; if not, open it as
     `helpers/shell-helpers.mjs` `startDialogScript` does.

## Test results

Module `tools/test-runner`, tests `report text:`, run on the dev build.

| Test | Unfixed code | Fixed code |
|------|--------------|------------|
| a short clipboard text leaves the reports readable | failed: no `test-end` events in the stream | passed |
| the suite report shows what a cleanup said | failed: the message was only the generic cleanup sentence | passed |

The stream's `test-end` event names the failed text `errorSummary`, not `error`; the test reads that field.
The `setTimeout` form opens the dialog without an attention error.

### Exit codes of the product runner, finished code

| Case | Observed | Shown by |
|------|----------|----------|
| Failing test | 1 | clipboard test (`run.code`) |
| Failing `afterAll` hook, the test passes | 1 (`<afterAll>` failed) | one-off run, not kept |
| Failing file cleanup, the test passes | 1 (`<afterAll>` failed) | one-off run, not kept |
| Aborted run (app lost) | 1 | `a run that loses the app keeps every unreached test`, passed once |

## Concerns

- **Can a secret still change a kept field?** No: kept fields are never passed to `scrub`. Statuses also stay safe in
  the deep-scrubbed parts.
- **Are test names and paths secrets?** No. The author writes them.
- **A secret inside a kept path?** A report path is built from the file and test name (and a random id), never from page
  text. `attachments[].path` is built from the page's suggested file name, so it stays scrubbed; a secret there gives a
  broken link, as today.
- **A copied common word of 8+ characters** still replaces that word in error texts. That is the accepted rule.
- **Nested objects with keys `name` / `file` inside `args`, `result`, page captures** are scrubbed: the lists apply only
  to the records named above.
- **Does the dev app need a restart?** No. The `test-host` bundle is read for each run.

## Acceptance criteria

- [x] Writing or copying `"a"` in a run changes nothing in the reports, the log or the stream.
- [x] A secret of 8 characters or more is still scrubbed from errors, steps, arguments, results and page captures.
- [x] No secret changes an event name, status, file, test name, time, location or own report path.
- [x] The suite report shows the cleanup error texts of a test and of a file.
- [x] Both new tests pass (they fail on today's code); `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/test-host/storage-state-redaction.ts` | clipboard minimum length, `redactRecord` |
| `src/test-host/results.ts` | field classes, `redactResult`, `redactAttempts` |
| `src/test-host/test-log.ts` | own event keys, `redactEvent` |
| `src/test-host/runner.ts` | stream callback uses `redactEvent` |
| `src/test-host/failure-bundle.ts` | keep own fields of page rows |
| `integration-test/lib/aggregate-report.mjs` | cleanup errors in `failure.message` |
| `integration-test/tests/tools/test-runner/report-text.test.mjs` | new |
| `doc/standards/integration-tests.md` | redaction rule |

No change: `human-reporter.ts`, `json-lines-reporter.ts`, `run-summary.ts`, `step-format.ts`, `client.ts`,
`context-operations.ts`, `poll.ts`, `captured-downloads.ts`, `test-file-run.ts`, `test-attempt.ts`, `file-hook-run.ts`,
`integration-test/run.mjs`, `src/shared/ai-vision-call-policy.ts`.
