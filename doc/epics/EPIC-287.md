# EPIC-287: A shorter UI test run (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 2.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): AUT2-1, AUT2-2 and AUT2-3 with small items that touch the same code
([06-automation-testing.md](../reviews/code-review-2026-12-24/06-automation-testing.md)). The last full run (2026-12-23) took 87.6 minutes for 1,166 results; the suite has 1,792 tests now.

**The rule of this epic:** the suite proves the same as before, in less time. A test goes away only when another test, named in the task document, proves the same rule.

## Goals

- `npm run test:ui -- --workers 2` runs modules at the same time, and no worker can disturb another one, the dev app or the user's app.
- What the whole computer shares is declared at the test and runs alone. A check finds a missing declaration.
- The catalog modules prove each rule once. Small modules share one app start.
- There is one kind of test app: `--open` starts the same test instance as every other run.
- A test says "this call must fail with this message and code" in one line, and common steps have one owner.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2648](../tasks/US-2648-one-test-app/README.md) | One way to start a test app | AUT2-2, prose decoder of `client.mjs` | Done |
| [US-2649](../tasks/US-2649-parallel-workers/README.md) | Run modules at the same time | AUT2-1 (1) | Done |
| [US-2650](../tasks/US-2650-expect-rejects/README.md) | `ctx.expect.rejects` and test host leftovers | AUT2-3, AUT-10, AUT-11 | Done |
| [US-2651](../tasks/US-2651-shared-test-helpers/README.md) | Shared test helpers | AUT2-3, tests that accept two behaviors | Done |
| [US-2652](../tasks/US-2652-merge-small-modules/README.md) | Merge small modules | AUT2-1 (3) | Done |
| [US-2653](../tasks/US-2653-catalog-rules-once/README.md) | Catalog modules: each rule once, `tools/catalog` split | AUT2-1 (2) and (4) | Done |

Not here, in the backlog: AUT2-5 (old reports; the user decides), AUT-3, AUT-4, AUT-8.

Order: US-2648, then US-2649; US-2650 beside them; then US-2652, US-2653 and US-2651.

## Design (binding for the tasks)

### One runner process, several workers (US-2649)

- **The runner stays one process** with one lock, one selection, one aggregate report and one saved list of failures. A worker is a record `{ index, profileName, profileRoot, ports, ... }` made by one function in
  `lib/config.mjs`; the runner passes it to the functions that prepare a profile, start fixture servers and start the product runner.
- **Worker 1 is today's run:** profile `uitest`, folder `.profile`, ports 17865 to 17868, 17700, 19052. Worker *n* gets the name `uitest-<n>`, the folder `.profile-<n>` and the same ports plus 100 × (*n* - 1).
- **Tests learn their worker from the environment.** The runner sets `PERSEPHONE_UITEST_WORKER` for the product runner, and the exported constants of `lib/config.mjs` (`MCP_URL`, `PROFILE_ROOT`, `HTTP_FIXTURE_URL`,
  ports, a new `PROFILE_NAME`) are computed from it when the module loads. A test or helper never writes a port, the profile name or `.profile` itself; a check in the discovery refuses it.
- Fixture servers are started once for each worker, with their own counters. A fixture page takes its origin from its own address, not from a fixed port.
- **No change in `src/main/test-mode/`** makes the recognition of a test instance or its allowed addresses looser.
- **Two phases.** First the modules that may run together: each worker takes the next one, the largest modules (by number of runnable tests) first, so that no long module is left at the end. Then everything that must run
  alone, one after another, on worker 1.
- With `--workers 1` (the default) nothing changes: one phase, the order of today, output as today.
- **Declared at the test:** a test file exports `alone = "<what the computer shares>"` from a fixed list (such as `clipboard`, `foreground`, `native-dialog`, `port-80`, `audio`, `time`). The tag `desktop` implies it for its test.
  A module with both kinds is split into two parts, each with its own app start and its own report folder, only when there is more than one worker.
- **A check instead of a list of paths:** the discovery follows the relative imports of each test file. A file that reaches a helper for a shared thing (`helpers/clipboard.mjs`, ...) or listens on port 80 without `alone` is
  refused with a message that says what to add.
- **Memory:** before the start the runner compares free memory (on Windows also the free commit limit) with what one test app needs and lowers the number of workers with a message; it never goes below 1. A worker above 1 checks
  again before each module and stops taking modules when memory is low.
- **Failures stay where they are:** a failure, a crash, a launch error or a timeout of one module is recorded for that module, and the other workers go on. An environment stop (exit code 3) starts no new module, lets the running
  ones finish and reports the rest as not run.
- **Ctrl+C** stops every product runner that this run started, and nothing else.
- `--keep-open`: only the last stage, which always runs alone on worker 1, so that `--open`, `--attach` and `test:ui:call` keep port 17865. `--attach` and `--open` accept no `--workers`.
- With more than one worker the output of a module is printed as one block when it ends, plus one short line at start and end.

### One kind of test app (US-2648)

`--open` starts the app with the options, Chromium switches and environment of an owned run. The list of switches and the environment have one owner each, used by both ways. Old launcher and client functions without a caller go away.
What a test that needs `launch` says about media and board services is corrected: `launch` now means "restarts the app or starts a second instance".

### `ctx.expect.rejects(fn, { message, code })` (US-2650)

`fn` is a function, so that a call that throws at once counts too. It resolves with the caught error, so a test can look at more. `message` is a string (contained) or a regular expression; `code` is compared exactly. Without a
rejection it fails and shows what the call returned. It is a product feature: types, guide pages and the template follow.

### Coverage (US-2651 to US-2653)

- Before and after, a script lists every test by file and name. Every name that is gone has a line in the task document: moved to, merged into, or removed because of which test.
- When rules are repeated for boards, toolsets and site extensions, the full set stays for one kind and one publish-and-release pass stays for the other two. A test that covers code of one kind only stays.
- A shared helper replaces a copy only when both do the same; a difference is kept or named.

## Notes

### 2026-12-25

- Models: Opus 5.6 owns the epic, Sonnet 5.6 subagents plan, implement and run the completion skills. None of the decisions D1 to D6 of the review applies.
- **The suite had grown much more than the review could see.** The full run of 2026-12-23 had 1,166 results; the regression tests of EPIC-270 to EPIC-286 made it 1,792, and the catalog modules alone went from 30 to about 75 minutes of
  test time. "Each rule once" saved little there: only 2 of 181 catalog tests proved a rule twice.
- **What was measured.** 327 tests in 22 modules, with every catalog module, took 43.5 minutes with two workers; their test time is 81.8 minutes. A mixed selection of 11 modules took 926 s with one worker and 621 s with two, because one
  module of it takes 450 s.
- **What is estimated.** A full run: 85 to 100 minutes with two workers, about 160 minutes with one, and about 3 hours for the same tests before this epic. The numbers come from the run above, the module times in the review and 8.4 s
  for each app start. The next full run is the proof.
- **Where the time went, and what was done:** app starts (128 modules, now 102); two processes for each command of the built-in Git on Windows (`cmd\git.exe` starts `ucrt64\bin\git.exe`; the app now starts the second one itself, and a
  Publish or Release click takes about a fifth less: 11.3 s to 9.3 s, 16.5 s to 12.6 s, 13.9 s to 11.0 s); a cleanup that always waited 10 s for pages that could not go away (8 tests of `core/path-links`; the module took about 210 s and
  takes 57 s now, at scale 2). `latest.md` lists such waits from now on.
- **Coverage.** 1,792 tests before, 1,796 after: 1 removed, 1 merged into another, 3 renamed, 6 new; 1,516 are where they were and the others moved. A script compared names, tags and bodies. The accounts are in US-2651, US-2652 and
  US-2653.
- **Differences from the design:** `alone` counts for a whole file, also when only one test has the tag `desktop`, because tests of one file depend on each other. More than one worker sets `--timeout-scale 2`. The catalog modules became
  eight, not many small ones: each split costs an app start, and two workers balance well with modules up to about 10 minutes.
- **Found by the new runs and fixed:** the test host failed with "fetch failed" when a test had blocked it for more than 5 s (it now opens a connection for each request); a first read after a restart that timed out failed the cleanup
  (caused by US-2650 in this epic); an error notification of one test covered the toolbar of the next one; five waits for Git work had only 10 s.
- **Six tests had been broken since EPIC-284, and nobody had run them:** `US-2615 a partly removed install ...` (the test commands lost the system Git configuration) and five in `editors/switching` ("Failed load", "Failed switch": the
  Log View now reads the line that was meant to make it fail). They are repaired. The first full run can show more of this kind.
- **Not explained:** `US-2622 The filter of the new page list highlights the first match` failed once in the run with two workers and never again (360 repetitions). Explained and fixed in US-2655.
- **Old run folders:** nothing in `integration-test/reports/runs/` was deleted or moved. Three planning agents read reports there before they were told not to open them (read only); the times in US-2653 come partly from there.
- **Decisions made in the owner's place:** the change of the Git program (a few lines, same configuration and environment, measured); `--attach` refuses an app before 5.0.25; `expect.rejects` never accepts an environment stop; the limit of a
  module is 8 minutes instead of 3; lint refuses a test helper that is written twice.
- **Checks at the end:** the last run of all new and rewritten tests, with one test of every other changed file (157 tests, two workers, on a busy computer): 147 passed, 9 failed, 1 skipped (it needs `--desktop`). The causes: a repository
  that needed more than 20 s to be added (it took five tests after it with it), a review list that needed more than 20 s, and the two broken tests of `editors/switching`. After the fixes all of them passed, the Git tests and three new ones
  with `--prod --workers 2`, `editors/switching` and `core/virtual-desktop` on the dev build. typecheck, lint, `guides:check` and `i18n:check` exit 0.
- **Not run:** the clipboard and native-dialog tests that changed (`trees/transfer`, `voice-typing`, `explorer`, `menus`, `html`, `image`, `mermaid`, `tools/clipboard`, `user-answered`, `user-close`): their changes are imports, the `alone` line and one
  `expect.rejects`; Linux; `--app`.
- No bridge change (1.91.0), no new messages. The full UI suite has not run on this code.
