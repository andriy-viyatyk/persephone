# US-2451: No test disappears from a run

Epic: [EPIC-254](../../epics/EPIC-254.md). Findings: AUT-B3, AUT-B4 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

A test file that cannot load always fails the run. A selection of zero tests is an error. An aborted run records every
planned test and keeps it for the next `--rerun-failed`.

## Background

All claims of both findings are confirmed in the code. Files are in `src/test-host/` unless stated.

- `runner.ts` `discover` turns a failed import (also a missing or invalid default export and a bad hook export) into a
  descriptor named `<module import>`. `RunPlan.build` filters it by manifest, `--grep`, rerun list and `test.only`.
- `results.ts` `selectForRerun` expands `<beforeAll>`/`<afterAll>` to the whole file, but not `<module import>`.
- A plan with zero tests still launches the app. `run-summary.ts` `exitCode` then returns 0.
- `runner.ts` builds `report.*` and `last-failed.json` only from collected results. `test-file-run.ts` `markRemaining`
  is called from three of the stop branches. `afterAll` and file-cleanup stops, and every non-environment error, skip it.
- `results.ts` `writeReports` lists `not-run` tests for rerun only on an environment stop.
- **Also found:** `prepareLogDirectory` deletes the whole default `test-results/` folder, with the old
  `last-failed.json`, right after reading it. A later failure or a kill loses the list.
- Exit codes today: 0 pass, 1 failure or setup/argument error, 3 environment stop. No new code is needed.

### The suite wrapper (`integration-test/run.mjs`, `lib/aggregate-report.mjs`)

| Case | Today | Verdict |
|---|---|---|
| Failed import | `discoverTests` lets `import()` throw; `main` prints it, exit 1 | Safe |
| `--area` / `--test` match nothing | `filterByArea` / `selectTests` throw, exit 1, no app | Safe |
| `--rerun-failed`, saved list empty | `selectTests` filters by an empty set and throws "No integration tests matched", exit 1 | Change to exit 0 |
| `--rerun-failed`, all saved names gone | `selectTests` returns `[]`; `main` prints "nothing to run", exit 0 | Hole |
| Product run dies, no `report.json` | `collectModuleReport` catch marks all failed | Safe |
| Product setup failure | `collectModuleReport` fills missing tests as failed | Safe today; step 6 must keep it |
| `afterAll` / `beforeAll` fails | The pseudo-result matches no selected test and is dropped (`if (!result) continue`). `beforeAll` `not-run` tests are not in the rerun list | Hole (`desktop-requirement.test.mjs` has an `afterAll`) |
| Error outside the per-module `try` (`mkdir`, manifest write) after some results | Outer `catch` fills only when `results.length === 0` | Hole |

## Implementation Plan

Write the tests first (step 0) and run them on the unfixed code.

### 0. Tests

New folder `integration-test/tests/tools/test-runner/`:

- `helpers.mjs` — `runProduct(ctx, name, files, args)`. It writes `files` into the `tests/` folder under
  `ctx.fixture("test-runner/<name>")` (the profile is its sibling, so discovery does not walk it), then runs the product runner with `execFile(process.execPath, …)`: the path
  `<repo>/.vite/build/main.js` first only when the executable is `electron`, then `--test <folder>
  --profile rt-<8 random hex> --profile-dir <name folder>/profile --reporter json-lines`, plus `args`. Delete
  `CHROME_DESKTOP` from the child env. Timeout 120 s. Return `{ code, events, folder }`; `events` are the stdout lines
  that start with `{`. A second call can reuse the folder. No existing test runs the product runner, so first check that
  `process.execPath` in the test host starts a nested run (it does).
- `selection.test.mjs`, every test `{ requires: ["launch"] }`:

| Test name | Steps | Failure on unfixed code |
|---|---|---|
| a broken test file fails the run under --grep and test.only | `broken.test.mjs` = `import "./missing.mjs";`, `ok.test.mjs` = `test.only("login", …)`. Run with `--grep login`. Expect code 1 and a failed `test-end` for `<module import>` | code 0, no such event |
| rerun-failed after fixing an import runs the whole file | Run the broken file (code 1). Rewrite it with tests `a`, `b`. Run `--rerun-failed`. Expect `a`, `b` passed, code 0 | code 0, no `test-end` |
| a grep that matches nothing fails before the app starts | Seed `test-results/last-failed.json` with one entry. Run `--grep zzz`. Expect code 1, `run-end.errorSummary` has "No tests matched", `run-start.testWindow` absent, seeded file unchanged | code 0, list emptied |
| rerun-failed with stale names fails and keeps the list | Seed a name that does not exist. Run `--rerun-failed`. Expect code 1, file unchanged | code 0, list emptied |
| rerun-failed with nothing saved exits 0 and writes nothing | Run a passing file. Keep the text of `report.json`. Run `--rerun-failed`. Expect code 0, same `report.json`, no `testWindow` | `report.json` rewritten |
| a run that loses the app keeps every unreached test | `a.test.mjs`: `await ctx.script("process.kill(process.ppid)")`. `b.test.mjs`: two tests. Expect code 1, both `b` tests `not-run` in `report.json` and listed in `last-failed.json` | `b` tests are in neither file |
| a failed setup keeps the old rerun list | Seed the list. Run with `--test-setup ./no-such.mjs`. Expect code 1, file unchanged | list emptied |

The lost-app script kills the renderer's `ppid`, the nested main process. On Linux that parent is a zygote, so the
script climbs its own ancestors to the first one without `--type=` (not run on Linux yet). The environment-stop branches need a
dialog in a second window; they have no own test and share the same single fill point.

### 1. Name the whole-file rule — `test-identity.ts`

```ts
export const MODULE_IMPORT_NAME = "<module import>";
/** A saved name that stands for every test of its file. */
export function isWholeFileName(name: string): boolean {
    return name === MODULE_IMPORT_NAME || name === "<beforeAll>" || name === "<afterAll>";
}
```

### 2. Import failure is a field — `test-file-run.ts`, `runner.ts`, `run-plan.ts`

- `DiscoveredFile` gets `loadFailure?: { error: unknown }`.
- `discover` catch: `discovered.push({ file, tests: [], hooks: {}, loadFailure: { error } })`.
- `RunPlan.build` owns the rule. For a file with `loadFailure`, `selected` is one descriptor
  `{ name: MODULE_IMPORT_NAME, requires: [], run: async () => { throw file.loadFailure.error; } }`. No filter applies,
  and it does not count for `hasOnly`. Only files under `--test` are discovered, so this stays inside what the user chose.
- The name in `report.*`, `last-failed.json` and JSON lines stays `<module import>`.

### 3. Rerun and manifest — `results.ts`, `test-selection.ts`

- `selectForRerun`: replace the two-name condition with `isWholeFileName`. A saved name whose file has `loadFailure` is
  not stale (`continue`); the plan keeps that file anyway.
- `assertManifestIdentitiesExist`: ignore missing identities of files that have `loadFailure`.

### 4. Zero tests and nothing to rerun — `runner.ts`

- After `RunPlan.build`, before `new RunSession`:
  `if (plan.selectedCount === 0) throw new Error(...)`. Text: `No tests matched the selection in <testPath>.` plus
  ` (--grep <pattern>)`, or for `--rerun-failed` ` None of the saved failed tests exist; run the whole suite.`
  This is a setup failure: exit 1, in the report and in `run-end.errorSummary`. No app is launched or attached.
  Remove the `console.warn("No saved failed tests were discovered…")` line.
- Before the main `try`, a function `nothingToRerun(configuration)`: true when `rerunFailed`, the saved list is empty
  and no discovered file has `loadFailure`. Any error returns false, so the main path reports it. When true, print
  `No failed tests are saved in <file>; nothing to run.` (json-lines: `run-start` with `testCount: 0` and `run-end`
  with zero totals), return 0, write nothing.

### 5. One fill point, and keep the old list — `run-plan.ts`, `runner.ts`, `results.ts`, `test-file-run.ts`

- Replace `RunPlan.unreached(fromIndex, results)` with `markNotRun(results, reason)`: it pushes a `not-run` result for
  every planned test without a result.
- `runner.ts` `finally`, right after `attached.dispose`:

```ts
plan?.markNotRun(results, setupFailure ? errMessage(setupFailure) : environmentStop ?? "The run ended before this test.");
```

- `test-file-run.ts`: delete the function `markRemaining` and its three calls. Keep the `not-run` push for the
  interrupted test.
- `json-lines-reporter.ts` `completeUnreached`: results are now complete, so remove the `reason` parameter and the
  `?? not-run` fallback.
- `results.ts` `writeReports`: the rerun list is `isFailing(result) || result.status === "not-run"`. New option
  `keepRerunList`; the runner passes `!plan?.selectedCount`. Rule: only a run that planned tests replaces the list.
- `results.ts` `prepareLogDirectory`: create the folder; when `replaceDefault`, remove every entry except
  `last-failed.json`.

### 6. Suite wrapper

- `lib/aggregate-report.mjs` `collectModuleReport`:
  - The product now returns `not-run` results after a setup failure. When `report.setupFailure` is set, map each to
    `skipped` (if `skipReason(item, target)`) or `failed`. Without this the wrapper drops them from its rerun list.
  - Keep a failed `<beforeAll>`/`<afterAll>` item as an entry `{ file, name: item.name, requires: [] }`.
  - Find missing tests by identity, not by `results.length < selected.length`.
- `writeAggregateReport`: rerun list is `failed` or `not-run`.
- `run.mjs` `selectTests`: an empty saved list returns `[]` (print `No failed tests are saved; nothing to run.`,
  exit 0, no reports written). A saved hook name selects all tests of its file. All saved names gone throws (exit 1).
- `run.mjs` outer `catch`: fill every selected test that has no result, not only when `results.length === 0`.

### 7. Documentation

- `assets/guides/agents/web-app-tests/run-options.md`: exit codes (0; 1 includes a load failure and zero selected
  tests; 3 environment stop), `--rerun-failed` with nothing saved.
- `.../web-app-tests/file-hooks.md` "Reruns and diagnostics": whole-file names include `<module import>`.
- `.../web-app-tests/attached-runs-and-results.md` "Triage": a file that cannot load, the `not-run` rule after an abort,
  when `last-failed.json` is left as it was. Keep the page under 20,000 characters.
- `doc/standards/integration-tests.md` and `integration-test/README.md`: the same rules and the wrapper's rerun cases.
- `call-boundary-and-examples.md` stays correct.

### Checklist

- [x] Step 0: tests written, each fails on the unfixed code
- [x] Steps 1-5: product runner
- [x] Step 6: wrapper, checked with the commands below
- [x] Step 7: docs, `npm run guides:check`

### Results

Before the fix (`--area tools/test-runner`), all 7 tests of `selection.test.mjs` failed, in table order:

```
Expected 0 toBe 1.
Expected [] toEqual ["0": ["0": "a", "1": "passed"], "1": ["0": "b", "1": "passed"]].
Expected 0 toBe 1.
Expected 0 toBe 1.
Expected "{... "runAt": "2026-12-22T03:20:21.920Z" ... "passed": 0 ...}" toBe "{... "runAt": "2026-12-22T03:20:14.321Z" ... "passed": 1 ...}".
Expected [] toEqual ["0": ["0": "b1", "1": "not-run"], "1": ["0": "b2", "1": "not-run"]].
Expected "{ "version": 1, "failed": [] }" toBe "{"version":1,"failed":[{"file":"kept.test.mjs","name":"kept"}]}".
```

After the fix: all 7 passed in two runs. The other 5 failures of the area are `assertions.test.mjs`, which belongs to
US-2450. `npm run typecheck` passed; `npx eslint` on the changed files reported no errors (`integration-test/` is
ignored by the config); `npm run guides:check` passed.

Wrapper proof: empty saved list exit 1 before, 0 after; all names gone exit 0 before, 1 after. A temporary module
with a throwing `afterAll` gave exit 1 and saved `<afterAll>`, and `--rerun-failed` ran both of its tests again.

### Wrapper proof (no app is launched)

Back up `integration-test/reports/last-failed.json` first and restore it after.

```powershell
'{"version":1,"failed":[]}' | Set-Content -Encoding ascii integration-test/reports/last-failed.json
npm run test:ui -- --rerun-failed; $LASTEXITCODE   # before: 1, after: 0
'{"version":1,"failed":[{"file":"tests/x/y/z.test.mjs","name":"gone"}]}' | Set-Content -Encoding ascii integration-test/reports/last-failed.json
npm run test:ui -- --rerun-failed; $LASTEXITCODE   # before: 0, after: 1
```

The hook and outer-`catch` changes are checked by reading the code and by one temporary throwing `afterAll`.

## Concerns (resolved)

- **Files with no tests or an invalid descriptor:** `validateTestDescriptors` and `readFileHooks` already throw inside
  the `discover` try. They are load failures and follow the same rule. No extra code.
- **Nothing failed last time:** exit 0, write nothing. A broken file still runs and fails.
- **Stale names:** exit 1, the list stays. A full run replaces it.
- **Ctrl+C or a kill:** `src/test-host` and `src/main/test-mode` handle no signals, so no final report is written. Do
  not add signal handling. Step 5 keeps the old `last-failed.json` on disk. `tests.log` holds completed tests.
- **All planned tests skipped** (tags): not zero selection; exit 0 as today.
- **Environment stop in the last `afterAll`:** all tests have results; the rerun list can be empty. The exit code 3 and
  the report still show the stop.
- **`not-run` after `beforeAll failed`** is now also listed for rerun. `<beforeAll>` already selects the whole file.
- **Scope:** no `RunLedger` refactoring (review item, later).
- **Overlap with US-2450:** it changes `expect.ts`, `poll-expect.ts`, `test-attempt.ts`, `file-hook-run.ts` and the
  lifetime class. This task changes none of them. `test-file-run.ts` and a shared `tools/test-runner/helpers.mjs` are
  the possible meeting points.
- No new catalog messages, no `window.persephone` change.

## Acceptance Criteria

- A file that cannot load fails the run under `--grep`, `test.only`, `--rerun-failed` and `--test-selection`.
- `--rerun-failed` after the fix runs every test of that file.
- Zero selected tests: exit 1, a clear message, no app. Nothing saved: exit 0, nothing written.
- After any abort that the runner sees, every planned test is in the report and in `last-failed.json`.
- A run without a plan, or killed, leaves the old `last-failed.json`.
- The wrapper passes the four cases marked "Hole" or "Change" in the table.
- The new tests pass: `npm run test:ui -- --area tools/test-runner --keep-open`.

## Files Changed

| File | Change |
|---|---|
| `src/test-host/test-identity.ts` | `MODULE_IMPORT_NAME`, `isWholeFileName` |
| `src/test-host/test-file-run.ts` | `loadFailure` field; remove `markRemaining` |
| `src/test-host/run-plan.ts` | keep broken files; `markNotRun` |
| `src/test-host/runner.ts` | discover field, zero and empty-rerun checks, one fill point |
| `src/test-host/results.ts` | rerun expansion, rerun list rules, folder cleanup |
| `src/test-host/test-selection.ts` | manifest check for broken files |
| `src/test-host/json-lines-reporter.ts` | remove the fallback |
| `integration-test/run.mjs`, `lib/aggregate-report.mjs` | wrapper holes |
| `integration-test/tests/tools/test-runner/` | `helpers.mjs`, `selection.test.mjs` (new) |
| Guides and developer docs in step 7 | text |

No change: `run-summary.ts`, `test-attempt.ts`, `file-hook-run.ts`, `file-hooks.ts`, `human-reporter.ts`,
`run-session.ts`, `attached-session.ts`, `launcher.ts`, `src/main/test-mode/`, `src/ipc/test-host-protocol.ts`.
