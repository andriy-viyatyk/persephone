# US-2450: Assertions cannot pass by mistake

Epic: [EPIC-254](../../epics/EPIC-254.md). Finding: AUT-B2 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A forgotten `await`, or a matcher used on a value of the wrong type, fails the test.

## Background

All claims of AUT-B2 are confirmed in the code.

- `src/test-host/expect.ts`: `assertSafe` rejects only app stand-ins, not promises. `evaluate` puts the type test inside
  the positive result, so `.not` turns "wrong type" into "passed". `toContain` also does `String(expected)`, so
  `expect("abc").not.toContain(undefined)` passes. `toThrow` calls the function and ignores a returned promise.
- `src/test-host/test-timeout.ts` (`createTestLifetime`) owns the scope of each body and hook. It does not know which
  host operations are still running when the body returns.
- `src/test-host/poll-expect.ts`: `match` calls `matcher.evaluate`. A throw from `match` ends the poll at once.
- Unhandled rejections: the host registers no `process.on` handler. It is an Electron utility process (Electron 44), and
  since Electron 37 those only print a warning. So there is no crash today: the late failure is a stderr line and the
  test stays green.
- Operations stop at the next `lifetime.assertActive()` after a scope ends. An MCP request in flight cannot be cancelled.

## Implementation Plan

### 1. `expect.ts`: reject promises (owner: `assertSafe`)

The walk checks every value (also functions, and before the depth limit): stand-in first (message unchanged), then
"has a function `then`". It collects what it finds, then throws:

> Cannot assert a promise. Await it first: ctx.expect(await ...).

For each real promise found (`types.isPromise` from `node:util`) attach a no-op handler first, so a stray rejection
prints no second warning: `Promise.prototype.then.call(value, noop, noop)`. Use this form, not `value.then`, so the
tracker in step 4 still sees the call as not awaited. Never call `then` on other thenables (it can start work).
The author sees the message above from `ctx.expect(...)` itself, also for nested values and for expected values.

### 2. `expect.ts`: wrong types throw in both directions (owner: `prepareMatcher`)

Replace `validateSample` on `PreparedMatcher` with `receivedProblem(value): string | undefined`. It runs
`assertSafe(value)` first. `evaluate` throws `TypeError(problem)` before the `switch`, so `negated` never sees it.
Delete the separate "assert toThrow arguments" check in `createExpect`.

| Matcher | Problem when (follows Jest) |
|---|---|
| `toContain` | received is `null`/`undefined`, or neither a string nor iterable; or received is a string and expected is not |
| `toContainEqual` | received is `null`/`undefined` or not iterable |
| `toHaveLength` | received has no numeric `length`; expected must also be an integer >= 0 (in `validateMatcherArgument`) |
| `toHaveProperty` | received is `null`/`undefined` (primitives stay allowed; `propertyValue` reads their own properties) |
| `toMatch` | received is not a string |
| `toMatchObject` | received is not a non-null object |
| four number matchers | received is not a number or bigint (`NaN` is allowed, as in Jest) |
| `toThrow` | received is not a function |

The text names the matcher, the need and the value, for example
`toContain needs a string or a list as the received value; got undefined.`
`evaluate` then uses `Array.from(value)` for the two list matchers and `.length` for `toHaveLength`.

`poll-expect.ts`: a wrong type means "not yet", negated or not. A promise or stand-in inside a sample still ends the poll.

```ts
// before
match: (value) => matcher.evaluate(value),
// after
match: (value) => matcher.receivedProblem(value) === undefined && matcher.evaluate(value),
```

In `timeoutError`, add the problem of the last value as one more line.

### 3. `expect.ts`: `toThrow` on an async function

In `case "toThrow"`, keep the return value. If it is a stand-in or has a function `then`, throw `TypeError` in both
directions (observe a real promise as in step 1):

> toThrow needs a synchronous function, but this one returned a promise. Write:
> let error; try { await fn(); } catch (caught) { error = caught; } ctx.expect(error).toBeDefined();

### 4. Un-awaited operations (owner: `TestLifetime` in `test-timeout.ts`)

Rule: a body or hook that returns fails if any host operation it started was never awaited, or is still running.
"Never awaited" does not depend on timing, so a forgotten `await` fails also when the call finished or rejected early.

- Add `track<T>(label: string, start: () => Promise<T>): Promise<T>` to `TestLifetime`. With no active scope it returns
  `start()` unchanged.
- It returns a small `Promise` subclass that records the first `then` call. `await`, `return`, `Promise.all`,
  `Promise.race` and `.then` all call it (checked with `node -e`). So "start now, await later" keeps working.

```ts
class HostOperation<T> extends Promise<T> {
    static get [Symbol.species]() { return Promise; }
    awaited = false; settled = false; label = ""; stack = "";
    then<A = T, B = never>(ok?, fail?) { this.awaited = true; return super.then<A, B>(ok, fail); }
}
```

- `track` builds it around `start()`, stores `label` and `new Error().stack`, adds it to the scope, and marks `settled`
  through `Promise.prototype.then.call` (this also handles a rejection that nobody reads).
- In `run` and `runSetup` (one shared helper; also the `timeout === 0` path), after the callback:
  - Returned normally: `stray = ops.filter(o => !o.awaited || !o.settled)`. If not empty: clear the timer, set
    `scope.active = false`, drain, throw `UnawaitedOperationError`.
  - Threw (not a timeout, not `EnvironmentStopError`): set `active = false`, drain, rethrow the body's own error.
  - Timed out: no change from today.
- Drain: wait for `allSettled` of the running ones, at most `timeouts.request` (30 s, scaled). A poll stops within one
  interval; a single request ends by its own deadline. If something still runs, say so in the message.
  `createTestLifetime` takes this limit as a third argument; `scoped-phase.ts` passes `session.timeouts.request`.
- Error text (list at most three labels):
  `Operation not awaited: call pages.showBrowserPage. Add await before it (the body returned first).`
- Add `class LifetimeError extends Error { step }`; `TestTimeoutError` and `UnawaitedOperationError` extend it. The new
  error takes `step` from the first label and the stack frames from the first operation, so the report's `Location:`
  points at the line with the missing `await`.

Track at the public surface only, so internal reads are not listed twice:

- `context-operations.ts`: `call`, `callText`, `set`, `openBrowser`, `usePage`, `waitFor`, `script`, `restartApp`,
  `launchSecondInstance`, `proxyCall`, `rootProxyCall`. Labels come from `formatStep` or the member name. These members
  must return the tracked object itself (not wrap it in another `async` function).
- `poll-expect.ts`: `ContextExpectOptions` gets `track`; label `expect.poll <matcher.expectedText>`, stack = the one the
  matcher already captures.
- `context-setup.ts`: the adapter's `rawCall` and `listTools`.

Callers:

- `test-attempt.ts`: the two `instanceof TestTimeoutError` step choices (body and `afterEach`, four places) become
  `instanceof LifetimeError`.
- `file-hook-run.ts`: `invokeHook` returns a hook's error, so `run` would see success. Keep the outcome in an outer
  variable, `throw outcome.error` inside the callback, and in `catch` use `outcome?.step` first, then
  `LifetimeError.step`, then `context._state.stepOf(error)`. A hook's own error stays primary.

### Checklist

- [x] Write the tests (below); run on unfixed code.
- [x] Steps 1-3 (`expect.ts`, `poll-expect.ts`).
- [x] Step 4.
- [x] Docs.
- [x] Run the new module, then the areas in Concerns.

## Results

Before the fix (`--area tools/test-runner`: 7 passed, 5 failed, all five from the new module):

```
a promise given to expect is rejected, also nested: assert "no error".toMatch /Await it first/
matchers reject the wrong received type in both directions: "not.toContain on undefined: no error", ...
toThrow rejects an async function: assert "Expected [Function] toThrow.".toMatch /returned a promise/
expect.poll waits through a wrong type when negated: assert 1.toBe 3
a run fails tests that do not await a host call: ["stray call", "passed", false, false], ...
```

After the fix: `--area tools/test-runner` 12 passed; then
`--area tools/test-runner,core/smoke,core/files,browser/automation/observe` 39 passed, 0 failed.
`npm run typecheck` and `npm run guides:check` pass; `eslint` on the changed `src/test-host` files is clean
(`integration-test/` is ignored by the lint configuration). The full suite is not run by this task.

## Tests

A permanent test is possible. No existing test runs the runner on fixture files, but cases 1-3 need only `ctx.expect`,
and case 4 can start the product runner as a user does.

`integration-test/tests/tools/test-runner/assertions.test.mjs` (new module):

| Test | Steps | Failure on unfixed code |
|---|---|---|
| a promise given to expect is rejected, also nested | `Promise.resolve(false)`, `{ a: [Promise.reject(new Error("stray"))] }`, a promise as expected value; each must throw "Await" | no throw |
| matchers reject the wrong received type in both directions | loop over the table above with `undefined`, plain and `.not`; `"abc"` `.not.toContain(undefined)`; each must throw | first `.not` case does not throw |
| toThrow rejects an async function | `async () => {}` and `async () => { throw new Error("x") }`, plain and `.not` | `.not.toThrow()` passes |
| expect.poll waits through a wrong type when negated | sample returns `undefined` twice, then `"ok"`; `.not.toContain("x")`; expect 3 samples | 1 sample |
| a run fails tests that do not await a host call (`requires: ["launch"]`) | run the fixture file (below); read `report.json` | un-awaited fixtures are `passed` |

Fixture `integration-test/fixtures/test-runner/unawaited.test.mjs` (uses the global `test`):

- Must fail with "not awaited": `ctx.call("pages.all")`; a stand-in method call; `ctx.expect.poll(() => 1,
  { timeout: 500 }).toBe(2)`; `ctx.waitFor(...)`; `ctx.call("no.such.member")` followed by an awaited call; the same in
  an `afterEach` guarded by the test's name.
- Must pass: `const p = ctx.call("pages.all"); await ctx.call("pages.all"); await p;`; `Promise.all` of two calls; a
  last test with one awaited read (nothing bled over).

The outer test reads the fixture and passes its text to `runProduct` of `tools/test-runner/helpers.mjs` (shared with
US-2451), which starts the product runner on it with its own profile; exit code 1 is expected. It starts a second app
for a few seconds. The fixture also covers a stray call in `afterAll`, a body that threw (keeps its own error),
`return ctx.call(...)`, `try`/`finally` and `for await`.

Commands (with `npm start` running): `npm run test:ui -- --area tools/test-runner`.

Manual proof without the suite (also starts its own app): put the cases above, without `try`, in
`%TEMP%\us2450\proof.test.mjs` and run from the repo root:

```powershell
node_modules\.bin\electron.cmd .vite\build\main.js --test $env:TEMP\us2450\proof.test.mjs --profile us2450 --profile-dir $env:TEMP\us2450\profile --log-dir $env:TEMP\us2450\out
```

Before the fix every case is `passed`; after it every case is `failed` with the new message.

## Documentation

- `assets/guides/agents/web-app-tests/browser-models-and-playwright.md`, "Matchers": received-type rules, no promises,
  async functions and `toThrow`, "await every host call; a body or hook that does not fails", wrong type in `expect.poll`
  means "not yet".
- `assets/guides/agents/web-app-tests/call-boundary-and-examples.md`: change "Pass ordinary values to `expect`" to also
  name promises. The page is near the 20,000 limit, so add no more; run `npm run guides:check`.
- `doc/standards/integration-tests.md`: the lifetime rule, the drain limit, and the new module.

## Scan of existing tests and examples

Scanned `integration-test/`, `assets/test-suite-template/` and guide examples (TypeScript AST script and grep).

- Un-awaited host calls: none. `boards/bundled/terminal.test.mjs:74` and `boards/catalog/catalog.test.mjs:171` call
  `.then` and await later. The `*Promise` variables in `boards/permissions/permissions.test.mjs:63-313` are all awaited.
  Downloads tests await `pending`.
- `void ctx.…`: none. `Promise.race` in tests: none.
- Promises passed to `ctx.expect`: none (all have `await` inside parentheses).
- Negated type-checked matchers: many (`not.toContain`, `not.toMatch`), all on strings or arrays by reading the code.
  `observe.test.mjs:24-26` uses `?.message`, but line 22 already requires it. No green test was found that proved
  nothing. The scan cannot prove runtime values; only a run can.

## Concerns (resolved)

- **A change in the host touches every test.** The task runs `tools/test-runner`, `core/smoke`, `core/files` and
  `browser/automation/observe`; the epic owner runs the full suite once.
- **Fire-and-forget on purpose** (for example a call that waits for a dialog) is now an error. The author keeps the
  promise and awaits it after the dialog is answered, as `permissions.test.mjs` does.
- **The loser of `Promise.race`** fails the test if it is still running. Accepted: it would run into the next test.
- **A body that already threw** keeps its own error; stray operations are only drained.
- **After a timeout** there is no drain, as today.
- **An author's own async helper that is not awaited** and calls no host operation before the body returns is not seen;
  it prints a warning only. A process-level handler is out of scope.
- **Iterables:** `toContain` and `toContainEqual` accept a `Set`, as Jest does (today they return false).
- **US-2451** changes `runner.ts`, `run-plan.ts`, `results.ts`, `run-summary.ts`, `test-file-run.ts`. No overlap.
- No `window.persephone` change, so no bridge version bump. No new catalog messages.

## Acceptance Criteria

- A promise or thenable in `ctx.expect` fails with the "Await it first" message, also nested.
- Every matcher in the table throws for a wrong type, plain and negated; `expect.poll` keeps polling instead.
- `toThrow` on an async function fails with the rewrite advice.
- A body or hook with an un-awaited or running host operation fails, names it, and points at its line.
- "Start, await later" and `Promise.all` pass. The next test is not affected.
- The new tests fail before the fix and pass after it.

## Files Changed

| File | Change |
|---|---|
| `src/test-host/expect.ts` | promises, received types, async `toThrow` |
| `src/test-host/poll-expect.ts` | "not yet" on wrong type, track the poll |
| `src/test-host/test-timeout.ts` | tracking, drain, `LifetimeError`, `UnawaitedOperationError` |
| `src/test-host/context-operations.ts` | track host operations |
| `src/test-host/context-setup.ts` | track `rawCall`, `listTools` |
| `src/test-host/scoped-phase.ts` | pass the drain limit |
| `src/test-host/test-attempt.ts` | step from `LifetimeError` |
| `src/test-host/file-hook-run.ts` | hook error goes through `run` |
| `integration-test/tests/tools/test-runner/assertions.test.mjs` | new tests |
| `integration-test/fixtures/test-runner/unawaited.test.mjs` | new fixture |
| two guide pages, `doc/standards/integration-tests.md` | rules |

No change: `app-proxy.ts`, `poll.ts`, `browser-helpers.ts`, `test-api.ts`, `file-hooks.ts`, `timeouts.ts`,
`launcher.ts`, `integration-test/lib/`, `integration-test/run.mjs`, existing tests.
