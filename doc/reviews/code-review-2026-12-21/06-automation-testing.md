> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 06 Automation and testing

> Finding ids `AUT-*` here are new. They are not the `AUT-*` ids of the 2026-12 review (area 05 there).

## Summary

**Verdict: Mixed.** The structure is good. The 2026-12 targets landed: one page-side target selection (`selectTargets`),
one input-state owner (`InputRouteState`), one timeout table, one call policy, `RunSession` / `RunPlan` / `ScopedPhase`
in the test host, and one parser table in `test-mode/arguments.ts`. A fresh agent can find the owner of most behaviors
from `key-files.md`. The remaining problems are correctness problems, mostly at the edges between the modules.

Good and worth keeping as is: `automation-timeouts.ts`, `url-pattern.ts`, `input-route-state.ts`, `lost-click.ts`,
`test-host-protocol.ts`, `run-summary.ts`, `poll.ts`, the bounded `TestLauncher.stop()`, and the push-blocking Git
config in `integration-test/run.mjs`. The suite tests look sound: a syntax scan of all 657 found no un-awaited
assertion, no early `return`, and 12 tests with no direct assertion (they rely on `waitFor` or a shared body).

The three biggest problems:

1. **The test runner can report green without checking.** `expect()` accepts an un-awaited promise, negated matchers
   pass on `undefined`, a file that fails to import disappears under `--grep`, and an aborted run empties the rerun list
   (AUT-B2, AUT-B3, AUT-B4).
2. **Attached CDP child sessions have three owners that detach each other** (snapshot, response waits, board frames).
   Nobody listens for the detach, so waits and page events go silently deaf (AUT-B5, AUT-B6, AUT-1).
3. **Agent input is sometimes accepted and done wrongly without an error**: `ctrl+a` types "a", a drag starts from a
   stale point, `check()` does not wait, held keys do not reach the mouse (AUT-B7 to AUT-B10).

## Coverage

- **Read in full:** `src/main/cdp-service.ts`, all of `src/main/cdp/`, `cdp-network-response-bodies.ts`,
  `cdp-key-input.ts`, `browser-dom-snapshot.ts`; all of `src/renderer/automation/`; all of `src/test-host/`;
  `src/ipc/test-host-protocol.ts`; the shared automation files; `integration-test/run.mjs`, `test-setup.mjs`, and `lib/`
  except the second half of `http-fixtures.mjs`; `scripts/dev.mjs`, `build-prod.mjs`, `typecheck-strict.mjs`,
  `fetch-git.mjs`, `vmp-sign.mjs`, and the small check and build scripts.
- **Skimmed:** `src/main/test-mode/` (`desktop-placement.ts`, `certificates.ts`, `git-config.ts`, `local-app-data.ts`
  and `published-boards-catalog.ts` not opened), `api-wrapper/browser/*`, `BrowserEditorFacade.ts`,
  `BrowserTargetModel.ts`, `BoardTargetModel.ts`, `call.mjs`, `describe-tables-check.mjs` (first half),
  `build-board-lib.mjs` (first third).
- **Integration tests:** scanned all 148 files with a syntax script (missing checks, un-awaited calls, swallowed
  asserts, conditional asserts, repeated helper names) and read parts of about 25. The rest was not read.
- **Not opened:** `scripts/linux-vm/`, the `*-check-entry.ts` files.
- Nothing was run. Where a finding depends on Chromium behavior, it says so.

## Bugs

### AUT-B1: A dialog the user answered blocks all later automation on that tab
- **Severity:** High   - **Status:** CONFIRMED (code path); the CDP error itself is known protocol behavior, not run
  here
- **Where:** `src/main/cdp/cdp-page-events.ts:93-109`, `:262-268`; `src/main/browser/page-dialog-guard.ts:66-94`
- **Trigger -> result:** An agent touches a browser tab. Later, more than 2 s after its last call, the page shows
  `alert()` or `confirm()` and the user answers the native box. (The same happens for a second dialog, which the guard
  answers itself.) From then on every active automation call on the tab fails with Chromium's "No dialog is showing".
  `handleDialog()` and `dialogs({ policy })` fail the same way. Only a new tab helps.
- **Why it happens:** `Page.javascriptDialogOpening` always stores a `pending` record. Outside the automation window the
  handler returns and leaves the record. No code handles `Page.javascriptDialogClosed` (no match in `src/`).
  `automationBegin` finds the old record and sends `Page.handleJavaScriptDialog`. The rejection escapes before the
  operation starts. Under `"manual"` it reports "dialog is open" forever. The app never detaches the debugger
  (`CdpSession.detach` has no caller), so the state lives until the tab closes. `browser-automation.md` documents this
  exact flow as supported ("Dialogs opened while the agent is idle remain user-controlled").
- **Fix:** On `Page.javascriptDialogClosed`, set the pending record to `accepted` / `dismissed` from `params.result`.
  Also clear pending records when the main frame navigates. In `sendDialogCommand`, treat "no dialog" as already closed.

### AUT-B2: Wrong assertions pass: un-awaited promises and negated matchers on the wrong type
- **Severity:** High (false green in a test runner)   - **Status:** CONFIRMED
- **Where:** `src/test-host/expect.ts:81-116` (`evaluate`), `:171` (`assertSafe`); `src/test-host/app-proxy.ts:99`
- **Trigger -> result:**
  - `ctx.expect(site.isVisible("#error")).toBeTruthy()` with a forgotten `await` always passes. `toBeDefined()` and
    `.not.toBeNull()` do too.
  - `ctx.expect(value).not.toContain("secret")`, `.not.toMatch(/error/)`, `.not.toBeGreaterThan(5)` and
    `.not.toHaveLength(0)` pass when `value` is `undefined` or `null`.
  - `ctx.expect(async () => { ... }).not.toThrow()` always passes.
  - `ctx.expect.poll(...).toBe(x)` without `await` lets the test pass; the late rejection never reaches the result.
- **Why it happens:** A stand-in method call returns a real Promise, but `assertSafe` rejects only stand-in functions
  (`isAppStandIn`). The type check is part of the positive result (`typeof value === "number" && value > expected`), and
  `negated ? !passed : passed` turns "wrong type" into "passed". Nothing counts host operations still running when the
  test body returns.
- **Fix:** Reject thenables in `assertSafe` ("await the value first"). Validate the received type before evaluating and
  throw for a wrong type in both directions, as Jest does; in `expect.poll` treat it as "not yet". Let `TestLifetime`
  track started calls and polls, and fail a body that returns while one is unsettled.

### AUT-B3: A test file that fails to import can disappear, and an empty selection exits 0
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/test-host/runner.ts:51-53`, `src/test-host/run-plan.ts:13-26`, `src/test-host/results.ts:63-84`,
  `src/test-host/run-summary.ts:32`
- **Trigger -> result:** A file with an import error becomes one pseudo-test named `<module import>`.
  - With `--grep login` the name does not match, so the broken file is dropped without a word and the run exits 0.
  - If any other file has `test.only`, the import failure is dropped too.
  - `--rerun-failed` after the import error is fixed: the saved name `<module import>` no longer exists, so it is
    reported as stale, no test runs, the exit code is 0, and `last-failed.json` is written empty.
  - A `--grep` with a typing error launches the app, runs nothing, and exits 0.
- **Why it happens:** `RunPlan.build` applies name filters to the pseudo-test. `selectForRerun` expands `<beforeAll>`
  and `<afterAll>` to the whole file, but not `<module import>`. `exitCode` looks only at failing results.
- **Fix:** Make import failure a field of `DiscoveredFile`; `RunPlan` always keeps such a file. Expand `<module import>`
  like the hook names. Fail with a clear message when a filter selects zero tests.

### AUT-B4: An aborted run loses its unreached tests and overwrites the rerun list
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/test-host/runner.ts:107-127`, `src/test-host/results.ts:96` and `:137`,
  `src/test-host/test-file-run.ts:118-121`, `:129-132`
- **Trigger -> result:**
  - `--rerun-failed`, and the app does not start (port busy, slow machine): `last-failed.json` is rewritten with an
    empty list. The next `--rerun-failed` runs nothing and exits 0.
  - The MCP connection fails between two files: the remaining tests are in no report and not in `last-failed.json`.
  - An environment stop raised in `afterAll` or in file cleanup does the same; the other stop points call
    `markRemaining`.
- **Why it happens:** `last-failed.json` is built only from collected results. A setup failure adds none, and two of the
  stop branches skip `markRemaining`.
- **Fix:** In `runner.ts`, after any abort, add `plan.unreached(0, results)` as `not-run` in one place and delete the
  per-branch calls. Write `not-run` tests to `last-failed.json` for a setup failure as well. When no plan exists yet,
  keep the old file. (`--rerun-failed` in `integration-test/run.mjs` is safe: it marks missing tests failed.)

### AUT-B5: A snapshot makes response waits and board events go deaf
- **Severity:** Medium   - **Status:** CONFIRMED (traced; relies on `Target.detachFromTarget { targetId }` detaching the
  one attached session, which is what the snapshot code uses it for; not run)
- **Where:** `src/renderer/automation/snapshot.ts:275-276`, `src/main/cdp/cdp-network-collector.ts:124-136`,
  `src/main/cdp/CdpTarget.ts:76-83`, `src/main/cdp-service.ts:47`
- **Trigger -> result:**
  - Page with a cross-site iframe (a payment form): `waitForResponse` for an iframe request, then `snapshot()`, then
    `waitForResponse` again. The second wait times out although the response arrives.
  - Board open and driven by an agent, then `window.screen.snapshot()`, then the board logs an error:
    `board.editor.consoleMessages()` returns the old list without it.
- **Why it happens:** The snapshot detaches the frame target by target id, which removes the session another feature
  attached. `ownedFrameSessions` still returns that session id. `enableDomain("Network", oldId)` returns at once because
  `enabledDomains` still lists it, so the `catch -> forgetOwnedFrameSession` recovery never runs. For a board,
  `registration.sessionId` stays set and `enableDomain("Page")` is skipped for the same reason. If two sessions are
  attached, Chromium refuses the detach, the error is swallowed, and every snapshot adds one more session.
- **Fix:** AUT-1. Smallest fix: on `Target.detachedFromTarget`, `CdpTarget` drops the domains of that session, and the
  collector and the board registration drop their cached id.

### AUT-B6: Any failed CDP command on a board replaces its session and resets dialog policy and page events
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/cdp-service.ts:214-222`, `src/main/cdp/cdp-page-events.ts:27`, `:84-88`
- **Trigger -> result:** On a board, an agent sets `dialogs({ policy: "accept" })` and later uses a stale ref.
  `DOM.resolveNode` fails, which is normal. After it the policy is `dismiss` again, and handled-dialog history is gone.
  The old session stays attached, so each such error leaks one session and one subscription.
- **Why it happens:** `boardSend` treats every command error as a possibly stale session. It clears `sessionId` and
  calls `Target.attachToTarget`, which returns a new id each time, so `freshSessionId === sid` is never true and the
  command always runs twice. Page-event state, policy included, is keyed by `key + sessionId`. A board reload also loses
  the policy.
- **Fix:** Retry only when the error says the session is gone. Keep `policy` per registration key and only the event
  buffers per session. Detach the old session when it is replaced.

### AUT-B7: `pressKey` silently does something else for an unknown modifier or key
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/automation/input.ts:251-255`, `:113-115`, `:178-198`
- **Trigger -> result:**
  - `pressKey("ctrl+a")` or Playwright's `pressKey("ControlOrMeta+a")` drops the modifier and types "a" into the field.
  - `pressKey("Entr")`, `pressKey("?")` or `pressKey("!")` sends an event with key code 0 and no text: nothing happens,
    and no error is raised.
  - `pressKey("Shift+1")` inserts "1", not "!".
  - `pressKey("+")` and `pressKey("Control++")` throw "A key is required."
- **Why it happens:** Unknown modifier names are filtered out. `resolveKeyDefinition` invents a definition for an
  unknown key. Only letters have a shifted form. `split("+")` cannot hold the plus key.
- **Fix:** One `parseKeyChord(text)` in `input.ts` for the trusted and synthetic paths: case-insensitive modifier
  aliases including `ControlOrMeta`, a plus key, shifted characters in the key table, and an error that names an unknown
  key.

### AUT-B8: A drag uses a source point from before the page scrolled to the target
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/automation/mouse.ts:173-193`, `src/renderer/automation/locator.ts:115-119`
- **Trigger -> result:** `drag("#card", "#column-3")` where the target is not fully visible: resolving the target
  scrolls the page or a container, the source moves, and the press lands on whatever is now at the old point. The call
  reports success.
- **Why it happens:** `from` is resolved first, then the target is resolved with `scrollIntoView`. `from` is never
  checked again. `clickElement` has a recheck; the drag does not.
- **Fix:** Re-resolve the source after the target and compare. If they cannot be visible together, press first and
  resolve the target after the press.

### AUT-B9: `check()` / `uncheck()` do not wait for the element, and take 5 s for a styled checkbox
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/automation/mouse.ts:126-154`
- **Trigger -> result:**
  - `check("#terms")` right after a navigation fails at once with "Element not found or not visible", while `click()` on
    the same element would wait up to 5 s. The `timeout` option has no effect here.
  - A hidden `<input type="checkbox">` with a visible label (the usual custom checkbox) first spends the whole action
    timeout in `clickElement`, then clicks the label. A `fillForm` with six of them passes the 30 s bridge limit.
- **Why it happens:** The first read is a plain `runOnLocator`, outside the `resolveActionablePoint` retry loop. The
  label is only tried after "not visible" has timed out.
- **Fix:** Wait for the element with the action timeout. When the control is hidden and has a visible label, target the
  label from the start, through the same actionability loop.

### AUT-B10: Keys held with `keyDown` do not apply to mouse actions
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/automation/pointer-actions.ts:205-215`, `src/renderer/automation/mouse.ts:41`
- **Trigger -> result:** `keyDown("Control")`, `click(row1)`, `click(row2)`, `keyUp("Control")` sends plain clicks
  (`event.ctrlKey` is false), so a multi-select ends with one row. The member help offers `keyDown` "for modifier
  sequences".
- **Why it happens:** Mouse events take modifiers only from `options.modifiers`. `inputRouteState` knows the held keys,
  but `dispatchMouseEvent` does not ask it.
- **Fix:** In `dispatchMouseEvent`, OR the held modifier mask into `modifiers`. `InputRouteState` should own the mask.

### AUT-B11: `waitFor` and actions with `role=` stop with an error while the page re-renders or navigates
- **Severity:** Medium   - **Status:** PLAUSIBLE. The missing retry is certain; how often the gap is hit is not
  measured.
- **Where:** `src/renderer/automation/queries.ts:151-177`, `src/renderer/automation/selector-execution.ts:85-115`,
  `src/renderer/automation/locator.ts:234-243`
- **Trigger -> result:** `waitFor({ selector: 'role=button[name="Save"]' })` while a list re-renders: a node returned by
  `queryAXTree` is removed before `DOM.resolveNode`, and the wait ends with "No node with given id found" instead of
  polling again. A navigation during a poll does the same with a context-loss error.
- **Why it happens:** The poll loop has no `catch`. `resolveActionablePoint` retries a lost node only for `ref`
  locators.
- **Fix:** Skip nodes that no longer resolve. In both loops treat a lost node and `isAutomationContextLoss` as "not yet"
  until the deadline, and name the last reason in the timeout text.

### AUT-B12: A one-time delayed route reaches the real server
- **Severity:** Medium   - **Status:** PLAUSIBLE. Not established by a run: that Chromium continues paused requests when
  `Fetch.disable` arrives.
- **Where:** `src/main/cdp/cdp-request-routes.ts:188-203`, `:146-153`
- **Trigger -> result:** `route(url, { status: 500, delayMs: 1000 }, { times: 1 })` as the only route: the request goes
  to the network instead of getting the mocked 500, and a test with a mocked write can change real data.
- **Why it happens:** The route is removed from `routesByKey` when it matches, and `refreshPatterns` then sends
  `Fetch.disable` while the request is still paused in its delay. The later `Fetch.fulfillRequest` fails and is
  swallowed. Without a delay the fulfil command is sent first, so the order is safe.
- **Fix:** Do not disable Fetch while `state.paused` is not empty; run the refresh again when the last paused request
  ends.

### AUT-B13: Response bodies of cross-site iframes are never returned
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/cdp/cdp-network-collector.ts:33-41`
- **Trigger -> result:** `networkRequests({ includeBodies: true })` leaves out bodies for iframe requests, although
  `cdp-waits.ts:134` adds the iframe session to the collector for this purpose.
- **Why it happens:** The record is created without `sessionId`; the later lookup compares
  `item.sessionId === sessionId`.
- **Fix:** Store `sessionId` in the record.

### AUT-B14: `waitForURL` returns before the page has loaded
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/cdp/cdp-waits.ts:302-307`
- **Trigger -> result:** `click("#login")`, then `waitForURL(home)`: if the URL has already committed when the wait is
  armed, the call returns at once with `status: null`, also with `waitUntil: "networkidle"`. The guide promises `load`
  by default.
- **Fix:** When the URL already matches, mark the wait committed and let `maybeFinish` apply `waitUntil`. `loaded` is
  already known from the replayed lifecycle events.

### AUT-B15: The snapshot help says field values are never shown, but they are
- **Severity:** Medium (privacy expectation)   - **Status:** CONFIRMED
- **Where:** `src/renderer/scripting/ai-vision/browser-automation-members.ts:55-56`;
  `src/renderer/automation/snapshot.ts:449-450`
- **Trigger -> result:** An agent that must not read form data takes a snapshot because its summary says "never shows
  field values". The output contains `textbox "Name" [ref=e12]: "typed value"`.
- **Why it happens:** `formatNode` prints the AX node value on purpose (EPIC-117); the text came later (US-2282).
- **Fix:** Decide which one is right. Recommended: correct the text and add an option to leave values out.

### AUT-B16: A short clipboard text corrupts the run reports
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/test-host/storage-state-redaction.ts:27-31`, `:43-50`; `src/test-host/results.ts:97`
- **Trigger -> result:** A test calls `clipboard.writeText("a")`, or the page copies "1". Every later "a" in
  `report.json`, `report.md`, `tests.log` and the JSON Lines stream becomes `[redacted]`: file paths, test names and
  even `status: "p[redacted]ssed"`. The JSON Lines reporter then drops events with an unknown status.
- **Why it happens:** `registerClipboard` accepts any non-empty string, unlike storage values (at least 8 characters),
  and `redact` rewrites every string of a result.
- **Fix:** Use the same minimum length. Redact only free-text fields (`error`, `step`, `reason`, `args`, `message`).

### AUT-B17: A second `npm start`, or `build-prod`, destroys the running dev build
- **Severity:** Medium (developer flow)   - **Status:** CONFIRMED
- **Where:** `scripts/dev.mjs:295-306`, `scripts/build-prod.mjs:57-73`
- **Trigger -> result:** `npm start` while another one runs deletes `.vite/build`, then fails on the port
  (`strictPort`). The running app has lost its files. `npm run build-prod` replaces the dev bundle the same way.
- **Why it happens:** The cleanup runs before the port check. The guard exists only in the test wrapper
  (`integration-test/lib/launcher.mjs:130-135`).
- **Fix:** Move `assertProductionBuildAllowed` to a shared script module and call it first in both scripts.

### AUT-B18: Hook and file-cleanup failures are missing from the suite report
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `integration-test/lib/aggregate-report.mjs:16-18`, `integration-test/run.mjs:431`
- **Trigger -> result:** A module whose only failure is `<afterAll>` (a page that could not be closed) ends with
  "Product runner exited with code 1 without reporting a failure". If another test failed too, the cleanup failure is
  not shown at all.
- **Fix:** Keep results whose name starts with `<` as module-level failures.

### AUT-B19: Two quick main-process rebuilds can start two dev apps
- **Severity:** Low   - **Status:** PLAUSIBLE. It needs the old app to take longer than 150 ms to exit.
- **Where:** `scripts/dev.mjs:211-223`
- **Trigger -> result:** A second restart while the first waits for `close` adds a second `close` listener. Both call
  `startElectron`. The extra instance hands over to the first and exits, and its handler then shuts the dev server down.
- **Fix:** Return early when `restarting` is already true.

## Refactorings

### AUT-1: One owner for attached CDP child sessions
- **Priority:** P1   - **Effort:** M
- **Where:** `src/main/cdp-service.ts:43-70` (board frame), `src/main/cdp/cdp-network-collector.ts:86-140` (wait
  sessions), `src/renderer/automation/snapshot.ts:203-282` (snapshot, from the renderer)
- **Problem:** Three places find frame targets, attach to them, cache or drop the session, and walk the parent chain
  with the same "never walk through a webview" rule. Each ignores the others. This is the root of AUT-B5 and half of
  AUT-B6.
- **Refactor:** `CdpTarget` owns child sessions: `childSession(targetId)` attaches once and shares the result, and
  `Target.detachedFromTarget` clears the session, its enabled domains, and notifies subscribers. Add
  `ownedFrameTargets(rootSessionId)` with the one ownership walk, and one IPC method the snapshot calls instead of raw
  `Target.*` commands. `resolveBoardSession` only chooses the target by nonce.
- **Payoff:** Removes the "deaf session" bug class and the per-snapshot session leak; one place to read about iframes.
- **Risk / contracts:** `f1-e12` refs need a stable session per frame (better than today). The 1.5 s limit for a blocked
  iframe must stay. Board frames must still match by the `?v=` nonce.

### AUT-2: One result ledger for a test run
- **Priority:** P2   - **Effort:** S
- **Where:** `src/test-host/runner.ts:65-134`, `test-file-run.ts`, `results.ts`, `json-lines-reporter.ts:29-37`
- **Problem:** `results` is a bare array pushed to from nine places. "Not reached" is computed three times:
  `markRemaining`, `completeUnreached`, and `integration-test/lib/aggregate-report.mjs:38-48`. That is why AUT-B3 and
  AUT-B4 exist.
- **Refactor:** A `RunLedger` with `add(result)`, `stop(reason)` and `finish()`. It holds the plan, writes the
  `test-outcome` event, fills in every unreached test exactly once, and gives totals, exit code and rerun list.
  Reporters read from it.
- **Payoff:** Every abort path gives a full report. The suite wrapper can drop its own gap filling.
- **Risk / contracts:** `report.json`, `last-failed.json` version 1 and the JSON Lines events are public formats; keep
  them.

### AUT-3: Take the runner's request deadline from the call policy
- **Priority:** P2   - **Effort:** S
- **Where:** `src/test-host/context-operations.ts:83`, `:117`; `src/shared/ai-vision-call-policy.ts:237`
- **Problem:** The app knows from `classifyCall(path, args)` how long a wait may take. The test host already imports
  that module, but uses a fixed 30 s. `site.waitFor({ selector, timeout: 40_000 })` therefore fails with an MCP timeout
  unless the author repeats the number with `.withOptions({ timeout: 45_000 })`. The guide needs a section to explain
  it.
- **Refactor:** Default the timeout to the larger of `timeouts.request` and `classifyCall(...).bridgeTimeoutMs` plus
  slack.
- **Payoff:** One less trap for test authors, one less paragraph in the guide, and the wait's own error text is shown.
- **Risk / contracts:** An explicit `timeout` option must still win.

### AUT-4: Put CDP waits on `PendingRequests` and give the navigation wait a class
- **Priority:** P2   - **Effort:** M
- **Where:** `src/main/cdp/cdp-waits.ts` (117- and 166-line functions), `cdp-drag-intercept.ts`; compare
  `src/main/download-capture.ts:49`, which already uses `PendingRequests`
- **Problem:** Three hand-made token maps with their own timer, settle and cancel code (guardrail 1). The navigation
  rules (12 local variables changed by one event handler) are hard to check; AUT-B14 is one result. A wait that fails
  while arming also leaves an unobserved rejection (`:298-300`), which the response wait handles and the navigation wait
  does not.
- **Refactor:** `PendingRequests` for token, timeout and cancel. A `NavigationProgress` class takes CDP events and
  answers `satisfies(waitUntil)`. `cdp-waits.ts` keeps arming and cancellation by key or webContents.
- **Payoff:** The waiting rules can be read without the plumbing; the two known timeout notes in the backlog get one
  place.
- **Risk / contracts:** Error texts are agent-facing. The subscription must stay synchronous before the first await.

### AUT-5: One action pipeline for "wait, act, confirm"
- **Priority:** P2   - **Effort:** M
- **Where:** `src/renderer/automation/mouse.ts`, `forms.ts`, `focus.ts`, `page-state.ts:49-77`
- **Problem:** Each action decides itself whether it waits (`check` and element screenshots do not), rechecks the target
  (only `click` does) or uses the label. AUT-B8 and AUT-B9 come from this. The split between `mouse.ts` and
  `pointer-actions.ts` also follows no rule: `mouse.ts` re-exports half of the other file.
- **Refactor:** `actOn(target, locator, options, step)` resolves, retries transient errors in one classified place
  (`isTransientLocatorError`, which also fixes AUT-B11), and rechecks the point before input. Click, check, drag and
  element screenshots use it. Put `mouseDown/Move/Up/wheel` and `dispatchMouseEvent` in one file and drag in its own.
- **Payoff:** Every action waits the same way, so the help text is true for all of them.
- **Risk / contracts:** "Ambiguous selector" and "Timed out after ..." texts; the `click-not-dispatched` code.

### AUT-6: Shared test helpers, and the matcher that is missing
- **Priority:** P2   - **Effort:** M
- **Where:** `integration-test/tests/**`
- **Problem:** The same helper is written again in many files:

  | Helper | Copies | Difference |
  |---|---|---|
  | `closePage` | 11 (140 call sites) | dialog handling, save first, swallow errors or not |
  | `treePageIds` / `pageIdsForProvider` + `openTree*` | 5 + 7, all in `boards/trees/` | only the default type and "new page" rule |
  | `waitForDom` | 4 in `published-boards/` | none (identical) |
  | `selectBoardSettings` + `closeNewSettingsPages` | 4 + 3 | none that matters |
  | `waitForModel`, `removeFixtureTrust`, `removeFixtureDirectory`, `openHub` | 4 each | small |
  | `captureError`, `readPngSummary`, `waitDialog`, `cancelPendingDialog`, `bestEffort` | 3 each | small |

  Most `closePage` calls in `finally` are not needed: the product host closes every page a test opened and answers
  "Don't Save" (`browser-helpers.ts:316-327`). There is no matcher for a rejected call, so tests use
  `let error; try ... catch` (19 places) or `captureError`.
- **Refactor:** `boards/trees/helpers.mjs` for the tree helpers; `waitForDom`, `waitForModel` and the settings helpers
  in `published-boards/helpers.mjs`; dialog helpers in `helpers/shell-helpers.mjs`. Add
  `await ctx.expect.rejects(fn, { code, message })` to the product runner. Remove page closing from `finally` unless the
  test checks closing.
- **Payoff:** A new test is shorter, and a changed dialog flow is fixed once.
- **Risk / contracts:** Do it module by module; keep closes that the next step of the same test depends on.

### AUT-7: Remove the second runner in `integration-test/lib`
- **Priority:** P2   - **Effort:** S
- **Where:** `integration-test/lib/report.mjs`, `launcher.mjs:210-336`, `client.mjs`, `run.mjs:460-473`
- **Problem:** The suite moved to the product runner, but the old one stayed. `report.mjs` `captureFailure` and
  `writeReports` have no caller (only `saveScreenshot` is used). `launcher` `restart`, `reconnect` and
  `launchSecondInstance` have none. The `--keep-open` branch in `run.mjs:463-470` cannot run, because `launcher` is set
  only for `--open` and the two are exclusive. `client.mjs` keeps its own prose decoder (known, in the backlog) and
  still treats a body that starts with "Error: " as a failure, which the product client stopped doing.
- **Refactor:** Delete the dead parts. Reduce `client.mjs` to connect plus `call`, reading `_meta` like the product
  client.
- **Payoff:** About 200 lines less, and a fresh agent no longer reads the wrong launcher.
- **Risk / contracts:** `npm run test:ui:call` output must not change.

### AUT-8: One bundle table and one TypeScript entry runner for `scripts/`
- **Priority:** P2   - **Effort:** S
- **Where:** `scripts/dev.mjs:36-172`, `:320-337`; `scripts/build-prod.mjs`; `i18n-check.mjs`, `i18n-export.mjs`,
  `guides-check.mjs`
- **Problem:** The ten bundles are described twice, with the same long comments. A new host must be added to both files,
  and to the `rmSync` list in `dev.mjs`. The header of `build-prod.mjs` already misses three of the hosts. The three
  check scripts are the same 25 lines with another entry name.
- **Refactor:** `scripts/lib/bundles.mjs`: rows of `{ name, input, format, outDir, externals, restartOnChange }` plus
  one `toViteConfig(row, mode)`. `scripts/lib/run-ts-entry.mjs` for the checks. The dev-build guard of AUT-B17 goes
  there too.
- **Payoff:** A new process bundle is one row; dev and production cannot drift.
- **Risk / contracts:** Check the packaged app once; `search-worker` and the shims have strict external rules.

### AUT-9: One document for the UI tests, and remove a wrong comment
- **Priority:** P2   - **Effort:** S
- **Where:** `integration-test/README.md` (14 KB), `doc/standards/integration-tests.md` (39 KB),
  `.claude/skills/ui-tests/SKILL.md` (13 KB)
- **Problem:** Three texts repeat the sandbox, fake media, folder list and published-board rules. A fresh agent reads 66
  KB before the first test, and there is no short "write your first test" page. Also, 23 test files carry the comment
  "ctx.call remains because the app stand-in cannot pass call options such as dialog or maxLength" (152 times). It is no
  longer true (`withOptions` exists) and teaches the longer form.
- **Refactor:** Standards file: contract only. README: one page with a sample test, the helper list and the run
  commands. Skill: steps plus links. Delete the comment with one mechanical edit.
- **Payoff:** Much less to read, and one place to update.
- **Risk / contracts:** None in code.

### AUT-10: Drop the paths for older apps from the test host
- **Priority:** P3   - **Effort:** S
- **Where:** `src/test-host/client.ts:144-186`, `attention-policy.ts:60-67`, `browser-helpers.ts` (`appSupportsTestRun`,
  `legacyAdoptedPageReset`, `openCount`)
- **Problem:** About 150 lines serve a newer runner attached to an older app. The runner ships inside the app, so this
  happens only from a developer checkout. Nobody tests it, and it is already wrong: `legacyAdoptedPageReset` reads
  `clearInitScripts` without an argument list, so it gets the method description and clears nothing.
- **Refactor:** Check the app version once on attach and refuse an app without `persephone/blocks`. Delete the
  fallbacks.
- **Payoff:** One reply decoder, and shorter cleanup code.
- **Risk / contracts:** Attaching a new checkout to an old install stops working; say so in the error.

### AUT-11: Small structure fixes in the test host
- **Priority:** P3   - **Effort:** S
- **Where:** `src/test-host/context.ts` and `context-operations.ts:19-41`; `scripts/typecheck-strict.mjs:7-15`
- **Problem:** `TestContext` and `WaitOptions` are declared twice, with different comments, and `context.ts` only
  re-exports the function. A new context member must be added in both. `src/test-host` has one strict-null error, and
  `src/main/cdp` and `src/main/test-mode` have none, but none of them is in the strict list.
- **Refactor:** Keep the interface in `context.ts` and import it. Fix `failure-bundle.ts:140` and add the three folders.
- **Payoff:** One contract for test authors; the null checks stay clean for free.
- **Risk / contracts:** None.

## Small items

- `src/renderer/automation/input.ts:304-317` (via `keyboard.ts:49`, `:56`): `keyDown` and `keyUp` with `synthetic: true`
  each send a full keydown + keypress + keyup.
- `forms.ts:65-75`: `type()` into a `readonly` input reports success and changes nothing; check `readOnly`.
- `locator.ts:239-257`: an action on a stale `ref` retries for the full 5 s, then hides "Re-take the snapshot" behind
  "Element is detached". A stale ref cannot come back; fail at once.
- `wheel()` / `mouseUp()` without a target use "the last pointer point", but `click()` and `hover()` do not record it.
- `cdp-request-routes.ts:64-66`: if `Fetch.enable` fails, `route()` throws but the route stays registered.
- Dead code: `CdpSession.detach` with the `cdpDetach` channel and handler; `formatAccessibilityTree`; `requiresClick` in
  `lost-click.ts:90` (always true); the no-op `if (webview)` in `BrowserTargetModel.ts:74`.
- Orphan comments above nothing: `navigation.ts:35`, `:95`, `forms.ts:162`, `:247`; `ref.ts:140` names
  `fillInput in input.ts` (it is in `synthetic.ts`).
- `cdp-network-response-bodies.ts:77` and `browser-test-run-release.ts:24` have their own `isRecord`; use
  `isPlainRecord`.
- `cdp-service.ts:247` and `cdp-page-events.ts:245` validate the dialog policy twice.
- Two `isRecord`-like exports in `src/shared/utils.ts` differ only for arrays; the names do not say so.
- `scripts/vmp-sign.mjs:55-63`: the EVS password is put in the command line, so a failing `execSync` prints it. Pass it
  in `env` or use `execFileSync` and mask the error.
- `integration-test/run.mjs:220-229`: the lock file holds a PID, but a stale lock still needs a manual delete; reuse
  `pidIsAlive`.
- Weak tests: `core/settings/settings.test.mjs` ("rejects or normalizes") and `editors/svg/svg.test.mjs` ("Open in
  Drawing follows the available image editor") accept either of two behaviors, so they cannot catch a change between
  them.
- `integration-test/lib/context.mjs`: `test()` refuses `timeout`, although the README says a descriptor can set its own.
- Known and still open in the backlog, not repeated here: `NaN` timeouts, the `waitForResponse` error text, unscaled
  `ctx.openBrowser({ timeout })`, `frameSessionMaps` never cleaned.
