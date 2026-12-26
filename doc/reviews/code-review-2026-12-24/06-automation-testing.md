> Part of the code review of 2026-12-24 (second round). Reviewed at commit `a1e2d0b09`; line numbers drift, so search by
> symbol when they no longer match.

# 06 Automation and testing

## Summary

**Verdict: Good.** Clearly better than the first round (Mixed). All 19 bugs of that round are fixed in the source, and
the fixes went to owners, not to call sites:

- `ChildSessions` is the only code that attaches to a frame, and everybody learns when a session ends.
- `actOn` is a short, readable "wait, move, recheck, act" pipeline.
- `parseKeyChord` is the one key parser and refuses what it does not know.
- `TestLifetime.track` finds a host call that was not awaited; `RunPlan.markNotRun` fills every gap in one place.
- `docs-check` and `import-cycles-check` are small, readable, and fail when their own scan looks broken.

The new tests are honest. Of the 49 files I read, almost all act through the screen or the keyboard, read the file on
disk, wait for a condition, and say in a comment when a test is only a guard. I found one that a later change made too
weak, not a pattern.

No High finding is left here. The three biggest problems:

1. **The suite takes 88 minutes and most of that can go** (AUT2-1). Four Git-catalog modules are 43 % of the test time,
   and starting the app 121 times is 17 minutes. Nothing runs in parallel.
2. **Tests read the user's real clipboard into log files, and lose an image that was on it** (AUT2-B4).
3. **Some input and waits still fail without saying the right thing**: Ctrl chords for a cross-site iframe go to the
   main frame, `type()` into a read-only field reports success, `waitForNavigation` can miss the page that is loading,
   and an app crash in a test run is reported as a 30 s timeout (AUT2-B1, B2, B3, B5).

## Coverage

- **Read in full:** all of `src/main/cdp/`, `src/renderer/automation/`, `src/test-host/` (without `url-redaction.ts`,
  `source-location.ts`, `step-format.ts`, `model-call-options.ts`, `desktop-requirement.ts`), all of
  `src/main/test-mode/`, `test-host-protocol.ts`, `runner-channels.ts`, the shared automation files,
  `BrowserEditorFacade.ts`, `api-wrapper/browser/` (definitions file skimmed), `integration-test/run.mjs`, `call.mjs`,
  `test-setup.mjs`, `lib/` (first 140 lines of `http-fixtures.mjs`), `dev.mjs`, `build-prod.mjs`, `docs-check.mjs`,
  `import-cycles-check.mjs`, `typecheck-strict.mjs`, `describe-tables-check.mjs`, `vmp-sign.mjs`, `dev-build-guard.mjs`.
- **Skimmed:** `eslint.config.mjs` (changes and the platform table only), `guides-check-entry.ts`,
  `i18n-check-entry.ts` (first third), `locator-grammar.ts` (through its users), `BrowserTargetModel.ts`.
- **Tests:** a syntax script over all 238 files (1,068 literal tests; generated ones make it about 1,170). Read 49 test
  files, about half of them in full and the rest for a third or more, plus 12 helper files.
- **Timing:** measured from the local logs of the full run of 2026-12-23 17:52 (121 modules, 1,166 results).
- **Not opened:** `browser-dom-snapshot.ts` (moved, unchanged), `scripts/linux-vm/`, `build-board-lib.mjs`, the other
  small build scripts, `i18n-export-entry.ts`, the content of `assets/test-suite-template/`.
- Nothing was run. Where a finding depends on Chromium or Electron behavior, it says so.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| AUT-B7 | partly | Correct in the page itself. A Ctrl, Alt or Meta chord for a cross-site iframe still goes wrong: AUT2-B1. |
| AUT-B14 | partly | `waitForURL` is right. Its sibling `waitForNavigation` keeps the child-frame mistake: AUT2-B3. |
| AUT-B4 | holds | A run that loses the app keeps every test, but it needs 30 s and gives the wrong reason: AUT2-B5. |
| AUT-B12 | holds | Interception now ends with an empty pattern list. A test counts the requests that reach the server. |
| AUT-B9, B11 | holds | `type()` and `pressKey({ target })` stayed outside the pipeline: AUT2-4. |

All others hold: AUT-B1, B2, B3, B5, B6, B8, B10, B13, B15, B16, B17, B18, B19, and the two app fixes of US-2535.
I read the code of each; I did not run them.

## Bugs

### AUT2-B1: A Ctrl, Alt or Meta chord for an element in a cross-site iframe is sent to the main frame
- **Severity:** Medium   - **Status:** PLAUSIBLE. Certain: the frame is dropped on this path. Not run: that Electron's
  `sendInputEvent` gives the key to the main frame's widget and not to the focused frame.   - **Origin:** older
- **Where:** `src/renderer/automation/input.ts:45-49`, `:62-77`; `src/ipc/main/cdp-handlers.ts:31-38`;
  `src/main/cdp/cdp-key-input.ts:5-8`
- **Trigger -> result:** A page with a payment form in a cross-site iframe. `pressKey("Control+a", { target: { ref:
  "f1-e12" } })` focuses the field in the frame, then the chord goes to the top document. Nothing is selected in the
  field, a page shortcut may run instead, and the call reports success. Plain keys in the same frame work.
- **Why it happens:** `keyInputRoute` picks the Electron route from the key and modifiers only. `dispatchKeyEvent` has the
  `sessionId` but `cdp.sendInputEvent` does not take it, and main sends to the tab's `webContents`. For a board the
  handler returns `false`, so boards fall back to CDP and are right.
- **Fix:** Give `keyInputRoute` the session id: with one, use CDP. App shortcuts (F5, F12, zoom) belong to the page
  anyway. Add a case to `keys.test.mjs`, which today presses only a plain `b` in the frame.

### AUT2-B2: `type()` and `clear()` on a read-only field report success and change nothing
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (a small item of the first round; no epic took it)
- **Where:** `src/renderer/automation/forms.ts:66-76`, `:101-113`
- **Trigger -> result:** `fillForm` with a `readonly` date field that opens a picker, or a field the page unlocks a moment
  later: the call succeeds and the old value stays. An agent or a test goes on with wrong data.
- **Why it happens:** `validateEditableElement` checks the tag and type only. `disabled` is waited for, `readOnly` is not
  looked at, and `Input.insertText` does nothing in such a field.
- **Fix:** Treat `readOnly` as "not yet" in the actionability check of `type` (Playwright does), so the timeout says
  "Element is read-only". Best done with AUT2-4.

### AUT2-B3: `waitForNavigation` times out on a page that is still loading but has a loaded iframe
- **Severity:** Medium   - **Status:** CONFIRMED (code). That Chromium replays the child frame's `load` is recorded in
  EPIC-266, which measured it for `waitForURL`.   - **Origin:** older. In the backlog, but with a milder effect ("can
  count as the page's").
- **Where:** `src/main/cdp/cdp-waits.ts:273-276`, `:315-324`, `:333`
- **Trigger -> result:** `click("#open")`, then `waitForNavigation()`. The new page has committed and waits for a slow
  image; an iframe in it is already loaded. The call waits 10 s and fails with "Timed out waiting for navigation",
  although the page finished loading meanwhile.
- **Why it happens:** `Page.setLifecycleEventsEnabled` sends the earlier events of every frame. For `kind: "navigation"`
  `mainFrameId` is still unknown then, so the iframe's `load` sets `loaded`. Line 333 then decides that the document at
  hand is an old one (`!loaded` is false) and `committed` stays false. The main frame's own `load` cannot finish a wait
  that is not committed. The `url` kind asks for the frame id first (`:315-323`), which prevents this.
- **Fix:** Read the frame tree before enabling lifecycle events for both kinds.

### AUT2-B4: Tests write the user's clipboard into log files and destroy an image on it
- **Severity:** Medium (privacy, and loss of what the user copied)   - **Status:** CONFIRMED, also in the local logs: 8
  of them hold 44 to 48 characters of real clipboard text   - **Origin:** older
- **Where:** `integration-test/tests/tools/clipboard/clipboard.test.mjs:79-93`,
  `integration-test/tests/editors/grid/keyboard.test.mjs:79`, `:95`, `:99`, `:112`; logged by
  `src/test-host/context-operations.ts:101`
- **Trigger -> result:** The user copies a password, or a screenshot, and starts the suite. The first 240 characters of
  the clipboard are written to `reports/runs/<id>/.../tests.log`, which an agent reads when a test fails, and stay there
  (nothing deletes old runs). If the clipboard held an image or files, the text read is empty, and the "restore" writes
  an empty text over it.
- **Why it happens:** These tests save the clipboard with `ctx.script("... readText()")`. The result of `script.execute`
  is an ordinary, logged result; the redaction knows only the page clipboard members.
- **Fix:** `capture-guard.test.mjs:55-91` already does it right: every format is kept inside the app's main process and
  never comes back to the test. Move `saveClipboard` and `restoreClipboard` to `tests/helpers/` and use them in both
  files.

### AUT2-B5: When the app crashes in a test run, the test waits 30 s and says "timed out"
- **Severity:** Medium   - **Status:** CONFIRMED (code; the suite's own test of this case takes 37.6 s, its neighbours
  about 7 s)   - **Origin:** older
- **Where:** `src/test-host/client.ts:74-83`, `:86-97`
- **Trigger -> result:** The app under test crashes in the middle of a call. The call ends only at its request timeout,
  with an MCP timeout text. The other tests of the file fail with "fetch failed", and the run ends with the setup error
  "fetch failed". Nothing says that the app exited, or with which code. The author looks for a slow page.
- **Why it happens:** `McpClient` knows the child process, but only `connect` races against its exit. The old
  `integration-test/lib/client.mjs:135` does race ("Owned app exited during MCP call").
- **Fix:** In `rawCall`, race with `child.exit` and throw "The app under test exited (code N) during ...", with a pointer
  to `app-main.log`. Use the same error when `child.exited` is already set.

### AUT2-B6: `waitForResponse` does not end at its own timeout while a frame is blocked
- **Severity:** Low   - **Status:** PLAUSIBLE. Not established: that `Network.enable` gets no answer from a blocked
  frame, as `snapshot.ts:212-215` states for the accessibility tree.   - **Origin:** older
- **Where:** `src/main/cdp/cdp-waits.ts:147-152`
- **Trigger -> result:** A board shows its dialog and an agent calls `window.screen.waitForResponse(...)`. The timer
  rejects the stored promise, but the arming call itself never returns, so the caller gets a bridge timeout.
- **Fix:** Race the frame loop with the wait's own promise, or skip a frame after the 1.5 s limit the snapshot uses.

### AUT2-B7: Releasing a modifier reports it as still held
- **Severity:** Low   - **Status:** CONFIRMED (code)   - **Origin:** older
- **Where:** `src/renderer/automation/input.ts:117-128`
- **Trigger -> result:** After every `keyUp("Control")`, and at the end of every chord, the page gets a `keyup` of Control
  with `ctrlKey: true`. A real keyboard sends `false`. A page that reads `event.ctrlKey` on `keyup` to know whether Ctrl
  is down stays in multi-select mode.
- **Fix:** Compute the mask without the key that is released. The `finally` that forgets the key can stay.

### AUT2-B8: A narrowed run throws the rest of the failure list away
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/test-host/results.ts:121`, `:163`; `integration-test/lib/aggregate-report.mjs:128-132`;
  `integration-test/run.mjs:141-168`
- **Trigger -> result:** The full suite leaves 27 failures. `--rerun-failed --area browser` (or `--grep login` in the
  product runner) repeats a few of them, and they pass. `last-failed.json` is now empty, and the next `--rerun-failed`
  says "nothing to run" with exit code 0. In the suite, any single-test run in between does the same and also replaces
  `latest.md`: the report of the last 88-minute run is already gone.
- **Fix:** When writing the list, keep the saved identities that this run did not select. In the suite, write the
  aggregate report into `reports/runs/<run-id>/` as well.

### AUT2-B9: Catalog test repositories depend on the user's own Git configuration
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `integration-test/tests/helpers/git-catalog.mjs:9-11`, `:60-85`; also `git-tree.test.mjs:16-30`,
  `git-models.test.mjs:49`, `file-diff-revisions.test.mjs:36`, `compare.test.mjs:170-174`
- **Trigger -> result:** On a machine with `commit.gpgsign = true` or a global `core.hooksPath`, about 50 tests open a
  signing prompt, run the user's own hooks, or fail.
- **Why it happens:** `tools/git/helpers.mjs:9` sets `GIT_CONFIG_GLOBAL` to an empty file for exactly this reason; the
  older helpers do not.
- **Fix:** One `git()` helper in `tests/helpers/` with that environment, used by all five.

## Refactorings

### AUT2-1: Make the suite shorter
- **Priority:** P1   - **Effort:** M   - **Where:** `integration-test/run.mjs`, `lib/config.mjs`, the four catalog modules
- **Problem:** Measured in the full run of 2026-12-23 (87.6 minutes, 1,166 results):

  | Where the time goes | Minutes |
  |---|---|
  | Four Git-catalog modules (`tools/catalog` 13, `browser/site-extensions` 7, `boards/catalog` 5, `tools/tools-hub` 4) | 30 |
  | Starting and preparing the app for each of 121 modules (about 8.4 s each) | 17 |
  | All other tests | 40 |
  | Of the test time, spent in the 46 tests that take 20 s or longer | 30 |

  803 of the tests take less than 2 s and need about 10 minutes together. Fixed sleeps are not the problem: 48 places, about a
  minute, nearly all of them proving that nothing happens. Page cleanup by the runner costs 40 ms per test.
- **Refactor:** In this order, best gain first:
  1. **Run modules in parallel** (`--workers 2` or `3`). Each module already has its own app and a fresh profile. What
     binds them to one: the ports in `lib/config.mjs` (17865 to 17868, 17700, 19052), `PROFILE_ROOT`, the profile name
     `uitest`, the lock, and ten places in `tests/` that use a fixed port or `config.mjs`. Give each worker a port block,
     a profile folder and a name. Tests tagged `desktop`, the clipboard tests and the two that need port 80 stay in one
     exclusive lane. Two workers should end near 50 minutes. Memory decides the number of workers on this machine.
  2. **Catalog modules: test each rule once, not once per item kind.** Publish, release, collision, install record and
     "edited and released" are repeated for boards, toolsets and site extensions, although `main/catalog/` is now one
     neutral implementation. Keep the full set for one kind and one publish-and-release pass for the other two. One
     click on Publish or Release waits 11 to 13 s against a local folder, so a user feels it too (see the Git area).
  3. **Merge small modules.** 50 modules have at most four runnable tests. `published-boards/` alone is 24 modules for 85
     tests. Five or six modules there save about 2.5 minutes with no change to any test.
  4. **Split `tools/catalog`** (13 minutes; the standard says 3), so that parallel workers can share it.
- **Payoff:** A full run fits before a release without planning for it, and agents see its result in one sitting.
- **Risk / contracts:** `--open` / `--attach` and the MCP configuration use port 17865: worker 1 keeps it.

### AUT2-2: One way to start a test app
- **Priority:** P2   - **Effort:** S   - **Where:** `integration-test/lib/launcher.mjs:188-320`, `report.mjs`,
  `client.mjs`, `run.mjs:341-351`, `:467-480`
- **Problem:** AUT-7 was not done. The old launcher now lives only for `--open`, and the app it starts is **not** a test
  instance: no fake microphone, deletes go to the real Recycle Bin, the update check and the board catalog ask the real
  servers, boards see the real `%LOCALAPPDATA%`. The standard documents this, but it means that `--attach` runs the same
  tests against a different app than every other run. `restart`, `reconnect`, `launchSecondInstance`, `captureFailure`,
  `writeReports` and the `--keep-open` branch at `run.mjs:470-477` still have no caller.
- **Refactor:** Start the `--open` app with `buildTestInstanceOptions`, the Chromium switches of `src/test-host/launcher.ts`
  and the environment of `runProduct`. Delete the dead functions. Reduce `client.mjs` to connect, `call` and screenshot,
  reading `_meta` like the product client.
- **Payoff:** About 250 lines less, one kind of test app, and a page of exceptions leaves the standard.
- **Risk / contracts:** The output of `npm run test:ui:call` stays the same.

### AUT2-3: Shared test helpers, and a matcher for a rejected call
- **Priority:** P2   - **Effort:** M   - **Where:** `integration-test/tests/**`
- **Problem:** AUT-6 was not done, and the copies grew with the new tests. 123 helper names exist in more than one file:
  `closePage` 12, `captureError` 8 (new), `bestEffort` 7 (new), `save` 6, `editCell` 5, `selectBoardSettings` 5,
  `dismissAlerts` 5, `waitForDom` 4 (identical), `removeFixtureTrust` 4 (identical), `confirmedCall` 3. US-2535 shows the
  cost: the same `.catch(() => "")` for a dialog title was added in more than ten files.
- **Refactor:** `ctx.expect.rejects(fn, { message, code })` in the product runner replaces `captureError`. Then
  `editors/grid/helpers.mjs` (`editCell`, `save`, `headerOn`), `boards/trees/helpers.mjs`, a `waitDialog(ctx, title)` and
  `answerDialog` in `helpers/shell-helpers.mjs`, and `published-boards/helpers.mjs` for the DOM and settings waits.
- **Payoff:** A changed dialog flow is fixed once; a new test starts shorter.
- **Risk / contracts:** Module by module; run the changed tests only.

### AUT2-4: `type` and `pressKey` go through the action pipeline
- **Priority:** P2   - **Effort:** S   - **Where:** `src/renderer/automation/forms.ts:130-134`, `keyboard.ts:36-38`,
  `focus.ts:11`
- **Problem:** Both resolve the element, then call `clickElement`, which resolves it again with a second full timeout. The
  details read between the two has no retry, so a re-render there fails the call. "Editable" is checked once and never
  waited for (AUT2-B2). This is the last action flow outside `actOn`.
- **Refactor:** An `editable` option of the actionability check that returns the field kind, and one `actOn` call whose
  step presses, selects and inserts. `focusElement` uses `actOn` with `hitTest: false`.
- **Payoff:** Every action waits by the same rule, and typing does one wait less.
- **Risk / contracts:** The focus click must stay without the lost-click check and without held modifiers.

### AUT2-5: Keep reports for a limited time
- **Priority:** P3   - **Effort:** S   - **Where:** `integration-test/run.mjs`, `lib/config.mjs`
- **Problem:** Nothing deletes `reports/runs/`: 1,831 runs and 1.3 GB today, with page text and screenshots.
- **Refactor:** At the start of a run delete runs older than 14 days, but keep the newest full run.
- **Payoff:** Disk space, and old page content does not pile up.
- **Risk / contracts:** `reports/baselines/` is not touched.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| AUT-1 | done | `cdp-child-sessions.ts`, 168 lines, one job. |
| AUT-2 | no longer worth it | `markNotRun` solved the bugs with ten lines. |
| AUT-3 | open, P2, S | `context-operations.ts:83`: `site.waitFor({ timeout: 40_000 })` still fails at 30 s unless `withOptions` repeats the number. |
| AUT-4 | open, P3 | Not needed for AUT2-B3. `armNavigationWait` is 189 lines with twelve changing variables; take it with the next navigation bug. |
| AUT-5 | done | Except `type`, `pressKey`, `focus`: AUT2-4. |
| AUT-6 | open | AUT2-3. |
| AUT-7 | open | AUT2-2. |
| AUT-8 | open, P2, S | Ten bundles are still described in both `dev.mjs` and `build-prod.mjs`; three check scripts are copies. |
| AUT-9 | mostly done | README 14 to 4 KB, wrong comment gone from the tests. The standard is 31 KB, the skill 14 KB. |
| AUT-10 | open, P3 | The paths for older apps are still in `client.ts:157-198` and `browser-helpers.ts:398-475`. |
| AUT-11 | half | `automation/` is strict. `TestContext` is still declared twice; `failure-bundle.ts:141` is the only null error that keeps `test-host`, `main/cdp` and `main/test-mode` out of the strict list. |

## Small items

- `editors/folder/folder-view.test.mjs:502-509`: since US-2535 both Retry clicks are optional (`timeout: 1000` and an
  empty catch), because the folder can refresh by itself. The test passes when Retry does nothing. Stop the watcher
  first, or check Retry in a case that raises no file event.
- Still accept either of two behaviors: `core/settings/settings.test.mjs:72` and `editors/svg/svg.test.mjs:112`.
- `locator.ts:353`: an action on a stale `ref` still retries for 5 s and then hides "Re-take the snapshot".
- `keyboard.ts:53`, `:61`: `keyDown` and `keyUp` with `synthetic: true` still send a whole key press each.
- `pointer-actions.ts:194`: `wheel()` without a target needs "the last pointer point", but `click` and `hover` do not
  record it.
- `cdp-request-routes.ts:66-68`: if `Fetch.enable` fails, `route()` throws and the route stays registered.
- `cdp-waits.ts:157`: a response wait is registered only after arming, so `clearKey` cannot cancel it before that; a
  navigation wait cancelled while arming answers "token is missing or expired".
- `poll.ts:44`: one slow read can hold `ctx.waitFor({ timeout: 2000 })` for 30 s; the deadline is checked between reads.
- `run.mjs:225-234`: a stale lock still needs a manual delete, although the file holds the process id.
- `vmp-sign.mjs:55-63`: the EVS password is still in a command line that a failing `execSync` prints.
- `trash.ts:21`: the test trash uses `rename`, which fails when the file is on another drive than the profile.
- `test-mode/mcp.ts`: a class, one instance and three wrapper functions for one number.
- Dead: `formatAccessibilityTree` (`snapshot.ts:188`), `CdpSession.detach` with its channel, `requiresClick` in
  `lost-click.ts:90` (always true), `IPageDialogSnapshot` and `IConsoleMessageOptions` in `types.ts`.
- Comments above nothing or wrong: `navigation.ts:35`, `:95`, `forms.ts:163`, `:248`, `ref.ts:144`. The header of
  `build-prod.mjs` names eight of eleven outputs.
- `isRecord` is written again in `cdp-network-response-bodies.ts:78` and `browser-test-run-release.ts:24`.
- Modules over the standard's three minutes: `tools/catalog`, `browser/site-extensions`, `boards/catalog`,
  `tools/tools-hub`, `core/documents` (71 tests), `boards/trees`.
- Known in the backlog and not repeated: forced `:hover` after a snapshot, the first-frame fallback for a remounted
  board, `BoardEditorModel.dispose` without its frame id, `frameSessionMaps`, unscaled `ctx.openBrowser({ timeout })`.
