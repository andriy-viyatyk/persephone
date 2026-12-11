# US-2402: `RunSession`, `RunPlan` and one scoped-phase skeleton (AUT-8)

**Epic:** [EPIC-249: Test host and test mode](../../epics/EPIC-249.md)
**Finding:** AUT-8 in [05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md)
(roadmap item 5.3 of the [2026-12 review](../../reviews/refactoring-review-2026-12.md)).
**Depends on:** US-2400 (test-host `Timeouts` fields required, `?? 3000`-style fallbacks gone) and US-2401
(`DEFAULT_TEST_TIMEOUT_MS` in `src/ipc/test-host-protocol.ts`). **Unblocks:** US-2403 (builds on `RunSession`).

## Goal

Replace the 11-13 field input objects of `runSelectedFiles`, `runAttempt` and `runFileHook`, and the 17
`launcher.client ?? client` re-reads, with one `RunSession` whose `client` getter follows the launcher. Compute the
test selection once in a `RunPlan`. Let `runAttempt` and `runFileHook` share one scoped-phase skeleton instead of
repeating the timeout, lifetime, context, identity, baseline, setup, restart-wait + capture and location code.

## Background

All paths are under `src/test-host/`. Verified at the current branch (`upcoming-v5.0.25`).

### The 17 `launcher.client ?? client` sites (the review's count still holds)

| File | Lines (symbol) | Count |
|------|----------------|-------|
| `runner.ts` | `finally`: `attachedClient` for window teardown, `attachedClient` for unseen-mode restore | 2 |
| `test-file-run.ts` | `attemptClient` init and per-attempt refresh (`:86`, `:95`), `afterAll` hook input (`:128`), `closePagesOpenedSince` (`:140`) | 4 |
| `test-attempt.ts` | `let client` (`:36`), `capturePrimary` (`:51`), `getClient` (`:64`), `finally` (`:131`) | 4 |
| `file-hook-run.ts` | `let client` (`:29`), `getClient` (`:43`), after restart wait (`:77`), return (`:96`) | 4 |
| `context-operations.ts` | `openBrowser` removeInitScript callback (`:187`), `usePage` `current` (`:191`) and its getter (`:192`) | 3 |

`app-proxy.ts` and `context.ts` have none and no `getClient` callback (`context.ts` only re-exports `createContext` and
declares the `TestContext` type). The only `getClient` callbacks are `browser-helpers.ts` (`adoptPage`/`usePage`
parameter, called as `getClient()`) and the `--test-setup` signature in `context-setup.ts`; both keep their shape.

### How the client is replaced today

`TestLauncher` (`launcher.ts`) owns `client?: McpClient`.
- `start()` assigns `this.client = new McpClient(...)` **before** `connect()`, so a failed connect still leaves the
  new client set.
- `stop()` ends with `this.client = undefined` (after closing it); `retain()` does the same.
- `restart()` is `stop()` then `start()`, so during a restart `launcher.client` is `undefined`, and afterwards it is the
  new client. If `start()` throws before assigning (`developmentMain()` missing) it stays `undefined`.
- `ctx.restartApp()` (`context-operations.ts`) awaits `launcher.restart()` and sets its own `active = next`.

So `launcher.client` is `undefined` only (a) before the first `start()` and after `stop()`/`retain()`, and (b) while
a restart is in flight or after a restart that failed before creating the client. In case (b) every current site falls
back to the locally held `client`, which is the previous (closed) client; the next call on it fails with a transport
error, which is the existing behaviour and is kept.

### Why a getter is equivalent to every `launcher.client ?? client` site

Every local `client`/`attemptClient`/`active` is only ever assigned one of: the value returned by
`launcher.start()` (runner), or an earlier snapshot of `launcher.client ?? <older local>`
(`test-attempt.ts:51,131`, `file-hook-run.ts:77,96`, `test-file-run.ts:95,107,119,129`, runner `client = fileState.client`), or
the restart result (`active = next`, which is the launcher's new client). So at any instant the local client is either
the launcher's current client or a stale snapshot of an earlier one; the `?? ` read prefers the launcher's whenever it
is defined. The getter must therefore return the launcher's client when defined, and otherwise the last client the
session saw. `RunSession` implements exactly that:

```ts
get client(): McpClient {
    const current = this.launcher.client ?? this.lastSeen;
    if (!current) throw new Error("MCP client is not available: the app has not been started.");
    this.lastSeen = current;
    return current;
}
```

`lastSeen` is set when `startApp()` returns and refreshed on every read, which reproduces the "fall back to the last
snapshot" chain without any caller keeping a variable. The individual sites:

- Sites that read the client at the point of use (`getClient`, `usePage`, `closePagesOpenedSince`, window teardown):
  identical.
- Sites that assign `client = launcher.client ?? client` and later use `client`: the getter is the same or fresher.
  The one place a local could be *staler* than the getter is `test-file-run.ts:48,49,83`
  (`assertIdentity(client)`, `beginPageOwnership(client)`, `desktopRequirementReason(client)`), which use the local file
  loop `client`; that is updated from `result.client`/`attemptClient` (themselves launcher snapshots) after every
  attempt and hook, so it already equals `launcher.client` whenever one is defined. Using the getter there is the same.
- `runner.ts` `client = fileState.client` then `launcher.client ?? client` in the `finally`: `fileState.client` is a
  launcher snapshot, so the getter is equivalent. Before `launcher.start()` succeeds (setup failed early) the old code
  has `client === undefined` and `launcher.client === undefined` and reports "MCP client was not initialized"; the
  session exposes `currentClient` (nullable, same fallback logic, never throws) for that check (see US-2403 below).
- `context-operations.ts` `active`: it is only reassigned in `restartApp` to the launcher's new client, and initialised
  from `launcher.client ?? input.client`. `session.client` returns the same object at every point where the context
  is live. One difference worth stating: when a restart is cut short by a timeout, `active = next` is skipped (the
  `assertActive()` throws first) while the launcher already holds the new client; the old code then used the closed
  client inside that dead context, the new code would use the new one. The context is inactive at that point and every
  `ctx` entry starts with `lifetime.assertActive()`, so nothing observable changes.
- "launcher has no client yet": never true inside a phase, because `runSelectedFiles` only runs after `startApp()`.
  `getClient` in the setup callback keeps its "MCP client is not available during test setup / file hook setup" errors
  through the phase spec (`setupUnavailable`), though it cannot fire in practice.

### Selection logic today

- `runner.ts:107` applies manifest and `--grep` by **mutating** `group.tests`.
- `runner.ts:108-111` computes `focusSelected`, `hasOnly`, `selectedTestCount` and `selectedDescriptors` with the filter
  `matchesSelection(file, name, rerun.selected) && (!hasOnly || descriptor.mode === "only")`.
- `test-file-run.ts:35` repeats that filter per file (`selectedTests`); `markRemaining` (`test-file-run.ts:150`) repeats
  it a fourth time while skipping descriptors that already have a result. `markRemaining` iterates `group.tests`
  (already narrowed by manifest and grep) of the current and later groups, so it is exactly "the selected tests of
  files `>= groupIndex` that have no result yet".
- Rerun (`selectForRerun`, `results.ts`) and `matchesSelection` live in `results.ts` (that file also holds the reports);
  manifest (`readTestSelection`, `selectedByManifest`, `selectedByGrep`) lives in `test-selection.ts`.

### `runAttempt` versus `runFileHook`: every real difference

Identical mechanics: scale the timeout, `createTestLifetime`, `createContext`, `assertIdentity` then
`beginPageOwnership`, `getClient`, `lifetime.runSetup(...)` with the `--test-setup` module, `waitForRestart()` then
`captureFailure(...)`, and the location regex (`testFileLocation` + `/:(\d+)$/` + `displayPath`).

| # | Aspect | `runAttempt` (test) | `runFileHook` (`beforeAll`/`afterAll`) |
|---|--------|---------------------|-----------------------------------------|
| 1 | Timeout | `descriptor.timeout ?? configuration.testTimeout ?? 300_000` | `configuration.testTimeout ?? 300_000` (no per-hook value) |
| 2 | Lifetime default owner | `"test"` | the hook name, `"<beforeAll>"` / `"<afterAll>"` |
| 3 | Identity `test` field | `descriptor.name` | `"<beforeAll>"` / `"<afterAll>"` |
| 4 | Baseline | always taken here, log details `{event, file, test, attempt, ...}` | file-level baseline passed in (`baseline ??=` takes one only if absent), log details without `attempt` |
| 5 | Setup `runSetup` owner / info name | `"test setup"` / descriptor name | hook name / hook name |
| 6 | `getClient` error | "during test setup" | "during file hook setup" |
| 7 | Setup failure | caught in place: `step = "test setup: <step>"`, capture immediately, then **afterEach still runs** | propagates to the outer catch: `step ??= "<hook>: setup"` (when the step is still `"starting"`) or `"<hook>: <step>"`, no capture until the end |
| 8 | Body | `beforeEach` then `descriptor.run` inside one `lifetime.run` with phase-aware step labels, then `afterEach` in a second `lifetime.run` (same timeout, owner `"afterEach"`) | one `lifetime.run` around `invokeHook(hookName, ...)` |
| 9 | Hook logging | `hook-start`/`hook-result` for `beforeEach`/`afterEach` only, with `attempt` | `hook-start` before try, `hook-result` exactly once, no `attempt` |
| 10 | Failure capture timing | immediately at the first failure (`capturePrimary`), before `afterEach` and page cleanup | once after the body and after `hook-result` is logged |
| 11 | Capture attempt number | `input.attempt` | `1` |
| 12 | Restart-wait failure | note `"App restart did not finish after test failure: ..."` pushed to `cleanupErrors` | note `"... after file hook failure: ..."` pushed to `capture.captureErrors` |
| 13 | `EnvironmentStopError` | recorded as `thrown`, rethrown after the `finally` | rethrown at once from the catches |
| 14 | Exit work | post `assertIdentity` (a stop becomes `thrown`) and `closePagesOpenedSince` for the attempt's pages into `cleanupErrors` | none: `test-file-run.ts` closes the file's pages after `afterAll` |
| 15 | Return | `AttemptResult` (error, thrown, step, location, cleanupErrors, screenshots, captureErrors, failureBundle, attachments, `client`, durationMs) | `{ client, result: TestResult, ownedPages, sessionPages }`; `result.status` is `passed`/`failed` |

The shared skeleton keeps every row as an explicit option or as code in the caller's body. Nothing from the table is
dropped or merged.

### Default test timeout and Timeouts end state

Plan against: `DEFAULT_TEST_TIMEOUT_MS` imported from `../ipc/test-host-protocol.js` (US-2401), and `Timeouts` with
required `scale`, `cleanup`, `screenshot`, `secondInstance` (US-2400). Therefore this task writes no `300_000`, no
`timeouts.scale ?? 1` and no `timeouts.cleanup ?? 3000`. If `HostConfiguration.testTimeout` is still optional after
US-2401 the session helper below is the single place that applies the default; if US-2401 made it required, drop the
`??` there. `runner.ts` line 91 (`testTimeout: configuration.testTimeout ?? 300_000` in the `run-start` log event)
uses the same expression through `session` or the constant.

## Implementation plan

Owner of each new rule (guardrail 4): `run-session.ts` owns "which client is current" and "run-wide inputs";
`run-plan.ts` owns "which tests are selected, in what order, and which remain"; `scoped-phase.ts` owns "how a test
or hook phase is opened, set up, captured and located". Existing helpers reused: `scaleTimeout`
(`timeouts.ts`), `createTestLifetime` (`test-timeout.ts`), `matchesSelection` (`results.ts`), `selectedByManifest`/
`selectedByGrep` (`test-selection.ts`), `captureFailure` (`failure-bundle.ts`), `testFileLocation`/`displayPath`
(`source-location.ts`), `closePagesOpenedSince`/`beginPageOwnership` (`browser-helpers.ts`).

### Step 1. `src/test-host/run-session.ts` (new, one job: run-wide inputs and the current client)

```ts
import { DEFAULT_TEST_TIMEOUT_MS } from "../ipc/test-host-protocol.js";
import type { McpClient, Timeouts } from "./client.js";
import type { ContextSetup } from "./context-setup.js";
import type { HostConfiguration, TestLauncher } from "./launcher.js";
import { scaleTimeout } from "./timeouts.js";
import type { TestLog } from "./test-log.js";
import { TestWindowOwner } from "./test-window.js";

export class RunSession {
    private lastSeen?: McpClient;
    private window?: TestWindowOwner;
    constructor(readonly parts: {
        configuration: HostConfiguration; timeouts: Timeouts; launcher: TestLauncher; log: TestLog;
        outputDirectory?: string; setup?: ContextSetup;
    }) {}
    get configuration() { return this.parts.configuration; }   // likewise timeouts, launcher, log, outputDirectory, setup
    get client(): McpClient { ...as above... }
    /** Same fallback, never throws; for teardown code that must cope with a run that never started. */
    get currentClient(): McpClient | undefined { return this.launcher.client ?? this.lastSeen; }
    get testWindow(): TestWindowOwner { if (!this.window) throw new Error("The test window is not open."); return this.window; }
    get hasTestWindow(): boolean { return this.window !== undefined; }
    async startApp(): Promise<McpClient> {
        const started = await this.launcher.start();
        this.lastSeen = started;
        started.setStorageStateRedactor(this.log.redactor);
        return started;
    }
    async openTestWindow(): Promise<TestWindowOwner> {
        const { attach, window, windowName } = this.configuration;
        this.window = await TestWindowOwner.start(this.client, attach, window, windowName);
        return this.window;
    }
    /** Scaled per-phase timeout: a test's own value, else `--test-timeout`, else the default. */
    phaseTimeout(descriptorTimeout?: number): number {
        return scaleTimeout(descriptorTimeout ?? this.configuration.testTimeout ?? DEFAULT_TEST_TIMEOUT_MS, this.timeouts.scale);
    }
}
```
(The fields are real `readonly` properties assigned in the constructor, not pass-through getters; the getters above are shorthand. The public surface is `configuration`, `timeouts`, `launcher`, `log`, `outputDirectory`, `setup`, `client`,
`currentClient`, `testWindow`, `hasTestWindow`, `startApp()`, `openTestWindow()`, `phaseTimeout()`.)

- `context-setup.ts`: add `export type ContextSetup = (context: TestContext, test: TestSetupDetails, getClient: () => McpClient, testWindow: TestWindowOwner, lifetime: TestLifetime) => Promise<TestContext>;` and use it as the return type of `loadContextSetup` (`Promise<ContextSetup | undefined>`). The `--test-setup` module contract is untouched.

### Step 2. `src/test-host/run-plan.ts` (new, one job: selection)

```ts
export interface PlannedFile { file: DiscoveredFile; selected: TestDescriptor[]; }
export class RunPlan {
    readonly files: PlannedFile[];
    readonly hasOnly: boolean;
    static build(discovered: DiscoveredFile[], input: { manifest?: Set<string>; rerun?: Set<string>; grep?: string }): RunPlan;
    get selectedCount(): number;
    /** Identities of every selected test, in run order (the synthetic stream events). */
    identities(): Array<{ file: string; name: string }>;
    /** Selected tests of files `fromIndex` and later that have no result yet (the old `markRemaining`). */
    unreached(fromIndex: number, results: TestResult[]): Array<{ file: string; descriptor: TestDescriptor }>;
}
```
`build` does, in the old order: `new RegExp(grep)` (throws as before on a bad pattern, after the rerun log lines which
stay in `runner.ts`), narrows each file by `selectedByManifest && selectedByGrep` without mutating `DiscoveredFile`,
then `inRerun = matchesSelection(file, name, rerun)`, `hasOnly = any(inRerun && mode === "only")`, and
`selected = narrowed.filter(inRerun && (!hasOnly || mode === "only"))`. The filter exists once, as a private method.
`unreached` uses `testIdentityKey` against `results` exactly like `markRemaining` (the current group is `fromIndex`, and
`selected` of that group equals the old `current` argument).

- `test-selection.ts`: move the "identities outside <path>" check from `runner.ts:97-101` into
  `assertManifestIdentitiesExist(files, selected, testPath)` here (the owner of manifest rules); `runner.ts` calls it at
  the same point, so the error text and order are unchanged.
**Every remaining reader of `DiscoveredFile.tests` / `group.tests`** (grep of `src/`; `RunPlan.build` no longer mutates
`group.tests`, so each reader must get the same list it gets today):

| Reader | Sees today | After |
|--------|-----------|-------|
| `runner.ts` `discover()` (builds `tests`) | n/a (producer) | unchanged |
| `runner.ts:98` manifest "outside path" check | all discovered (runs before the mutation) | unchanged: all discovered, inside `assertManifestIdentitiesExist(files, ...)` |
| `results.ts:75` `selectForRerun` (hook identities select the whole file) | all discovered (called at `runner.ts:102`, before the mutation) | unchanged: still called with the unfiltered `files` before `RunPlan.build` |
| `runner.ts:107` manifest/grep narrowing (the mutation) | n/a | moves into `RunPlan.build`; mutation deleted |
| `runner.ts:108-111` `focusSelected`, `hasOnly`, `selectedTestCount`, `selectedDescriptors` | narrowed (manifest+grep) | `plan.hasOnly`, `plan.selectedCount`, `plan.identities()` |
| `test-file-run.ts:35` `selectedTests` (also feeds the "any runnable test, so run `beforeAll`" check, the per-test loop and the skip logging) | narrowed | `plannedFile.selected` |
| `test-file-run.ts:153` `markRemaining` (`group.tests` of later groups) | narrowed | `plan.unreached(groupIndex, results)`, which reads `selected` |

`runSelectedFiles` iterates `plan.files` (each `PlannedFile.file` is the original `DiscoveredFile`, used for `file` and
`hooks`); files whose `selected` is empty still take the existing `!runnable.length` branch exactly as before. No other
reader exists (`group.hooks` is unaffected).

- `DiscoveredFile`/`FileRunState` stay exported from `test-file-run.ts` for now; `FileRunState` becomes `{ environmentStop?: string }`.

### Step 3. `src/test-host/scoped-phase.ts` (new, one job: the mechanics both phases share)

Rows 7, 9, 10, 12, 13 and 14 of the table differ in control flow, so the shared code is a **helper object**, not a
callback skeleton with a flag per difference. Each caller keeps its own `try/catch/finally`.

```ts
export function openPhase(session: RunSession, spec: { file: string; name: string; attempt?: number; timeoutOverride?: number; lifetimeOwner: string }): ScopedPhase;

export class ScopedPhase {
    readonly timeout: number; readonly lifetime: TestLifetime; readonly context: TestContext; readonly started = Date.now();
    baseline?: OwnershipSnapshot;
    /** Identity assert, then `baseline ??= beginPageOwnership(...)`; log details key order is `event, file, test, attempt?, ...details`. */
    begin(baseline?: OwnershipSnapshot): Promise<void>;
    /** The `--test-setup` module through `lifetime.runSetup(setupOwner, ...)`, or the plain context when none. getClient throws `MCP client is not available during <unavailableLabel>.` */
    setup(setupOwner: string, unavailableLabel: string): Promise<TestContext>;
    /** waitForRestart, then captureFailure with `attemptNumber`. EnvironmentStopError propagates; another restart error becomes `note` (`App restart did not finish after <restartFailureLabel>: ...`). The caller decides where the note goes. */
    waitRestartThenCapture(caught: unknown, attemptNumber: number, restartFailureLabel: string): Promise<{ capture: FailureCapture; note?: string }>;
    /** The one copy of `testFileLocation` + `/:(\d+)$/` + `displayPath`. */
    locationOf(thrown: unknown): string | undefined;
}
```
`openPhase` does: `timeout = session.phaseTimeout(spec.timeoutOverride)`, `createTestLifetime(timeout, spec.lifetimeOwner)`,
`createContext(session, lifetime, { file, test: name, profileDirectory })`. `begin` keeps the exact tests.log key order of
today (`{ event, ...identity, attempt, ...details }` for tests, `{ event, file, test, ...details }` for hooks, so a
missing `attempt` adds no key). Owners: `scoped-phase.ts` owns the mechanics; `run-session.ts` owns the timeout rule.

### Step 4. Rewrite `runAttempt` (`test-attempt.ts`)

Before (head):
```ts
export async function runAttempt(input: AttemptInput): Promise<AttemptResult> {
    const { descriptor, file, configuration, launcher, timeouts, log } = input;
    const timeout = scaleTimeout(descriptor.timeout ?? configuration.testTimeout ?? 300_000, timeouts.scale ?? 1);
    const lifetime = createTestLifetime(timeout);
    let client = launcher.client ?? input.client;
    const context = createContext(client, launcher, timeouts, configuration.attach, input.testWindow, lifetime, log, {...}, input.outputDirectory);
```
After:
```ts
export interface AttemptInput { descriptor: TestDescriptor; file: string; attempt: number; hooks?: {...}; }
export async function runAttempt(session: RunSession, input: AttemptInput): Promise<AttemptResult> {
    const phase = openPhase(session, { file: input.file, name: input.descriptor.name, attempt: input.attempt,
        timeoutOverride: input.descriptor.timeout, lifetimeOwner: "test" });
    const { lifetime, context, timeout } = phase;
    // unchanged: try { await phase.begin(); setup via phase.setup("test setup", "test setup") ... } catch/finally
```
Inside, `capturePrimary` becomes `const { capture: c, note } = await phase.waitRestartThenCapture(caught, input.attempt, "test failure"); capture = c; if (note) cleanupErrors.push(note);` (skipped for `EnvironmentStopError` and when there is no baseline/output directory, as today). Unchanged in the caller: the setup-failure branch
(`step = "test setup: ..."`, then afterEach still runs), the beforeEach/body/afterEach `lifetime.run` blocks and their
step labels, `previousFailure` logic, hook logging with `attempt`, the post-body `assertIdentity` and
`closePagesOpenedSince(session.client, ..., session.timeouts.cleanup, ...)` in `finally`, the rethrow of
`EnvironmentStopError`, and the location via `phase.locationOf(thrown)`. `AttemptResult.client` is deleted.

### Step 5. Rewrite `runFileHook` (`file-hook-run.ts`)

```ts
export interface FileHookInput { file: string; name: "<beforeAll>" | "<afterAll>"; hookName: HookName; hook?: ...; baseline?: OwnershipSnapshot; }
export async function runFileHook(session: RunSession, input: FileHookInput): Promise<{ result: TestResult; ownedPages: Set<string>; sessionPages: Set<string> }>
```
`baseline` stays optional; `phase.begin(input.baseline)` applies `baseline ??=` (decided, no alternative).
`openPhase(session, { file, name, lifetimeOwner: input.name })` (no `attempt`, no `timeoutOverride`). Caller keeps: `logHookStart`
before the `try` (row 9), `phase.setup(input.name, "file hook setup")` inside the outer `try` so a setup failure
propagates to the existing catch (row 7, `step ??= "<hook>: setup"` rule), the single `lifetime.run` with its step label,
`logHookResult` exactly once, the `EnvironmentStopError` rethrows (row 13), and the deferred capture after the hook
result is logged (row 10): `const { capture, note } = await phase.waitRestartThenCapture(failure, 1, "file hook failure"); if (note) capture.captureErrors.push(note);`
(row 12). No page closing here (row 14). The result's location uses `phase.locationOf(failure)`.

### Step 6. `createContext` (`context-operations.ts`)

Before: `createContext(client, launcher, timeouts, attach, testWindow, lifetime, log?, identity?, outputDirectory?)`.
After: `createContext(session: RunSession, lifetime: TestLifetime, identity?: {...})`.
- Delete `let active = client;` and the `active = next;` line in `restartApp`; read `session.client` at each former
  `active` use (`call`, `callText`, `set`, `rootCall`, the `setStorageStateRedactor` calls). Keep the
  `setStorageStateRedactor(log.redactor)` call after a restart (use `session.client`).
- `openBrowser` removeInitScript callback: `testWindow.call(session.client, ...)`.
- `usePage`: `usePageHelper(context, options, session.testWindow, () => session.client, session.timeouts.request, state.sessionPages, lifetime.assertActive)`; drop the `current` local.
- `launcher.restart()`/`launcher.launchSecondInstance()` become `session.launcher...`; `attach` is `session.configuration.attach`.
- `ctx` and `TestContext` (`context.ts`) are unchanged.

### Step 7. `test-file-run.ts`

Signature: `runSelectedFiles(session: RunSession, plan: RunPlan, results: TestResult[]): Promise<FileRunState>`.
- Delete the local `client`, `attemptClient`, all `?? client` reads and the `client` field of `FileRunState`; use `session.client`.
- `selectedTests` becomes `plannedFile.selected`; delete `markRemaining` and use
  `for (const { file, descriptor } of plan.unreached(groupIndex, results)) results.push(notRunResult(...))`.
- `runFileHook`/`runAttempt` calls shrink to `runFileHook(session, { file, name, hookName, hook, baseline })` and
  `runAttempt(session, { descriptor, file, attempt, hooks })`.
- `closePagesOpenedSince(session.client, baseline, ..., session.timeouts.cleanup, ...)` (no `?? 3000`).
- `input.log`, `input.testWindow`, `input.configuration` become `session.log`, `session.testWindow`, `session.configuration`.

### Step 8. `runner.ts` (setup and selection half only)

Out of scope here: the `finally` block (attached unseen-mode restore, window disposal, synthetic events, totals,
human report, exit code) is US-2403's. Touch only:
- After `setup` is loaded and before `launcher.start()`:
  `session = new RunSession({ configuration, timeouts, launcher, log, outputDirectory, setup })` (`let session: RunSession | undefined` declared next to the other lets).
- Selection: replace lines `:97-111` with
  ```ts
  if (selected) assertManifestIdentitiesExist(files, selected, configuration.testPath);
  const rerun = selectForRerun(files, rerunSelection);   // stale/warn lines unchanged
  const plan = RunPlan.build(files, { manifest: selected, rerun: rerun.selected, grep: configuration.grep });
  if (plan.hasOnly) console.log("Focused run: executing test.only descriptors only.");
  ```
  `selectedTestCount` -> `plan.selectedCount`; `selectedDescriptors` -> `plan.identities()` (used in the `finally` for the
  synthetic events; hold it in a `let plan: RunPlan | undefined` since the `finally` runs even when selection failed,
  and use `plan?.identities() ?? []`).
- Start: `await session.startApp();` (replaces `launcher.start()` + `client.setStorageStateRedactor`), the attached
  unseen-mode lines keep using `session.client` (the local `client` is deleted), `await session.openTestWindow();`
  replaces `TestWindowOwner.start(...)`, and `testWindow.identityInfo` becomes `session.testWindow.identityInfo`.
- Call: `const fileState = await runSelectedFiles(session, plan, results); environmentStop = fileState.environmentStop;` (no `client =`).
- `run-start` log: `testTimeout: configuration.testTimeout ?? DEFAULT_TEST_TIMEOUT_MS` (the log line is written before
  the session exists).
- Minimum `finally` edits so it still compiles: `launcher.client ?? client` -> `session?.currentClient`;
  `testWindow && configuration.attach` -> `session?.hasTestWindow && configuration.attach`, `testWindow.mode`/
  `disposeCreatedWindow`/`assertIdentity` -> `session.testWindow...`. Deleted locals: `client`, `testWindow`.

### What US-2403 can rely on

`RunSession` is created once and visible to the `finally` as `session` (possibly `undefined` if the run failed before
the app started). `session.currentClient` is the nullable, never-throwing current client (use it for the unseen-mode
restore and window disposal, with the existing "not initialized" error when it is `undefined`); `session.client` throws
if there is none; `session.hasTestWindow`/`session.testWindow`; `session.launcher` (stop/retain/close); `session.log`
(`redactor`), `session.outputDirectory`, `session.configuration`. `plan.identities()` replaces `selectedDescriptors`
for the synthetic stream events. `FileRunState` carries only `environmentStop`.

## Concerns / Open questions

1. **Lazy `lastSeen` fallback vs. strict getter.** Recommendation: keep the fallback (above). A strict getter that
   returned `undefined` mid-restart would be a behaviour change for any call made while a restart is in flight.
2. **Failure capture timing (rows 7 and 10).** Tests capture at the first failure, hooks after the hook
   result is logged. Recommendation: keep both; the helper exposes `waitRestartThenCapture()` and the callers choose when
   to call it. Forcing one timing would reorder `tests.log` events.
3. **`runner.ts` conflicts with US-2403.** Both edit it; this task changes only setup/selection plus the minimal
   `finally` compile fixes above. US-2403 must rebase on this one (epic order already says so).
4. **No unit tests.** Verification is `npm run test:ui` (every module runs through the host) plus the scratch comparison below.
5. **No bridge change, no catalog messages, no protocol code.** Nothing here touches `window.persephone` or `en/` messages.

## Verification (acceptance and how to check)

`npm run typecheck`, `npm run lint` (import zones), and `npm run test:ui` all pass. The UI suite does not use retries,
`test.only`, `beforeEach`/`afterEach` or `beforeAll`, so also compare a throwaway fixture before and after (not committed):
1. Build it under the session scratch folder, starting from `assets/test-suite-template` (copy it to `<scratch>/tests-fixture`
   and add modules): a flaky test (module counter, passes on the 2nd attempt), a `test.only` pair, `beforeEach`/`afterEach`
   that fail, a `beforeAll` that fails (remaining tests `not-run`), a `beforeAll` that calls `ctx.restartApp()`, and a
   module whose body throws. Never place it under `integration-test/tests`.
2. **Before any edit for this task**, from the repo root run `electron . --test <scratch>/tests-fixture/tests --log-dir <scratch>/before --retries 2`
   (also once with `--grep <name>`, and a second run with `--rerun-failed`), per `doc/standards/integration-tests.md`.
3. After the change, run the same commands with `--log-dir <scratch>/after`.
4. Diff `tests.log` and `report.json` of the two runs after dropping timestamps and durations (`at`, `startedAt`,
   `durationMs`, run ids and output paths); they must be identical, including event order and key order.

Existing modules that cover parts of this:
- `ctx.restartApp()`: `integration-test/tests/core/session/session.test.mjs` (three restarts),
  `integration-test/tests/boards/trees/loading-errors-and-restore.test.mjs`, `core/settings`, `core/startup`.
- File hook (`afterAll`): `integration-test/tests/core/desktop-requirement/desktop-requirement.test.mjs`;
  `assets/test-suite-template/tests/smoke.test.mjs` (`beforeAll` + `afterAll`).
- `--test-setup` (`setup(context, info, getClient, testWindow, lifetime)`): `integration-test/test-setup.mjs`, run for every test.
- Rerun/selection: `npm run test:ui -- --rerun-failed` after a deliberately failing fixture, and `--area`/`--test`
  (manifest selection through `--test-selection`).
- Attached mode and window teardown: `npm run test:ui -- --attach` (unchanged `finally` paths).

Acceptance criteria:
- [x] `launcher.client ??` appears nowhere under `src/test-host/` except inside `RunSession`.
- [x] `matchesSelection(...) && (!hasOnly || ... === "only")` exists only in `RunPlan`; `markRemaining` is gone.
- [x] `runSelectedFiles`, `runAttempt`, `runFileHook` take the session; no input object carries `client`, `launcher`,
  `timeouts`, `configuration`, `log`, `outputDirectory`, `testWindow` or `setup`.
- [x] `runAttempt` and `runFileHook` both go through `openPhase`; no `300_000`, `scale ?? 1` or `cleanup ?? 3000` left in `src/test-host/`.
- [ ] (scratch comparison not run) `ctx`, the `--test-setup` signature, `tests.log` events and key order, JSON-lines events, retries/flaky,
  `ctx.restartApp`, failure bundles and screenshots behave as before (scratch comparison clean).
- [ ] `npm run test:ui` green (not run by the implementer); typecheck and lint clean (done).

## Files changed

| File | Change |
|------|--------|
| `src/test-host/run-session.ts` | new: `RunSession` |
| `src/test-host/run-plan.ts` | new: `RunPlan`, `PlannedFile` |
| `src/test-host/scoped-phase.ts` | new: `openPhase`, `ScopedPhase` |
| `src/test-host/runner.ts` | create session and plan, call `runSelectedFiles(session, plan, results)`, minimal `finally` compile edits |
| `src/test-host/test-file-run.ts` | session + plan, no client locals, `markRemaining` removed |
| `src/test-host/test-attempt.ts` | uses `openPhase`; input shrinks; `client` removed from result |
| `src/test-host/file-hook-run.ts` | uses `openPhase`; input shrinks; `client` removed from result |
| `src/test-host/context-operations.ts` | `createContext(session, lifetime, identity)`; `active` removed |
| `src/test-host/context-setup.ts` | export `ContextSetup` type |
| `src/test-host/test-selection.ts` | add `assertManifestIdentitiesExist` |

## Files that need NO changes

`launcher.ts` (already replaces the client; `HostConfiguration` unchanged), `client.ts`, `context.ts`, `app-proxy.ts`
(no client plumbing, no `getClient`), `browser-helpers.ts` (keeps its `getClient` callback parameter), `file-hooks.ts`,
`failure-bundle.ts`, `test-window.ts`, `test-timeout.ts`, `timeouts.ts` (US-2400), `results.ts` (keeps
`matchesSelection`, `selectForRerun`, reports; RunPlan calls them), `test-result.ts`, `test-log.ts`,
`json-lines-reporter.ts`, `index.ts`, `src/ipc/test-host-protocol.ts` (US-2401), `src/main/test-mode/`,
`integration-test/` (no module edits), the `--test-setup` module.
