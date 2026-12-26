# US-2650: `ctx.expect.rejects` and test host leftovers

Epic: [EPIC-287](../../epics/EPIC-287.md). Findings: AUT2-3 (matcher) in
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md); AUT-10 and AUT-11 in
[06-automation-testing.md of 2026-12-21](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A test says "this call must fail with this message and code" in one line. The test host has one `TestContext`
declaration and no paths for older apps.

## Background

All paths below are in `src/test-host/` unless a folder is named. The suite runs through this product runner
(`.vite/test-host`). `scripts/typecheck-strict.mjs` already lists `src/test-host`, so new code must pass
`strictNullChecks`.

- **Assertions.** `createContextExpect` (`poll-expect.ts`) builds `ctx.expect` with `Object.assign(create, { poll })`.
  `expect.ts` holds the matchers, `safePreview`, `regexTest` and `observeRejection` (the last two are not exported).
- **Un-awaited work.** `TestLifetime.track` (`test-timeout.ts`) returns a `HostOperation`. A body that returns while
  an operation was never awaited, or is still running, fails with `UnawaitedOperationError`.
- **Stand-ins** (`app-proxy.ts`). A method call starts the request at once. A read starts it in `then`, so `await`
  makes the call. A handle (`asHandle`) has no `then`. `.catch` and `.finally` throw a `TypeError` at once. A
  stand-in is a function, so `typeof` says `"function"`; `isAppStandIn` tells them apart. Never `JSON.stringify` a
  stand-in: reading `toJSON` would build a call node and call it.
- **Failures of the run itself.** `EnvironmentStopError` (`attention-policy.ts`), `LifetimeError` (`test-timeout.ts`),
  `AppExitedError` (`app-exit.ts`), and the MCP SDK's request timeout (`McpError` with `ErrorCode.RequestTimeout`).
- **Older apps.** `persephone/blocks`, `testRunStatus`, `releaseFromTestRun` with a result and `menus.count` /
  `dialogs.count` all exist since v5.0.25. The runner ships inside the app, so only `--attach` can meet another
  version: a developer checkout, or an app that was updated and not restarted.
- **Attach order** (`runner.ts`): `Launcher.start` (connect, then `verifyAttachedProfile`), then
  `AttachedSession.start`, then `TestWindowOwner.start`, which may create a window.

## Decisions

### 1. `ctx.expect.rejects(fn, { message?, code? })`

New module `expect-rejects.ts` owns the rule. It resolves with the caught value.

| `fn` | Result |
|------|--------|
| throws at once | caught, counts |
| returns a promise | awaited; a rejection counts |
| returns a stand-in read (`() => ctx.app.x.y`) | `await` makes the call; a rejection counts |
| returns a stand-in method call | the call already runs; its rejection counts |
| returns a plain value or a handle | fails: nothing rejected |
| is a promise or a stand-in itself, not a function | `TypeError`, thrown at once |

- The options are optional (several copies of `captureError` only check that there is an error). Unknown keys, an
  empty string, or a wrong type are a `TypeError` thrown at once, as `expect.poll` does.
- `message`: a string that the error message contains, or a `RegExp`. `code`: compared with `error.code` by `===`.
- **A failure of the run is not the expected rejection.**
  - An environment stop and a `LifetimeError` are always thrown again, also when `message` matches: the run cannot go
    on (the user's own state is in the way, or the test is over), and a broad pattern such as `/./` must not hide it.
    For an ended lifetime `rejects` also asks `lifetime.assertActive()` after the catch.
  - An app exit and an MCP request timeout are thrown again unless `message` is given and matches (and `code`
    matches, when given).
- An error answer of the app (also an app-side "Timed out after 500 ms") is an ordinary rejection.
- `rejects` is tracked like `expect.poll`, so a missing `await` fails the test. Operations that `fn` starts keep
  their own tracking. Starting `rejects` now and awaiting it later is allowed.
- The calls inside `fn` log `step-start` / `step-error` as today. `rejects` adds no log event. It sets the step to
  `assert rejects …`.
- Failure text when nothing rejects (redacted, then cut by `safePreview`):
  `Expected the call to reject, but it returned: <preview>`. With options:
  `Expected the call to reject with message containing "x" and code "y", but it returned: <preview>`.
- Failure text on a wrong message or code, with the caught value as `error.cause`:
  `Expected the call to reject with …`, then `Actual message: <redacted full message>`, then
  `Actual code: "z"` or `Actual code: none` (the code line only when `code` was expected).

**Fit with the copies.** All 8 `captureError` copies (`boards/frame-sessions`, `browser/automation/{actions,
dialogs/user-answered, frames, input, keys, observe}`, `browser/popups`) return the error or `undefined`; every use
maps to `rejects`. The same is true for the "return the message" helpers (`refusal` in
`browser/private-sessions/agent-dialogs`, `browser/page-tools` and `editors/grid/write-back`; `rejection` in
`shell/snip`) and for `try { await … } catch (error) { … }` blocks that must fail. US-2651 does the replacing.

**What it cannot replace:**

- `.then(ok, fail)` inside a source string for `ctx.script` or `editor.evaluate`: it runs in the app, where there is
  no `ctx`.
- Places that accept both outcomes, such as `starting = …startService().then(() => null, (error) => error)` in
  `capabilities/module-service`, or `exists()` helpers that turn a rejection into `false`.
- `_getClient().rawCall(...)` checks: an error reply is `isError`, not a rejection.

### 2. The `waitFor` / `expect.poll` deadline: not in this task

A read that ends after the deadline and returns a matching value passes today, also in users' test files. A limit on
the read would break such a test, and existing test files must not break. It stays in the backlog.

### 3. AUT-11

`context.ts` keeps `TestContext` and `WaitOptions`. `context-operations.ts` imports them as types.

### 4. AUT-10: remove, and refuse an older app on attach

The fallbacks are untested, one is already wrong (`legacyAdoptedPageReset` reads `clearInitScripts` without an
argument list), and they serve only `--attach` to an app before 5.0.25. After the change such a run stops right
after connect, before anything in the app changes:

`--attach needs Persephone 5.0.25 or newer; the running app is <version>. Restart or update the app, then run again.`

The app members `testRunStatus` and `clearClipboardForTestRun` stay: an older runner attached to a newer app uses
them.

## Implementation plan

### `expect.ts`

- [x] Add `export` to `regexTest` and `observeRejection`. Nothing else changes.

### New `expect-rejects.ts`

- [x] Imports: `assert`, `errMessage`; `safePreview`, `regexTest`, `observeRejection` (`expect.js`);
  `isAppStandIn`; `EnvironmentStopError`; `AppExitedError`; `LifetimeError`; `isRequestTimeout` (`client.js`);
  `import type { ContextExpectOptions, Expect }` from `poll-expect.js` (type only, so there is no cycle).
- [x] Export `RejectionExpectation { message?: string | RegExp; code?: string }` and
  `createExpectRejects(dependencies): Expect["rejects"]`:

```ts
return (fn, expected = {}) => {
    validate(fn, expected);                 // throws TypeError; observeRejection(fn) first for a promise
    const stack = new Error().stack ?? "";  // the test line, for the report's location
    return dependencies.track("expect.rejects", () => run(dependencies, fn, expected, stack), stack);
};
```

```ts
async function run(dependencies, fn, expected, stack) {
    dependencies.check();
    const step = `assert rejects ${expectationText(expected)}`.trimEnd();
    let returned: unknown;
    try {
        returned = await fn();
    } catch (error) {
        dependencies.check();               // an ended test accepts nothing
        dependencies.setStep(step);
        const matches = matchesExpectation(error, expected);
        if (error instanceof EnvironmentStopError || error instanceof LifetimeError) throw error;
        if (isRunFailure(error) && !(expected.message !== undefined && matches)) throw error;
        if (matches) return error;
        throw failure(/* "Actual message" text */, stack, error);
    }
    dependencies.check();
    dependencies.setStep(step);
    throw failure(/* "but it returned" text */, stack);
}
```

- [x] `isRunFailure`: `AppExitedError` or `isRequestTimeout`.
- [x] `failure`: an `assert.AssertionError` (`operator: "rejects"`), `cause` set to the caught value, the stack
  rebuilt from the caller's frames as `runPoll` does; call `dependencies.markFailure(error)` before the throw.
- [x] Preview of the returned value: `"an app stand-in"` when `isAppStandIn(value)`; otherwise
  `safePreview(dependencies.log?.redactor.redact(value) ?? value)`, and in a `catch` (a cycle)
  `redactor.scrub(safePreview(value))`. Scrub the actual message with `redactor.scrub`.

### `poll-expect.ts`

- [x] `Expect` gets the member, with a JSDoc that states the table above in short form and gives one example:

```ts
/**
 * `fn` must fail. Resolves with the caught error. Give `message` or `code`: without them any error passes, also a
 * `TypeError` or `ReferenceError` that JavaScript throws because of a typo in `fn`.
 */
rejects(fn: () => unknown, expected?: RejectionExpectation): Promise<Error & { code?: string }>;
```

- [x] `ContextExpectOptions.track` becomes generic:
  `track<T>(label: string, start: () => Promise<T>, stack: string): Promise<T>`.
- [x] `createContextExpect`: `Object.assign(dependencies.create, { poll: …, rejects: createExpectRejects(dependencies) })`.

`context-operations.ts` needs no change for this: it already passes `check`, `setStep`, `markFailure`, `log` and
`lifetime.track`.

### `client.ts`

- [x] Add, next to `isNoItemError`:

```ts
/** The MCP SDK ended a request at its timeout; the app sent no answer. */
export function isRequestTimeout(error: unknown): boolean {
    return error instanceof McpError && error.code === ErrorCode.RequestTimeout;
}
```

  (`ErrorCode`, `McpError` from `@modelcontextprotocol/sdk/types.js`.)

### `context-operations.ts`

- [x] AUT-11: delete the local `WaitOptions` and `TestContext`; add
  `import type { TestContext, WaitOptions } from "./context.js";`.

### `context.ts`

- [x] Put the three members on separate lines and move the comment of `restartApp` above it (copy from the deleted
  declaration where it says more). Keep the `stepOf` comment on `_state`.

### `client.ts`, AUT-10

- [x] Delete `decodeLegacyProse`, `startsWithText` and the `classifyAttention` import.
- [x] `decode` ends with `return this.decodeStructured(blocks, meta, raw, request);`. Fix the doc comment of
  `decodeStructured` if it mentions the fallback.
- [x] `serverError`: `const code = errorCode;` (delete the `Error [<code>]:` regex and its comment).
- [x] `isNoItemError`: keep only the `No item <key> in "<path>".` test; drop "older builds" from the comment.
- [x] Add:

```ts
/** The runner reads the structured reply `_meta` of Persephone 5.0.25; an older app is refused. */
async assertSupportedApp(): Promise<void> {
    const reply = await this.rawCall("windows[0].name");
    if (readCallMeta(reply._meta).structured) return;
    const version = this.client?.getServerVersion()?.version ?? "older";
    throw new Error(`--attach needs Persephone 5.0.25 or newer; the running app is ${version}. Restart or update the app, then run again.`);
}
```

### `launcher.ts`

- [x] In the attach branch of `start()`, after `connect()` and before `verifyAttachedProfile`: call
  `assertSupportedApp()`; on a throw, `await this.client.close()` and rethrow.

### `attention-policy.ts`

- [x] Delete `classifyAttention`. Change the comment of `AttentionFacts` to name the structured items only.

### `browser-helpers.ts`

- [x] Delete `appSupportsTestRun`, `legacyAdoptedPageReset` and the `if (!await appSupportsTestRun…)` block in
  `releaseAdoptedPage`; drop the "An app that predates `testRunStatus`" sentence from its comment.
- [x] Delete `openCount`. In `sweepRendererDialogs` read the count directly:
  `await boundedCall(client, "menus.count", undefined, timeout, testWindow, true) !== 0` and
  `await boundedCall(client, "dialogs.count", …) === 0`. Both lines are already inside the `try` whose `catch`
  handles a failed read.
- [x] Fix the comment "older builds: a read of undefined" above `isNoItemError(error)`.

### Tests (`integration-test/tests/tools/test-runner/`)

`assertions.test.mjs`, new cases (all use the helper `thrown` that is already there):

- [x] `expect.rejects resolves with the error`: a `fn` that throws at once; an async one; a stand-in read of a
  member that does not exist; a stand-in method call that fails; `message` as string and as `RegExp`; `code` on a
  thrown `Object.assign(new Error("made-up"), { code: "E_MADE_UP" })`; the resolved value is the thrown object.
- [x] `expect.rejects fails on a value, a wrong message and a wrong code`, written with `rejects` around
  `rejects`: the message shows the returned value; a wrong message shows the real one and `error.cause` is the
  thrown object; a wrong code shows `Actual code`.
- [x] `expect.rejects refuses wrong arguments`: a promise, `ctx.app.pages`, `"text"` as options, an unknown key,
  an empty `message`, a numeric `code`.
- [x] `expect.rejects does not take a request timeout as the rejection`:

```js
const slow = () => ctx.call("script.execute", ["return await new Promise((resolve) => setTimeout(resolve, 3000));"], { timeout: 300 });
await ctx.expect.rejects(() => ctx.expect.rejects(slow), { message: "Request timed out" });
await ctx.expect.rejects(slow, { message: "Request timed out" });
```

- [x] `ctx.fixture("test-runner/unawaited.test.mjs")` (`integration-test/fixtures/test-runner/`): add
  `test("stray rejects", …)` that calls `ctx.expect.rejects(() => { throw new Error("made-up"); });` without
  `await`; add the name to the `stray` list.
- [x] `an adopted browser page is released at cleanup` (`requires: ["launch"]`, `runProduct`): the nested test does
  `ctx.openBrowser("about:blank")`, then `ctx.usePage({ url: "about:blank" })`; assert exit code 0 and a
  `test-run-released` event with `ok: true` in `tests.log`. No test covers `ctx.usePage` today. This is a guard for
  AUT-10; it also passes without the change.

`app-exit.test.mjs`:

- [x] In the nested test `kills the app`, wrap the kill:
  `await ctx.expect.rejects(() => ctx.script(…));`. The existing assertions then prove that an app exit is not
  accepted: the test must still fail with the crash text. Without the change it fails with another text.

Not tested: the refusal of an older app (`--attach` needs a running instance of the profile, and there is no older
app in the suite), and the environment stop (it needs a dialog in a second window).

### Documentation

No `.d.ts` file ships the test context. The types users have are the guide pages and the template.

- [x] `assets/guides/agents/web-app-tests/browser-models-and-playwright.md`, section "Matchers": a short part for
  `ctx.expect.rejects` (example with `message`, what it resolves to, "give `message` or `code`"). Say that an
  environment stop is never accepted, that an app exit or a request timeout is accepted only with a matching
  `message`, and that `.catch` on a stand-in is refused, so `rejects` is the way. Change the sentence "`toThrow` fails
  on an async function; catch the error around `await fn()`…" to point to `rejects`. Add `ctx.expect.rejects` to the
  "Await every host call" list.
- [x] `…/web-app-tests/index.md`: the `expect` bullet names `expect.rejects(fn, { message?, code? })`.
- [x] `…/web-app-tests/run-options.md`, the `--attach` bullet: needs Persephone 5.0.25 or newer.
- [x] `…/web-app-tests/attached-runs-and-results.md`: delete "(older apps log five actions)".
- [x] Do not add text to `call-boundary-and-examples.md`; it is at the page size limit.
- [x] `ASYNC_FUNCTION` in `expect.ts`: the advice becomes
  `await ctx.expect.rejects(fn);` (keep the first sentence, which `toThrow rejects an async function` matches).
- [x] `assets/test-suite-template/tests/smoke.test.mjs`, at the end of the test:

```js
await ctx.expect.rejects(
    () => site.click('role=button[name="No such button"]', { timeout: 500 }),
    { message: "Timed out after 500 ms" },
);
```

- [x] `assets/test-suite-template/AGENTS.md`, "Waiting and assertions": one bullet for `ctx.expect.rejects`.
- [x] `integration-test/README.md`, helper table:
  `` `expect(value)`, `expect.poll(fn)`, `expect.rejects(fn, { message, code })` ``.
- [x] `doc/standards/integration-tests.md`: in the paragraph about `_meta` (near the top) delete "and falls back to
  the agent-facing prose only for apps that do not send it", add that `--attach` needs 5.0.25; add
  "**Expected failures.**" with `ctx.expect.rejects` and its run-failure rule; add `expect.rejects` to the
  "Un-awaited work" list.
- [x] `doc/architecture/ui-test-runner.md`: after the `app-exit.ts` sentences, name the owners: `expect-rejects.ts`
  ("what counts as the expected failure").
- [x] `doc/architecture/key-files/test-host.md`: a row for `/src/test-host/expect-rejects.ts`.
- [x] `assets/guides/whats-new.md`, Version 5.0.26: under "New Features" one line for `ctx.expect.rejects` in
  web-app tests; under "Improvements" one line: `--attach` refuses an app older than 5.0.25.
- [x] `doc/tasks/backlog.md`: keep the entry "`ctx.waitFor` checks its deadline only between two reads" and add one
  sentence: "A cut at the deadline changes behavior for tests whose read is slower than the poll's timeout, so it
  needs a decision."

### Check

- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check`.
- [x] Run only: `npm run test:ui -- --area tools/test-runner --test "<name part>"` for each new or changed test.
- [x] Smoke: one short test with `--attach` against the dev app; run the template suite made with `--init` into a
  throwaway folder, then delete the folder.

## Concerns

All are decided; the user may change them.

1. `rejects` without `message` and `code` accepts any error, also a typo in `fn`. This keeps the simple copies
   replaceable. The JSDoc and the guide say to give one of them.
2. An environment stop and an ended lifetime are never accepted, so a test cannot assert them with `rejects`. No
   suite test needs that.
3. `--attach` to an app before 5.0.25 stops working.
4. US-2648 changes `integration-test/lib/client.mjs` to read `_meta`; this task does not touch that file. Both
   tasks edit `doc/standards/integration-tests.md`.

## Acceptance criteria

- [x] `ctx.expect.rejects` behaves as the table and the rules in "Decisions 1"; a missing `await` fails the test.
- [x] A failing assertion shows the result or the real error, redacted, and keeps the error as `cause`.
- [x] `TestContext` and `WaitOptions` are declared once.
- [x] No code in `src/test-host/` serves an app before 5.0.25; `--attach` to one says so and changes nothing.
- [x] Existing test files run unchanged.
- [x] The documentation list is done; typecheck, lint and `guides:check` pass; the new and changed tests pass.

## Files Changed

| File | Change |
|------|--------|
| `src/test-host/expect-rejects.ts` | New |
| `src/test-host/expect.ts` | Export two helpers; async `toThrow` advice |
| `src/test-host/poll-expect.ts` | `rejects` on `Expect`; generic `track` |
| `src/test-host/context-operations.ts` | Import the interface |
| `src/test-host/context.ts` | The one declaration |
| `src/test-host/client.ts` | `isRequestTimeout`, `assertSupportedApp`; delete old-app paths |
| `src/test-host/launcher.ts` | Refuse an older app on attach |
| `src/test-host/attention-policy.ts` | Delete `classifyAttention` |
| `src/test-host/browser-helpers.ts` | Delete old-app paths |
| `integration-test/tests/tools/test-runner/assertions.test.mjs` | New cases |
| `integration-test/tests/tools/test-runner/app-exit.test.mjs` | `rejects` around the kill |
| `integration-test/fixtures/test-runner/unawaited.test.mjs` | `stray rejects` |
| `assets/guides/agents/web-app-tests/{browser-models-and-playwright,index,run-options,attached-runs-and-results}.md` | Guide |
| `assets/test-suite-template/tests/smoke.test.mjs`, `AGENTS.md` | Example |
| `assets/guides/whats-new.md` | Two lines |
| `integration-test/README.md`, `doc/standards/integration-tests.md`, `doc/architecture/ui-test-runner.md`, `doc/architecture/key-files/test-host.md`, `doc/tasks/backlog.md` (one sentence) | Developer documents |

**No change needed:** `poll.ts`, `timeouts.ts`, `test-api.ts`, `scoped-phase.ts`, `test-attempt.ts`, `test-timeout.ts`, `app-proxy.ts`,
`app-exit.ts`, `test-window.ts`, `context-setup.ts`, `attached-session.ts`, `scripts/typecheck-strict.mjs`,
`src/shared/mcp-result-type.ts`, everything in `src/main/` and `src/renderer/`, `integration-test/lib/`, the
`captureError` copies (US-2651).

## Results (2026-12-25)

Each run: `npm run test:ui -- --area tools/test-runner --test "<name part>" --timeout-scale 2`, 0 skipped.

| Test | Unchanged source | After the change |
|------|------------------|------------------|
| `expect.rejects` (4 new tests) | 4 failed: `ctx.expect.rejects is not a function` | 4 passed |
| `a run fails tests that do not await a host call` | failed (the `stray rejects` row did not match) | passed |
| `a crash of the app fails the waiting call at once` | failed: `ctx.expect.rejects is not a function` | passed |
| `an adopted browser page is released at cleanup` (guard) | passed, as planned | passed |
| `toThrow rejects an async function` (its advice text changed) | not run | passed |

- `npm run typecheck`, `npm run lint` (no warnings) and `npm run guides:check` pass.
- Smoke: the template suite made with `--init` passed (1 test) in an owned app; its folder was deleted. A one-test
  `--attach --profile dev` run against the dev app passed. The template run printed one main-process line,
  `Error occurred in handler for 'browser:cdp-send': Error: WebContents not found or destroyed`; the cause was not
  checked.
- Not tested: the refusal of an app before 5.0.25, and an environment stop inside `rejects`.
- Differences from the plan: `context.ts` already had the three members on separate lines, so only the `_state`
  comment was added there; `context-operations.ts` imports only `TestContext` (`WaitOptions` is not named there),
  and imports that became unused were removed.
