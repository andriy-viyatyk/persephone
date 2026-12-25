# Key files: test host

The UI test runner: test host, test mode, runner protocol and the suite wrapper. Design: [UI test runner](../ui-test-runner.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| UI integration suite: run wrapper, fixtures, tests, reports and runner contract (tests that need their own instance declare `launch`) | `/integration-test/run.mjs`, `/integration-test/test-setup.mjs`, `/integration-test/lib/`, `/integration-test/lib/tls/`, `/integration-test/fixtures/http/browser/`, `/integration-test/fixtures/boards-catalog/`, `/integration-test/fixtures/boards-samples/`, `/integration-test/fixtures/boards/audio/`, `/integration-test/fixtures/boards/voice/`, `/integration-test/fixtures/boards/module-service/`, `/integration-test/fixtures/boards/translate/`, `/integration-test/fixtures/boards/speech/`, `/integration-test/fixtures/capabilities/terminal/`, `/integration-test/fixtures/http/translate/`, `/integration-test/tests/browser/`, `/integration-test/tests/boards/`, `/integration-test/tests/capabilities/`, `/integration-test/tests/published-boards/`, `/integration-test/tests/helpers/boards.mjs`, `/integration-test/tests/helpers/published-boards.mjs`, `/integration-test/README.md`, `/doc/standards/integration-tests.md` |
| Suite wrapper parts: discovery checks, stage and worker plan, one module's run, fixture servers and stop, memory rule, retained-app record, lock | `/integration-test/lib/discovery.mjs`, `/integration-test/lib/schedule.mjs`, `/integration-test/lib/module-run.mjs`, `/integration-test/lib/workers.mjs`, `/integration-test/lib/memory.mjs`, `/integration-test/lib/keep-open.mjs`, `/integration-test/lib/lock.mjs`, `/integration-test/lib/test-environment.mjs` (profile files and environment of a test instance); the worker record (profile, ports) in `/integration-test/lib/config.mjs` |
| Command runner wire types + IPC channels (`RunnerChannel`, the `IExecuteHandle` contract, and the inbound/outbound message unions) | `/src/ipc/runner-channels.ts` |
| Test-host protocol: instance options, configuration encode and decode, startup marker, reporters, run options and `CHROMIUM_SWITCHES` | `/src/ipc/test-host-protocol.ts` |
| Test mode: controller, instance options, console and network log, fixture HTTPS trust, fake media, loopback catalog, local profile | `/src/main/test-mode/`, `/src/main/test-mode/certificates.ts`, `/src/main/test-mode/media-capture.ts`, `/src/main/test-mode/local-app-data.ts` |
| Product test-suite initializer (`--init` argument handling and starter-suite asset copying) | `/src/main/test-mode/arguments.ts`, `/src/main/test-mode/init-suite.ts`, `/assets/test-suite-template/` |
| Test-mode board process sandbox (isolated home/config paths and sanitized process variables by platform) | `/src/main/test-mode/board-process-sandbox.ts`, `/src/main/test-mode/board-process-sandbox-linux.ts`, `/src/main/test-mode/board-process-sandbox-windows.ts` |
| Owned test-window desktop selection and activation-suppression guards (`--desktop`, pre-show placement) | `/src/main/test-mode/desktop-placement.ts` |
| Test-instance browser download destination (`<userData>/test-downloads/`, collision-safe filenames, native Save dialog bypass) | `/src/main/test-mode/downloads.ts` |
| Test-owned global Git config routing for local catalog fixtures (used by catalog and working-copy Git in the explicit test profile) | `/src/main/test-mode/git-config.ts` |
| Test-only published-catalog base selection (ordinary app uses the published source; test instances accept only a validated loopback override) | `/src/main/test-mode/published-boards-catalog.ts` |
| Windows the test runner created (no consent prompt for adoption in them) | `/src/main/test-mode/runner-windows.ts` |
| Test-only update-check release source (a test instance asks only a validated loopback override; the loopback URL rule is shared with the published catalog) | `/src/main/test-mode/update-check.ts`, `/src/main/test-mode/loopback-url.ts` |
| Product test host: MCP client, test windows, session pages, failure bundles, matchers, selection, retries, hooks, reports | `/src/test-host/` |
| Product test-host attached session (`--attach` runs: saves and restores the app's unseen mode, disposes the created test window or checks the selected window's identity) | `/src/test-host/attached-session.ts` |
| Test-runner attention policy: one decision table for `persephone/attention` items, `UnexpectedAttentionError` | `/src/test-host/attention-policy.ts` |
| Product test-host matcher implementation and safe assertion previews | `/src/test-host/expect.ts` |
| Per-attempt failure bundle (page screenshots and bounded, redacted page/console/network diagnostics) | `/src/test-host/failure-bundle.ts` |
| Bounded file-hook contexts, setup extensions, failure capture, and pseudo-results | `/src/test-host/file-hook-run.ts` |
| Test-file hook export validation and per-attempt hook phases, step attribution, and hook logging | `/src/test-host/file-hooks.ts` |
| Product test-host reporters (`json-lines-reporter.ts` owns the stdout event stream, including stream-only fallback events; `human-reporter.ts` owns the console summary) | `/src/test-host/json-lines-reporter.ts`, `/src/test-host/human-reporter.ts` |
| `TestLauncher`: start, attach, stop, restart and second instance of the test app, and its environment | `/src/test-host/launcher.ts` |
| Test-runner whole-value read limit (unbounded default, with explicit caller caps preserved) | `/src/test-host/model-call-options.ts` |
| `ctx.expect.rejects`: what counts as the expected failure | `/src/test-host/expect-rejects.ts` |
| Product test-host async polling matcher adapter and `Expect` / `PollMatchers` types | `/src/test-host/poll-expect.ts` |
| Product test-host shared polling loop (deadline, samples, quiet logging and final wait diagnostics) | `/src/test-host/poll.ts` |
| Test run orchestration: `RunSession` (configuration, launcher, test window), `RunPlan` (file and test order), `runner.ts` | `/src/test-host/run-session.ts`, `/src/test-host/run-plan.ts`, `/src/test-host/runner.ts` |
| Product test-host run summary (status set, labels, totals, failing check and exit code) | `/src/test-host/run-summary.ts` |
| Scoped phase shared by test attempts and file hooks: timeout, context, page baseline, restart wait, failure capture | `/src/test-host/scoped-phase.ts` |
| Matching test stack frames to a source file and formatting displayed paths | `/src/test-host/source-location.ts` |
| One isolated test attempt (context/setup, failure capture, cleanup and source location) | `/src/test-host/test-attempt.ts` |
| File sequencing, runnable selection, file page ownership, afterAll cleanup, and environment stops | `/src/test-host/test-file-run.ts` |
| Attempt aggregation, expected-failure/flaky classification, and result construction | `/src/test-host/test-result.ts` |
| Test-window owner (selects/creates the run window, including named windows, scopes app paths, and validates its live identity) | `/src/test-host/test-window.ts` |
| "The app under test exited": requests race the process exit; an exit the launcher asked for is not a crash | `/src/test-host/app-exit.ts` |
| The rule of `last-failed.json` (which saved failures stay), for the product runner and the suite wrapper | `/src/shared/test-saved-failures.ts` |
