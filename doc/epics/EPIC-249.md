# EPIC-249: Test host and test mode

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **5.3** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§4, Phase 5).
The web-app test runner (`src/test-host/`), its app-side test mode (`src/main/test-mode/`) and the CDP test features
(`src/main/cdp/`) arrived as small files, but their plumbing is repeated one level down: two hand-rolled per-key
queues next to `KeyedSerialQueue`, three URL-pattern compilers, test-target state restored on every raw CDP command,
about 12 run fields threaded through every phase function and the current MCP client re-read with
`launcher.client ?? client` at each use, an 80-line `finally` in `runner.ts` that tears down the attached session and
prints the human report, timeout numbers (28 s, 595 s, `?? 3000`) with no stated reason, and test-instance options
spelled and parsed in three places.

Findings: AUT-3, AUT-8, AUT-9, AUT-10, AUT-11 (area report
[05](../reviews/archive/refactoring-2026-12/05-automation-test-runner.md)). Builds on EPIC-234 (call policy, `_meta`),
EPIC-240 (`BrowserTestRun`, the runner's one-call release) and EPIC-241 (`selectTargets`, `runOnLocator`).

## Goals

- **AUT-3:** the CDP test features use `KeyedSerialQueue`; one `compileWirePattern` owns URL-pattern validation and
  the exact-vs-glob string rule; route and init-script state is restored once per attach, not on every `cdpSend`;
  the debugger attach/detach lifecycle leaves the test-features module (now `cdp-lifecycle.ts`, see Notes) and the
  remaining module is named for what it is.
- **AUT-10:** one commented timeout constants block per layer: automation (shared by the renderer automation and the
  main CDP waits and downloads, tied to the `call` limit) and test host (`Timeouts` fields required, no unscaled
  `??` fallbacks, `scaleTimeout` used for user timeouts). Values stay as they are.
- **AUT-11:** `src/ipc/test-host-protocol.ts` owns the test-instance options (build and parse), the log file names and
  the host configuration type; main parses instance options once; one option table drives detection and parsing of
  controller arguments; the virtual-desktop probe moves out of the test-mode desktop placement.
- **AUT-8:** a `RunSession` (configuration, timeouts, setup, log, output directory, test window, launcher, `client`
  getter) replaces the hand-threaded fields; a `RunPlan` computes the selection once; `runAttempt` and `runFileHook`
  share one scoped-phase skeleton; one `DEFAULT_TEST_TIMEOUT_MS`.
- **AUT-9:** `run-summary.ts` owns the status list, labels, totals, the failing predicate and the exit code;
  `HumanReporter` beside `JsonLinesReporter`; `AttachedSession` owns the attached unseen-mode baseline and the test
  window disposal.
- **No behaviour change:** CLI flags and their error messages, the JSON-lines format (version 1), the console summary
  lines, the exit codes 0/1/3, `tests.log` events, `ctx` and the `--test-setup` signature, route glob and
  `waitForResponse`/`waitForURL` exact-string semantics, and every documented default and ceiling stay as they are.
  `--attach` against an older app keeps working.

## Design

Each task document names the owner of every new rule (guardrail 4). Placement decided at epic level:

- **Automation timeouts:** a shared module (both `src/main/cdp/` and `src/renderer/automation/` read it), whose
  ceilings are derived from the `call` limit constant that EPIC-234's call policy already uses, so the "why 28 s / why
  595 s" is stated once.
- **Test-host timeouts:** `src/test-host/timeouts.ts` stays the owner (`createHostTimeouts`, `scaleTimeout`).
- **Test-instance protocol:** `src/ipc/test-host-protocol.ts` (already shared by main and the host).
- **Run plumbing:** new `src/test-host/run-session.ts`, `run-plan.ts`, `run-summary.ts`, `human-reporter.ts`,
  `attached-session.ts` (final names in the task documents).
- No new protocol code (guardrail 1), no `window.persephone` change (no bridge bump), no catalog messages.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2399](../tasks/US-2399-cdp-test-feature-primitives/README.md) | CDP test features: shared queue, one URL-pattern compiler, restore on attach (AUT-3) | Done |
| [US-2400](../tasks/US-2400-timeout-constants/README.md) | Timeout constants per layer (AUT-10) | Done |
| [US-2401](../tasks/US-2401-test-instance-protocol/README.md) | Test-instance options and protocol in one place (AUT-11) | Done |
| [US-2402](../tasks/US-2402-run-session-and-plan/README.md) | `RunSession`, `RunPlan` and one scoped-phase skeleton (AUT-8) | Done |
| [US-2403](../tasks/US-2403-runner-summary-and-reporters/README.md) | Run summary, human reporter and attached session (AUT-9) | Done |

Implementation order: US-2399 → US-2400 → US-2401 → US-2402 → US-2403 (US-2402 and US-2403 both edit `runner.ts`;
US-2400 edits the test-host fallbacks that US-2402 moves).

## Notes

### 2026-12-11
- Epic created. Planning and implementation by Sonnet subagents (D6); Claude reviews and verifies.
- US-2399: the attach/detach lifecycle moved to a new `src/main/cdp/cdp-lifecycle.ts` instead of into `cdp-service.ts`
  (guardrail 3: god files only shrink; `cdp-service.ts` went from 350 to 325 lines). Restore once per attach is keyed
  on a new `CdpTarget.attachGeneration` counter. `cdp-browser-test-methods.ts` is renamed
  `cdp-page-test-features.ts`. Live check: an init script and a route survive, restore runs once per generation and
  again after `browser:cdp-detach`. Pre-existing gap recorded as US-2404 (first navigation after a detach loads
  without init scripts).
- US-2400: `src/shared/automation-timeouts.ts` owns the automation limits (28 s = 30 s bridge window − 2 s; 595 s =
  600 s call cap − 5 s). One accepted behaviour change: `ctx.waitFor` / `expect.poll` user timeouts now go through
  `scaleTimeout`, so a timeout of 0 stays 0 instead of becoming 1. Three behaviour-changing follow-ups went to the
  backlog ("Automation timeout follow-ups").
- US-2401: lazy parse-once memo for instance options; one option table for controller flags. Accepted change: the
  table makes `--log`, `--log-dir` and `--rerun-failed` count as controller flags (before, they were parsed but not
  detected). Without `--test` they now reach the generic profile-error dialog like the other flags (US-2405).
- US-2402: `RunSession` (`run-session.ts`), `RunPlan` (`run-plan.ts`) and `openPhase` / `ScopedPhase`
  (`scoped-phase.ts`); `launcher.client ??` now appears only in `RunSession`. Implementation deviations kept
  behaviour: `waitRestartThenCapture` also returns `captureError` (the hook and the attempt put the restart note and
  the capture error in different places), and `runFileHook` keeps its "skip the wait without a baseline or output
  directory" condition. Verified with a scratch suite (pass, assertion failure, skip, expected failure, unexpected
  pass, flaky with `--retries 1`, failing `beforeAll`) in five modes (human, `--rerun-failed`, `--reporter
  json-lines`, `--summary-only`, `--grep`): console lines, JSON-lines, `tests.log`, reports and exit codes match the
  baseline apart from ids and durations.
- US-2403: `run-summary.ts` (status list, labels, `totals`, `isFailing`, `exitCode`), `HumanReporter`
  (`human-reporter.ts`), `AttachedSession` (`attached-session.ts`); `JsonLinesReporter` owns the started/ended keys
  and `completeUnreached`. `runner.ts` went from 227 lines at the start of the epic to 135. Same scratch-suite
  comparison as US-2402: identical apart from ids, durations and timing noise.
- Verification at epic end: `npm run typecheck` and `npm run lint` clean; `npm run build-prod` succeeds; full UI suite
  610 passed, 5 failed, 13 skipped. On rerun, links and mermaid passed (flaky). The other three are known: catalog
  and terminal are US-2324 (terminal now reports "Folder not found", wording since US-2318), and settings-page is
  US-2390. `--attach` run of `core/smoke` and `core/unseen-mode`: the minimized-page visibility test is flaky in
  attach mode at the same rate on HEAD (US-2406). The shipped starter suite (`assets/test-suite-template`) passes on
  the prod build.
- Completion: `/review` found no blockers (two import-order and declaration-order nits fixed, two documentation gaps
  fixed by `/document`); `/userdoc` found no guide statement made wrong; no catalog messages changed.
