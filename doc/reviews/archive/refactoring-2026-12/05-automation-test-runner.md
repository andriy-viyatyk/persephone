> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 05 Browser automation and web-app test runner: refactoring review

## Summary

Most of the new code went into small, single-purpose files: the `cdp/` feature modules, the `test-host/` modules, and
the `test-mode/` policy files. The host poll, the matcher definitions and `AutomationSurface` each exist once, and that
holds up well. The drift is one level down. The rules that decide *which element* a locator acts on are re-derived in
each page snippet, and they already disagree. The browser page's "test powers" (clock, clipboard, routes, init scripts,
storage seeding) have no owner in the editor. Because of that, the runner hard-codes the reset list and the facade keeps
state in module-level `WeakMap`s. The runner and the app talk over the agent-facing `call` tool, so the runner decodes
prose prefixes and matches error text to learn about pending dialogs, attention and missing items.

The test host itself is readable, but its plumbing is repeated. About 12 fields are threaded through every phase
function, and the current MCP client is re-read with `launcher.client ?? client` 17 times. `runner.ts`'s `finally`
block also does five different jobs.

The three biggest problems:
1. Locator target selection (strictness, visibility, `nth`, ref vs selector) is written about seven times with
   different rules. One copy has a bug (AUT-1).
2. Browser test-run state has no owner. The runner knows the five-step reset sequence, and on adopted pages it clears
   *everything*, not only what the run added (AUT-5).
3. The list of sensitive members, which drives redaction, is kept twice as path regexes: once in the runner and once
   in the app's MCP request log. The two copies already differ (AUT-6).

## Findings

### AUT-1: Locator target selection is re-derived in each page snippet, with different rules
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Actions: strict over visible `action` candidates, `nth` after filtering. `src/renderer/automation/locator.ts:113-121`
  - `runOnLocator`: strict over visible `query` matches, with a hidden fallback. `locator.ts:407-419`
  - Reads (`isVisible`, `isEnabled`, `innerText`, `boundingBox`, `count`): strict over *all* `query` matches, `nth` over
    raw matches. `src/renderer/automation/locator-reads.ts:40-54`, `:81-97`
  - Legacy reads and `waitFor`: first match, not strict. `src/renderer/automation/queries.ts:85-153`, `:180-188`
  - Synthetic click and hover: `visibleOnly` with `nth`. `src/renderer/automation/mouse.ts:35`, `:122`
  - Forced hover: passes `nth` to `resolve` and then indexes with `nth` again. `src/renderer/automation/hover-pseudo-state.ts:28-34`
  - `ref` + `nth`: reads return 0 / `false` / `null` for `nth > 0` (`locator-reads.ts:60-67`, `:89`, `:98-104`); actions
    ignore `nth` for refs (`locator.ts:266`)
  - The `"ref" in locator ? callOnRef(...) : evaluateWithCandidates(...)` branch is repeated in `locator.ts:235-247`,
    `:265-268`, `locator-reads.ts:56-106`, `:152-186`, `queries.ts:90-152` and `mouse.ts:33-38`, `:120-125`
  - Agent-facing statement of the rule: `src/renderer/scripting/ai-vision/browser-automation-members.ts:39-40`
    ("more than one visible match fails … nth counted after visibility filtering")
- **Problem:** "Pick the element this locator means" is one rule, but each snippet re-implements it. The copies
  disagree:
  - `click(sel, { nth: 1 })` and `isVisible(sel, { nth: 1 })` can address different elements when hidden matches
    exist.
  - Reads fail on two matches when only one is visible, which contradicts the agent-facing help.
  - `getText`/`waitFor` silently take the first match.
  - The forced-hover copy is wrong for `nth ≥ 1` (see Bugs).

  `runOnLocator` already exists as the host-side "ref or selector" helper, but only `mouse.ts` uses it.
- **Refactor:**
  - Add one page-side `selectTargets(resolve, { purpose, nth })` to `resolveCandidatesSource()` in `page-scripts.ts`.
    Give it named purposes: `action` (strict among visible), `read` (decide: strict among visible or among all, then
    state it once in the help) and `first` (legacy getters, kept on purpose and named as such). Every snippet calls it
    instead of slicing `matches` itself.
  - Make `runOnLocator(cdp, locator, purpose, nth, body)` the only host entry for "run a body on the locator's
    element". Define `ref + nth` once there.
  - Have `locator-reads.ts`, `queries.ts`, `hover-pseudo-state.ts` and the synthetic paths in `mouse.ts` use it.
- **Risk / contracts:** The error texts are agent-facing: "Ambiguous selector … Use a ref, narrow the selector, or
  pass { nth }", "Strict locator matched N elements", "Element not found or not visible". If the read rule changes to
  visible-only, that changes behaviour for existing tests: make it a deliberate decision and record it in the
  `LOCATOR_GRAMMAR` help text. The legacy getters' first-match behaviour should stay.

### AUT-2: Page-side snippets are copied instead of shared, and the locator grammar lives in three forms
- **Priority:** P2
- **Effort:** M (snippet library) / L (typed page engine)
- **Where:**
  - The element description is identical in `locator.ts:86-93` (`DESCRIBE_ELEMENT_SOURCE`) and `lost-click.ts:44-51`.
  - `displayed` is re-declared at `locator.ts:109`, although `VISIBLE_FN` (`src/shared/automation-page-primitives.ts:22`)
    provides it.
  - The hit test is written three times:
    - `actionabilityFunction` (`locator.ts:159-205`): tooltip click-through, shadow-root descent, host walk
    - `recheckHitTarget` selector branch (`:221-234`): no shadow-root descent
    - `recheckHitTarget` ref branch (`:237-242`): no tooltip or shadow handling
  - `HitTargetRecheck.covered` is computed but never read (`mouse.ts:58-61` uses only `matchesResolvedTarget`).
  - The grammar exists three times:
    - host object-locator compiler: `locator.ts:318-393`
    - page string parser: `page-scripts.ts:12-210`
    - prose: `browser-automation-members.ts:16-41`
  - The validation is duplicated between compiler and parser:
    - regex flags: `locator.ts:350` and `page-scripts.ts:128`
    - role token: `locator.ts:336` and `page-scripts.ts:157`
    - `nth` integer: `locator.ts:371` and `page-scripts.ts:45-47`
- **Problem:** The three hit-test copies have already drifted. The drift is harmless today only because `covered` is
  unused. The page engine is about 350 lines of JavaScript inside a `String.raw` template, with no typing, no lint and
  no way to call it from the host. So the host compiler re-implements its validation, and a grammar change must be
  made in three places.
- **Refactor:**
  1. Short term: move `DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE` and one `HIT_TEST_FN` (used by
     actionability and both recheck branches) into `page-scripts.ts`. Have `lost-click.ts` use the shared describe.
     Drop the `covered` field, or use it.
  2. Longer term (worth it only if the grammar keeps growing): write the selector engine as a real TypeScript module
     under `automation/page/` and build it to an IIFE string at build time. Run the same parser on the host to
     pre-validate strings and compiled object locators, and delete the compiler's duplicate checks.
     `automation-page-primitives.ts` shows the constraint (a serialized function may not call another module
     function), so this needs a bundling step, not `toString()`.
- **Risk / contracts:** Selector error messages are agent-facing. The build-time engine changes the production bundle;
  verify it in the packaged app, because the "Wn is not defined" minification bug (commit `6e81f9de`) happened exactly
  here.

### AUT-3: `cdp/` test features re-derive shared primitives and restore state on every command
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Hand-rolled per-key serial queues: `src/main/cdp/cdp-request-routes.ts:352-357` (`serialize`) and
    `src/main/cdp/cdp-init-scripts.ts:41-50` (`withTargetLock`). `KeyedSerialQueue` already exists in
    `src/shared/serial-queue.ts:18`.
  - The URL pattern is compiled three times, with different validation and string semantics:
    - `cdp-waits.ts:31-38` (response: exact string, `flags` required)
    - `cdp-waits.ts:156-170` (URL: exact string, `flags` optional)
    - `cdp-request-routes.ts:265-292` (routes: glob)
    - The renderer already normalizes the pattern once (`src/renderer/automation/navigation.ts:20-33`).
  - Restore on every raw command: `src/main/cdp-service.ts:346` calls `restoreBrowserTestTargetState` in `cdpSend`.
    With routes active, `restoreRoutes` then runs `refreshPatterns`, which sends `Fetch.enable` again through the
    queue (`cdp-request-routes.ts:106-111`, `:130-146`). With init scripts registered, `preparePageErrorCapture` runs
    each time (`cdp-init-scripts.ts:67-74`).
  - Core attach/detach lifecycle (`createCdpLifecycleMethods`) lives in `src/main/cdp/cdp-browser-test-methods.ts:54-102`
    under a "browser test" name. The `cdp-service.ts` header says the service owns "debugger lifecycle composition".
- **Problem:**
  - Two private queues duplicate a shared primitive that the roadmap (§4.3) says exists once.
  - Three pattern parsers each give their own error messages and rules, and the exact-vs-glob difference is not
    stated anywhere.
  - Every automation step on a routed page pays an extra serialized `Fetch.enable` round trip. I did not verify
    whether re-enabling Fetch while requests are paused is harmful.
  - The lifecycle methods are hard to find.
- **Refactor:**
  - Use `KeyedSerialQueue` in both modules.
  - Add `src/main/cdp/url-pattern.ts` with `compileWirePattern(value, { stringMode: "exact" | "glob", method })`. It
    owns validation, length limits and the documented string semantics. All three call sites use it.
  - Restore only on attach (`attachTarget` already has the hook, `cdp-service.ts:46-61`), or keep a per-key "restored
    for this attach generation" flag (`cdp-init-scripts.ts` already tracks generations), so `cdpSend` skips the work.
  - Move `cdpAttach`/`cdpDetach` back into `cdp-service.ts`, and rename the rest to `cdp-page-test-features.ts`.
- **Risk / contracts:** The `route()`/`unroute()` glob syntax and the `waitForResponse`/`waitForURL` exact-string
  semantics are documented API: keep both, now in one place. Routes and init scripts must still survive a debugger
  detach and re-attach.

### AUT-4: The renderer's per-route input state is spread over three module maps with no common release
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Pointer state: `src/renderer/automation/input.ts:18-49`. The file header says "Keyboard input".
  - Held keys: `input.ts:195-204`
  - Forced `:hover`: `src/renderer/automation/hover-pseudo-state.ts:7`
  - The route key format is written three times: `input.ts:19`, `:197` and `hover-pseudo-state.ts:95`.
  - `releaseAutomationInputs` (`input.ts:56`) releases keys and buttons but not forced hover. It is the release path
    used by `releaseFromTestRun` (`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts:654-662`).
  - The button flag `button === "left" ? 1 : button === "right" ? 2 : 4` appears five times: `mouse.ts:48`, `:245`;
    `pointer-actions.ts:106`, `:161`; `input.ts:47`.
- **Problem:** "What automation is holding on this route" is one concept, but it sits in three places. So every
  release path has to remember all three, and the test-run release already forgets one (see Bugs).
- **Refactor:** Add an `InputRouteState` registry (`automation/input-route-state.ts`). It owns `routeKey()`, held
  keys, held buttons with their menu leases, the last point and the forced-hover flag, plus one
  `release(registrationKey)` that undoes all of them. `input.ts` keeps the key layout and the dispatch.
  `pointer-actions.ts` and `hover-pseudo-state.ts` read and write through the registry. Add a `buttonFlag()` helper.
- **Risk / contracts:** None external. Keep forced hover across agent steps; only an explicit release clears it.

### AUT-5: Browser test-run state has no owner, so the runner hard-codes the reset list
- **Priority:** P1
- **Effort:** M
- **Where:**
  - The runner's reset sequence on adopted pages (`src/test-host/browser-helpers.ts:114-158`): `clearClipboardForTestRun`,
    `unrouteAll`, `clock.uninstall`, `clearInitScripts`, `releaseFromTestRun`, each with its own log lines.
  - The storage-seeding init script is removed by the runner (`browser-helpers.ts:52-64`, plus the callback in
    `src/test-host/context-operations.ts:178`).
  - The facade constructs the test-power collaborators per access (`BrowserEditorFacade.ts:182-207`), so they keep
    per-editor state in module `WeakMap`s:
    - `src/renderer/editors/browser/BrowserClock.ts:20`: tab cleanup by a state subscription, `:121-136`
    - `src/renderer/editors/browser/BrowserClipboardFacade.ts:12`: tab cleanup by `releaseBrowserClipboardTab`, `:81-96`
  - Access gating differs between features:
    - `addInitScript`, `removeInitScript`, `clearInitScripts` and the clock need agent access only
      (`BrowserEditorFacade.ts:611-692`, `BrowserClock.ts:136-139`).
    - Routes, clipboard and storage state need test power (`BrowserEditorFacade.ts:624-633`,
      `BrowserClipboardFacade.ts:58-59`, `src/renderer/editors/browser/BrowserStorageState.ts:50-51`).
- **Problem:**
  - Adding a test power means editing the editor, the facade and the runner's cleanup.
  - On an adopted (user-owned) page, cleanup runs `unrouteAll` and `clearInitScripts`. That removes routes and init
    scripts the user or another script registered *before* adoption, not only what the run added.
  - Clock and clipboard each re-implement "register an init script per tab, evaluate it now, track its ID, remove it
    on uninstall or tab close".
  - Facades are meant to hold no model logic (roadmap §4.5), but here the facade holds the test-run state.
  - The gating split looks accidental: an init script is at least as powerful as a route.
- **Refactor:**
  - Add a `BrowserTestRun` collaborator owned by `BrowserEditor`, next to `BrowserTestPowerAdoption`. It records what
    was added during the adoption or the owned run: init-script IDs (clock, clipboard recorder, storage seeding, user
    `addInitScript`), route patterns, the clock and the clipboard isolation.
  - Its `release()` undoes exactly that list, then releases inputs (AUT-4) and adoption.
  - A small `PageInitFeature` helper (install now + register for future documents + remove + tab-close disposal) serves
    clock, clipboard and storage seeding.
  - The facade delegates only. The runner makes one `releaseFromTestRun` call and logs one structured result.
  - Decide the gating once: test power for everything that changes future documents.
- **Risk / contracts:** `releaseFromTestRun`, `clearClipboardForTestRun` and `applyStorageStateForTestRun` are hidden
  runner members; keep them as aliases for one release while older runners exist. The `tests.log` cleanup actions
  (`clipboard-cleared`, `request-routes-cleared`, …) change shape. Changing init-script gating to test power is
  agent-facing.

### AUT-6: The sensitive-member list (redaction) is kept twice as path regexes
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Runner: `src/test-host/storage-state-redaction.ts:8-21`. Its consumers re-list the kinds in `test-log.ts:40-42`
    and `context-operations.ts:269-270`, and add an ad-hoc `apiPath.endsWith("storageState")` at
    `context-operations.ts:95`.
  - App MCP request log: `src/renderer/api/mcp/request-log.ts:48-59`
  - The two copies already differ: the runner has a separate `init-script` kind, and the app folds `addInitScript`
    into `storage-state`.
- **Problem:** Each copy is a privacy rule. A new sensitive member (a cookie getter, `storage.get`, a new clipboard
  call) must be added to both regex lists and to the runner's kind switches. A miss leaks values into `tests.log`,
  failure bundles or the MCP request log. The member descriptors that define these members
  (`BrowserEditorFacade.ts:62-73`, `BrowserClipboardFacade.ts:6-10`) say "sensitive" only in prose.
- **Refactor:**
  - Declare sensitivity on the member descriptor (for example `sensitive: "storage-state" | "storage-set" |
    "clipboard-read" | …`), next to where the member is defined.
  - Until the descriptor route lands, keep one `src/shared/sensitive-members.ts` (kind list + `sensitiveMemberKind(path)`
    + how each kind summarizes args and results). Use it from both `request-log.ts` and the test host.
  - Optionally have the `call` tool echo the resolved member's sensitivity in `_meta`, the way it already reports the
    result type (`src/main/mcp/tools/call-tools.ts:461`), so path aliasing cannot bypass it.
- **Risk / contracts:** The redaction output format (`[sensitive data omitted: N items, M characters]`) appears in
  `tests.log` and reports; keep it.

### AUT-7: The runner's MCP client parses agent-facing prose and error text
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Reply decoding by text prefix (`src/test-host/client.ts:82-121`): `Pending:`, `Attention:`, `--- events ---`,
    `[truncated:`, `--- tip (`, `Warning: `, `--- hint (`. These are produced in `call-tools.ts:414-453`.
  - Error classification by message text:
    - `src/test-host/test-window.ts:84`: "No item", "does not exist"
    - `browser-helpers.ts:261`: the private-page refusal sentence from `src/renderer/editors/browser/agent-access.ts:35`
    - `browser-helpers.ts:358`, `:372`: `No item 0 in "menus"`, plus a legacy "Cannot read properties of undefined"
    - `browser-helpers.ts:413`, `:418`: any message containing "attention" / "in the test window"
  - Window identity parsed from attention prose: `src/test-host/attention-policy.ts:13-22`, produced by
    `src/main/native-dialog-tracker.ts:164-168` and `src/renderer/scripting/ai-vision/attention.ts:181-212`.
  - `McpClient.call` takes seven positional parameters, including two booleans (`client.ts:40-47`), and
    `TestWindowOwner` mirrors them (`test-window.ts:57-63`).
- **Problem:** Any wording change in agent hints, attention text or the ai-vision resolver can break the runner in a
  way that shows up only at runtime, for example as a cleanup that misreads an empty dialog list as an error. The
  coded-error path already exists (`client.ts:141-143` parses `Error [code]:`), but none of these cases use a code.
- **Refactor:**
  - Have the `call` tool add structured `_meta` next to the result type: `pending: { kind }`,
    `attention: { windowIndex, kind: "dialog" | "menu" | "native", title }`, `truncated: { shown, total }`. The
    client uses `_meta` first and keeps the prefix parse as a fallback for older apps.
  - Give the private-page refusal a code (`private-page`), and ask the ai-vision resolver for a `no-item` code. Match
    `error.code`.
  - Replace the positional `call` signature with an options object.
- **Risk / contracts:** Agent-visible text stays as it is; the `_meta` keys are additive. The runner must keep working
  against an app that has no `_meta` (mixed versions with `--attach`).

### AUT-8: Run, attempt and hook plumbing is threaded by hand and repeated
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Wide input objects:
    - `src/test-host/test-file-run.ts:21-25`: 11 fields
    - `src/test-host/test-attempt.ts:18-23`: 13 fields
    - `src/test-host/file-hook-run.ts:18-24`: 13 fields
  - `launcher.client ?? client` appears 17 times: runner.ts ×2, test-file-run.ts ×4, test-attempt.ts ×4,
    file-hook-run.ts ×4, context-operations.ts ×3.
  - `test-attempt.ts` and `file-hook-run.ts` repeat the same phase skeleton: timeout scaling, `createTestLifetime`,
    `createContext`, identity assert, baseline, setup invocation, restart wait + `captureFailure`, and the location
    regex (`test-attempt.ts:116-117`, `:139-141`; `file-hook-run.ts:85-86`).
  - The selection filter `matchesSelection(...) && (!hasOnly || mode === "only")` appears four times:
    `src/test-host/runner.ts:110`, `:111`, `test-file-run.ts:35`, `:156`.
  - The default test timeout `300_000` appears four times: `src/main/test-mode/arguments.ts:87`, `runner.ts:91`,
    `test-attempt.ts:34`, `file-hook-run.ts:27`.
- **Problem:** Every new run-wide concern (a new log sink, a reporter hook, a second client) means editing four
  signatures. The "current client after a restart" rule is open-coded at each use, and a missed spot keeps using a
  closed client. Hooks and tests can drift in how they capture failures.
- **Refactor:**
  - Add a `RunSession` object created by `runner.ts`. It holds the configuration, timeouts, setup, log,
    `outputDirectory`, `testWindow` and the launcher. It exposes `client` as a getter backed by the launcher, which
    already replaces it on restart.
  - Add a `RunPlan` that computes the selected descriptors once (`selectedDescriptors`, per-file `selectedTests`,
    `markRemaining`).
  - Add a shared `runScopedPhase(session, { name, timeout, body })`, used by `runAttempt` and `runFileHook`.
  - Keep one exported `DEFAULT_TEST_TIMEOUT_MS`.
- **Risk / contracts:** `ctx` (the test file API) and `--test-setup`'s `setup(context, info, getClient, testWindow,
  lifetime)` signature are public; keep them.

### AUT-9: `runner.ts` mixes orchestration, attached-session teardown and human reporting
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Attached unseen-mode baseline and restore: `src/test-host/runner.ts:76-77`, `:115-121`, `:145-160`
  - Test-window disposal: `runner.ts:137-144`
  - Synthetic stream events for unreached tests: `runner.ts:166-178`
  - Totals computed three times with `count("failed") + (setupFailure ? 1 : 0)`: `runner.ts:184`, `:185`, `:191`
  - Human console report: `runner.ts:191-215`
  - The status taxonomy is defined in `src/test-host/results.ts:14`, `src/test-host/json-lines-reporter.ts:5`,
    `:59-61` and `runner.ts:207`.
  - The "run failed" predicate is repeated: `runner.ts:162`, `:217` and `results.ts:95`.
- **Problem:** One 160-line function with a 80-line `finally`. Adding a status, a reporter or an attached-mode step
  means editing several spots in it, and the totals and exit code can disagree.
- **Refactor:**
  - `run-summary.ts`: the status list, labels, `totals(results, setupFailure)`, `isFailing(result)` and
    `exitCode(...)`.
  - `HumanReporter`: a sibling of `JsonLinesReporter` with the same run-start, test-event and run-end hooks. The
    runner calls the active reporter.
  - `AttachedSession.start(client, configuration)` / `dispose()`: owns the unseen-mode baseline and the
    `TestWindowOwner` disposal.
- **Risk / contracts:** The JSON-lines format (version 1: `run-start`, `test-start`, `test-end`, `hook-failure`,
  `run-end`), the console summary lines that agents and CI read, and the exit codes 0/1/3 must not change.

### AUT-10: Timeout rules are magic numbers spread across layers
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Automation:
    - actions: `src/renderer/automation/locator.ts:82-84` (5 s default, 28 s ceiling, 100 ms retry)
    - `waitForFunction`: `src/renderer/automation/wait-for-function.ts:13-14` (10 s / 28 s)
    - `waitFor`: `src/renderer/automation/queries.ts:169` (10 s / 595 s)
    - navigation and response waits: `src/main/cdp/cdp-waits.ts:39`, `:73`, `:154-155` (10 s / 595 s). The renderer
      applies the 10 s default first, in `navigation.ts:48`.
    - downloads: `src/main/download-capture.ts:15` (595 s)
  - Test host:
    - `Timeouts` declares `cleanup`, `screenshot` and `secondInstance` optional (`src/test-host/client.ts:10`), but
      `createHostTimeouts` always sets them (`src/test-host/timeouts.ts:3-7`).
    - Callers add unscaled fallbacks: `?? 3000` (`browser-helpers.ts:236-255`, `test-attempt.ts:136`,
      `test-file-run.ts:140`), `?? 5000` (`src/test-host/failure-bundle.ts:105`), `?? 15000`
      (`src/test-host/launcher.ts:225`).
    - The user-timeout scaling formula is re-written at `context-operations.ts:189` and `poll-expect.ts:39` instead
      of using `scaleTimeout`.
- **Problem:** Nothing says why 28 s, or why 595 s. They look tied to the MCP request window and the 600 s call limit,
  but nothing links them. Defaults are applied twice, and the fallbacks would bypass `--timeout-scale` if they ever
  fired.
- **Refactor:**
  - Add one `automation/timeouts.ts` (or a shared module) with named, commented constants for action, wait and
    long-wait ceilings tied to the call-limit constant, and one `clampAutomationTimeout(kind, value)`. Main and
    renderer both use it; the default is applied only at the API edge.
  - In the test host, make the `Timeouts` fields required, delete the fallbacks, and use
    `scaleTimeout(options.timeout, timeouts.scale)`.
- **Risk / contracts:** The effective defaults and ceilings are documented in the member help; keep the values.

### AUT-11: Test-mode wiring: options parsed three times, protocol spelled in several places, one service with two jobs
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Instance options are parsed three times:
    - `src/main/main-setup.ts:36`
    - again in `src/main/test-mode/desktop-placement.ts:44`
    - and `isTestInstance()` re-scans argv on every call (`src/main/test-mode/instance-options.ts:53`)
  - The `--test-mcp-port=` / `--test-log-dir=` / `--test-desktop=` spellings are built in
    `src/test-host/launcher.ts:66-73`, listed in `src/ipc/test-host-protocol.ts:7-9` and parsed in
    `instance-options.ts:6-38`.
  - The host configuration exists three times: `HostConfiguration` (`launcher.ts:13-39`), `TestControllerArguments`
    (`arguments.ts:7-29`) and a hand copy in `src/main/test-mode/controller.ts:42-68`. The host parses the JSON
    without validation (`src/test-host/index.ts:22`).
  - The controller-option detection list (`arguments.ts:55-68`) is separate from the parser branches and already
    misses `--log`, `--log-dir` and `--rerun-failed`.
  - The log file names are spelled in `runner.ts:86` and `src/main/test-mode/TestModeLog.ts:34`.
  - `DesktopPlacementService.start()` also installs the production virtual-desktop visibility probe for
    `desktopAwareness` (`desktop-placement.ts:60-69`). That is unrelated to `--test-desktop`, and it means a
    "test-mode" module is started in every run.
- **Problem:** Each internal protocol detail has two or three spellings. The new `--test-desktop` option had to be
  added in four files. A test-mode module owns a production behaviour.
- **Refactor:**
  - `ipc/test-host-protocol.ts` owns `TestInstanceOptions` with `build(options)` and `parse(args)`, the log file
    names, and the `HostConfiguration` type (validated on the host side).
  - Main parses the instance options once in `setupMainProcess` and injects them into `desktopPlacement`,
    `TestModeLog` and test-mode MCP. `isTestInstance()` reads the parsed result.
  - One option table drives both `hasTestControllerArguments` and `parseTestControllerArguments`.
  - The virtual-desktop probe moves into `desktopAwareness.start()`.
- **Risk / contracts:** The CLI flags and their error messages are user-facing; keep them. `--attach` against an older
  app still sends the same internal flags.

### AUT-12: Automation operations branch on host kind instead of asking the target
- **Priority:** P3
- **Effort:** S
- **Where:** `src/renderer/automation/mouse.ts:24`, `:73`, `:133`, `:283` (`target.id === "app"`). The lost-click rule
  is gated twice: `src/renderer/scripting/api-wrapper/AutomationSurface.ts:97` (`host !== "app"`) and `mouse.ts:73`.
- **Problem:** Forced hover, the lost-click check, the hover reveal and the app-window drag guard are host
  capabilities. They are decided by string compares at call sites, and one of them in two layers. A fourth host kind
  would have to find all of them.
- **Refactor:** Add capability flags to `IAutomationTarget` (`supportsForcedHover`, `verifiesClicks`,
  `guardsNativeDrag`). The app target sets them false. Remove the `AutomationSurface` copy.
- **Risk / contracts:** None.

## Bugs found in passing

1. **Forced hover fails for `nth ≥ 1`.** `forceHover` passes `nth` to `resolve('action', { …, nth })`, which already
   slices to one element (`src/renderer/automation/page-scripts.ts:268`). It then reads `matches[nth]`
   (`src/renderer/automation/hover-pseudo-state.ts:29-31`), which is `undefined` for `nth ≥ 1`, so it throws
   "Element not found". Both callers swallow the error:
   - `hover(sel, { nth: 1 })` silently does not keep `:hover` (`mouse.ts:133`).
   - `click(sel, { nth: 1 })` on a hover-revealed element cannot reveal it (`locator.ts:285`) and times out with the
     "hover its container first" hint.

   Fix: read `matches[0]`, like the synthetic paths do (`mouse.ts:35`).
2. **Releasing an adopted page leaves forced `:hover` on it (likely).** `releaseFromTestRun` calls
   `releaseAutomationInputs` (`BrowserEditorFacade.ts:659`), which clears held keys and buttons only
   (`input.ts:56-90`). The `CSS.forcePseudoState` set by `hover()` stays until the next automation pointer action on
   that route (`hover-pseudo-state.ts:82-93`). On a user's adopted page, the last hovered element can stay visually
   hovered after the run. I have not reproduced this.
3. **`isVisible`/`innerText`/`boundingBox` contradict the documented strictness.** The help says strictness counts
   visible matches and `nth` is "counted after visibility filtering" (`browser-automation-members.ts:39-40`), but the
   reads count all matches (`locator-reads.ts:53`). See AUT-1. This may be intended to follow Playwright, but then the
   help is wrong.

## What is already good

- **One host poll.** `runHostPoll` (`src/test-host/poll.ts:31`) is the single loop behind `ctx.waitFor` and
  `expect.poll`. `prepareMatcher` is shared by `expect` and `expect.poll`, so matcher rules exist once.
- **`AutomationSurface` is a real thin adapter.** It is shared by browser, board and app, and it adds only readiness,
  activity and tips.
- **`cdp-service.ts` split.** The feature state moved into `cdp/` modules with explicit attach, detach and `clearKey`
  hooks. `cdp-init-scripts.ts` handles attach generations and per-key epochs carefully.
- **Test window scoping in one class.** `TestWindowOwner` owns path scoping and identity checks.
  `TestWindowOperations` in main owns window lifetime, and only windows the runner created can be disposed.
- **`test-mode/` is small.** Each concern has its own file with an `isTestInstance()` guard, and production modules
  call one function, not scattered flag checks.
- **Redaction at the log boundary.** `TestLog.write` redacts every event in one place. The JSON-lines reporter is
  versioned and consumes the already-redacted events.
- **Remote objects are released.** `selector-execution.ts` gathers AX facts with bounded concurrency and releases its
  remote objects.
