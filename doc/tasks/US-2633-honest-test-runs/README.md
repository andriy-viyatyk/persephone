# US-2633: Test runs say what happened

Epic: [EPIC-284](../../epics/EPIC-284.md). Findings: AUT2-B5, AUT2-B8, AUT2-B9 in [06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).

## Goal

A crash of the tested app is reported as a crash, at once. A saved failure is removed only when it passed or no longer exists. Git commands of tests do not use the user's Git configuration.

## Background

Two runners. The **product runner** is `src/test-host/` (users run it on their own sites). The **suite wrapper** is `integration-test/run.mjs` + `lib/`; it starts one product run per module.
The wrapper already imports TypeScript from `src/shared/` (`platform.ts`, `test-requirements.ts`), and test files do too (Electron's Node strips types). So both can share one `.ts` file without imports.

### Cause of B5 (crash reported as timeout)

- `McpClient` (`src/test-host/client.ts`) gets the child state from `TestLauncher` (`launcher.ts`), but only `connect` races its exit. `rawCall` does not.
- The SDK does not reject a pending request when the server process dies. The call ends at its request timeout (30 s). Later calls say `fetch failed`.
- `rawCall` is the single way to the app for `call`, `callText`, `set`, `image`, `script.result` and the setup adapter. Only `listTools` and `connect` are beside it.
- Exits that are asked for: all go through `TestLauncher.stop()` (end of run, `ctx.restartApp()`, the runner's own kill). `stop()` sends `window.close` through the client, so the app exits while
  that call is pending. `launchSecondInstance` is another process. `--keep-open` uses `retain()`, no exit. The app never relaunches itself (no `app.relaunch` in `src/main`). Attached runs have no child.
- A test that quits the app on purpose: `shell/lifecycle/lifecycle.test.mjs` does it with a delayed `electron.app.quit()`; no call is pending and `restartApp` follows. No test has a call pending at an exit,
  except `selection.test.mjs` "a run that loses the app …" (a deliberate kill).
- `app-main.log` is written by the launcher when `configuration.logDirectory` is set: every owned run except one with `--log <file>` (default `test-results/` and `--log-dir` both set it).

### Cause of B8 (failure list lost)

- Product: `writeReports` (`results.ts`) writes `last-failed.json` from the results of this run only. The wrapper does the same in `writeAggregateReport` (`lib/aggregate-report.mjs`).
- `selectForRerun` calls a saved entry "stale" when its file is not in the discovered set, also when the file is only outside the folder given to `--test`.
- "None of the saved tests exist": the product runner throws `No tests matched …` and keeps the list; `selectTests` (`run.mjs`) throws and keeps the list. Both repeat this on every rerun.
- The wrapper saves only `failed` and `not-run`: an `unexpected-pass` is lost.
- A wrapper run that is refused by `.runner.lock` goes to the outer `catch`, marks every selected test failed and overwrites `latest.md` and `last-failed.json` of the run that is still active.
- `lib/report.mjs` still has an unused `writeReports` that writes the list a third way, and an unused `captureFailure`. Only `saveScreenshot` is imported (by `call.mjs`).

### Cause of B9 (user's Git configuration)

Spawns of git in `integration-test/`:

| File | Environment today |
|---|---|
| `tests/helpers/git-catalog.mjs` `git()` (used by `board-publish.mjs`, `catalog-items.mjs`, `git-http.mjs` and about 20 test files) | user's |
| `tests/helpers/git-http.mjs` `uploadPack` (`git upload-pack`) | user's |
| `tests/tools/git/helpers.mjs` `gitIn()` | global `/dev/null`; system applies |
| `tests/tools/git/git-tree.test.mjs` (two places), `git-models.test.mjs` (`fast-import`), `file-diff-revisions.test.mjs` | user's |
| `tests/tools/git/git-user-settings.test.mjs` (`hash-object`), `tests/editors/compare/compare.test.mjs` | user's |
| `tests/boards/rest-client/helpers.mjs` (`git --exec-path`) | user's; reads no configuration, stays |
| `run.mjs` `prepareTestGitConfig` (`git config --file`) | touches only that file, stays |

The app under test: `src/main/git/git-binary.ts` removes every inherited `GIT_*` variable and sets `GIT_CONFIG_GLOBAL` to `.profile/test-gitconfig`, so the user's global file is not read. The **system**
file still is (on Windows it holds `credential.helper=manager`; it can hold `commit.gpgsign` or `core.hooksPath`). Catalog Git already passes `core.hooksPath=` (`CATALOG_CONFIG`).
`--open` / `--attach` apps are not test instances and use the user's configuration; all catalog tests require `launch` and are skipped there.

## Implementation plan

### 1. New `src/test-host/app-exit.ts` (owner of "the app exited")

```ts
export interface AppProcess { exit: Promise<unknown>; exited?: string | number | null; stopRequested?: boolean; logFile?: string; crash?: AppExitedError }
export class AppExitedError extends Error {}
export function describeExit(exited: string | number | null | undefined): string;
export function untilAppExit<T>(app: AppProcess | undefined, during: () => string, operation: () => Promise<T>): Promise<T>;
```

- `describeExit`: a string is `signal SIGSEGV`; a number is `code 1`; from `0x80000000` up add hex: `code 3221225477 (0xC0000005)`.
- Crashed means `exited !== undefined && !stopRequested`.
- Message, built once and kept in `app.crash`, so every later call throws the same text:
  `The app under test exited (code 1) during <during()>. Its output is in <logFile>.`
  Use `before <during()>` when the app was already dead when the first call that noticed it started. Without `logFile`: `Its output was not saved (--log writes no app-main.log).`
- `untilAppExit`: no `app` → `operation()`. Crashed → throw at once, without starting. Else race `operation()` with `app.exit`; when the exit comes and `stopRequested`, keep waiting for the operation.
- When the operation **rejects** and `!stopRequested`: wait up to `APP_EXIT_SETTLE_MS` (1000, new in `timeouts.ts`) for `app.exit` (the socket error can arrive before the process event). Exited → crash error,
  else the original error. A call that resolved first keeps its real reply, also an `isError` reply.
- Move `settlesWithin` from `launcher.ts` to this file and import it back.

### 2. `client.ts`

- The constructor's third parameter becomes `AppProcess`.
- `rawCall`: `return untilAppExit(this.child, () => formatStep("call", path, args, this.redactor), async () => { …today's body, including the "not healthy" check… });`
  The crash check must come before `if (!this.client)`: `stop()` closes the client of a dead app and later calls must still say "exited".
- `listTools`: the same wrapper with `() => "listTools"`.
- `connect`: keep the texts, use `describeExit`.
- An older client after a restart: its state has `stopRequested`, so it answers `MCP connection is not healthy.` as today.

### 3. `launcher.ts`

- `ChildState` extends `AppProcess`; in `start()` set `logFile = logDirectory ? path.join(logDirectory, TEST_APP_LOG_FILE) : undefined`.
- `stop()`: first line after taking `this.child`: `if (state && state.exited === undefined) state.stopRequested = true;`. A dead app keeps `stopRequested` false.
- The "exited before MCP connected" message uses `describeExit`.

### 4. `context-operations.ts`, `poll-expect.ts`

- `safeOperationError`: `if (error instanceof AppExitedError) return redactor?.scrub(error.message) ?? error.message;` before the `failureText` rule (a crash during a sensitive call must not be hidden).
- `retryReadError` in `waitFor` and in `runPoll`: also `false` for `AppExitedError`. A dead app cannot answer later.

No change to `runner.ts` flow: the next test file fails at its page baseline with the crash error, which becomes `setupFailure`, and `markNotRun` gives it as the reason.
In the suite, `collectModuleReport` turns this into failed tests with that message.

### 5. New `src/shared/test-saved-failures.ts` (owner of the list rule; no imports, erasable syntax only)

```ts
export const MODULE_IMPORT_NAME = "<module import>";
export function isWholeFileName(name: string): boolean;   // <module import>, <beforeAll>, <afterAll>
export function updateSavedFailures(input: {
    saved: readonly { file: string; name: string }[];
    results: readonly { file: string; name: string; status: string }[];
    completed: boolean;                                    // no setup failure and no environment stop
    keyOf(item: { file: string; name: string }): string;
    testsOf(file: string): readonly string[] | "gone" | "unknown";
}): { failed: { file: string; name: string }[]; notRun: number; gone: { file: string; name: string }[] };
```

`failed` = saved entries that stay, plus every result of this run with `failed`, `unexpected-pass` or `not-run`; no duplicates (`keyOf`). `notRun` = number of saved entries that stay and are not in that
second group. Rule for each saved entry (first match wins):

| Saved entry | In this run | Result |
|---|---|---|
| any | failed / unexpected-pass / not-run | stays (from the results) |
| `testsOf` = `gone` (file does not exist) | any | leaves, listed in `gone` |
| `testsOf` = `unknown` (outside the `--test` folder, or the file cannot load) | | stays |
| normal name not in `testsOf` (file loads, test deleted or renamed) | | leaves, listed in `gone` |
| normal name | passed / flaky / expected-failure | leaves |
| normal name | skipped, or no result (`--grep`, `test.only`, manifest, `--test` sub-folder) | stays |
| whole-file name | `completed`, every test of the file has a result, none failing or not-run, at least one passed | leaves |
| whole-file name | anything else (narrowed, all skipped, run cut short) | stays |
| duplicate entries | | one |

A skipped test under a whole-file entry does not keep that entry (else a test behind a missing `--with` tag would keep it for ever).

`src/test-host/test-identity.ts`: import and re-export `MODULE_IMPORT_NAME` and `isWholeFileName` from here (delete the local copies). Extension: `../shared/test-saved-failures.js`.

### 6. Product runner: `results.ts`, `runner.ts`, `human-reporter.ts`

- `results.ts`
  - One exported `testsOf(discovered)` returning the function above: file found → its test names, or `unknown` when it has `loadFailure`; else `fs.statSync`: `ENOENT` / `ENOTDIR` → `gone`,
    anything else (exists, or cannot be read) → `unknown`.
  - `selectForRerun`: `stale` only when `testsOf` is `gone` or the name is not in it. A file outside the discovered set that exists is neither stale nor selected.
  - `writeReports`: replace `keepRerunList` with `rerunList?: { testsOf }`. When set: read the old list (missing file = empty), call `updateSavedFailures` with `testIdentityKey` and
    `completed: !setupFailure && !environmentStop`, write `failed` with `normalizeTestFile`. A list that exists and cannot be read or parsed is **not** overwritten; print one warning.
    Return `{ savedNotRun }`. When `notRun > 0` add to `report.md` (after the totals line) `N saved failures were not part of this run; they stay in last-failed.json.` and to `report.json` `savedNotRun: N`.
- `runner.ts`
  - `allGone` = `--rerun-failed`, the saved list is not empty, and `selectForRerun` found every entry stale.
  - `rerunList` is given when `plan?.selectedCount || allGone`. A run that planned nothing for another reason, or failed before planning, keeps the list (unchanged).
  - `noTestsMessage` for `allGone`: `None of the saved failed tests exist any more; the list was cleared. Run the whole suite.` The run exits 1 once; the next `--rerun-failed` says nothing to run, exit 0.
  - When the plan is empty and `rerun.selected` is empty but not `allGone` (all saved are outside this folder): `No tests matched …` plus `The saved failed tests are not in this folder.`
  - Pass `savedNotRun` to `human.runEnd`.
- `human-reporter.ts`: print the same sentence before the `Results:` line.

One list per results folder. Runs over different folders that share one `--log-dir` keep each other's entries; `--log <file>` writes no list.

### 7. Suite wrapper: `run.mjs`, `lib/aggregate-report.mjs`, `lib/report.mjs`

- `writeAggregateReport(results, { …, tests, runId, root = REPORT_ROOT })`: all files are written under `root`. **Add `root` first and alone** (see Tests).
  - Build the list with `updateSavedFailures`: `keyOf` = `relativeIdentity`, `testsOf` from `tests` (all discovered; a file with no discovered test = `gone`). Missing old list = empty; unreadable = keep and warn.
  - `gone` for the report section comes from this function (remove the `gone` option and `options.gone`). Add the `savedNotRun` line to `latest.md`, `latest.json` and the console.
  - Write the same report also to `<root>/runs/<runId>/report.md` and `report.json` (`mkdir` first). Screenshot paths there get the prefix `../../`, in the Markdown links and in `failure.screenshots`.
    Build the Markdown and the payload with a function of that prefix.
- `collectModuleReport`: no change.
- `run.mjs`
  - Pass `tests: discovered` and `runId` to `writeAggregateReport` (hoist `discovered`).
  - `selectTests`: use `isWholeFileName`. When no saved entry exists any more, first write `{ "version": 1, "failed": [] }` to the list, then throw
    `None of the saved failed tests exist any more; the list was cleared. Run the whole suite.`
  - `acquireLock` moves out of the main `try`: when it fails, print the message and exit 1; write no report and no list.
  - Stale lock: on `EEXIST` read the file; when `pid` is a positive integer and `pidIsAlive(pid)` is false, unlink, print `Removed the lock of a run that ended (process N).` and try `open(…, "wx")` once more.
    Alive (also a reused id), empty or unreadable → today's message, plus `Process N is running (lock of <startedAt>).` when known. A live process is never treated as stale.
  - Remove the unused `options.selection` line.
- `lib/report.mjs`: keep only `saveScreenshot` (delete `markdown`, `fenced`, `atomicWrite`, `captureFailure`, `writeReports`).

### 8. Git in tests

- New `integration-test/tests/helpers/git.mjs`:

```js
export function testGitEnv(extra = {}) // process.env without any GIT_* key, plus:
// GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL=/dev/null, GIT_CONFIG_SYSTEM=/dev/null (works with Git for Windows),
// GIT_TERMINAL_PROMPT=0, GIT_EDITOR=true, GIT_SEQUENCE_EDITOR=true,
// GIT_AUTHOR_NAME / GIT_COMMITTER_NAME="Persephone UI Test", GIT_AUTHOR_EMAIL / GIT_COMMITTER_EMAIL="uitest@example.invalid",
// GIT_CONFIG_COUNT=1, GIT_CONFIG_KEY_0=init.defaultBranch, GIT_CONFIG_VALUE_0=main, then `extra`.
export function git(args, options = {}) // execFileSync("git", args, { encoding: "utf8", stdio: ["ignore","pipe","pipe"], ...options, env: testGitEnv(options.env) }); returns the raw text
```

  With no global and system file, signing is off and there is no user hooks folder. The environment is built at each call. No test asserts the author of a test-made commit.
- `helpers/git-catalog.mjs` `git()`: `return runGit(args, options).trim();` (same export, no caller changes).
- `helpers/git-http.mjs` `uploadPack`: `env: testGitEnv(protocol ? { GIT_PROTOCOL: protocol } : {})`.
- `tools/git/helpers.mjs` `gitIn`: use `git(args, { cwd: folder })`; delete `GIT_ENV`. Keep the local `git config` lines (the app under test reads them).
- `git-tree.test.mjs`, `git-models.test.mjs` (`fast-import` keeps `input` and `stdio`), `file-diff-revisions.test.mjs`, `git-user-settings.test.mjs`, `compare.test.mjs`: replace `execFileSync("git", …)` with `git(…)`.
  Keep their local `user.*` settings: the app commits with them.
- `run.mjs` `prepareTestGitConfig`: also write into `test-gitconfig` (a global value beats the system file, and repository configuration still beats it):
  `commit.gpgsign=false`, `tag.gpgSign=false`, `core.hooksPath=<profile>/test-git-no-hooks` (create the empty folder), `credential.helper=""` (empties the helper list, so the app never uses stored logins).
  No product change.

### 9. Strict list

- `src/test-host/url-redaction.ts`: add the overload `export function redactUrl(value: string): string;` before the `unknown` one. This fixes the only `strictNullChecks` error of the folder
  (`failure-bundle.ts`, `redactText`).
- `scripts/typecheck-strict.mjs`: add `"src/test-host"`.

### 10. Documents

- `assets/guides/agents/web-app-tests/attached-runs-and-results.md`: the list rule (stays / leaves), the line about saved failures not run, the crash error and `app-main.log`.
- `assets/guides/agents/web-app-tests/run-options.md`: `--rerun-failed`: entries outside the folder stay; when none exists, exit 1 once and the list is cleared.
- `doc/standards/integration-tests.md`: stale lock is removed by itself; reports also in `reports/runs/<run-id>/`; the Git helper and the four `test-gitconfig` values; `--open` / `--attach` use the user's Git.
- `integration-test/README.md` (Reports, `--rerun-failed`), `.claude/skills/ui-tests/SKILL.md` step 5 (a green narrowed rerun keeps the other failures).
- `doc/architecture/ui-test-runner.md`: one sentence each for `app-exit.ts` and `test-saved-failures.ts`.

## Concerns

| Concern | Decision |
|---|---|
| A test quits the app through a call that is pending | Its reply wins when it arrives first. Else it failed today too (timeout or `fetch failed`); now it says `exited (code 0)`. No special case. |
| Should a crash stop the run like an environment stop | No. Later tests of the same file fail at once with the same text, and `restartApp` can still recover. |
| 1 s wait after a transport error with a live app | Only on rejected calls (timeouts, socket errors). Accepted. |
| A file that only cannot be reached (share offline) | Only `ENOENT` / `ENOTDIR` mean gone. |
| Two runners start on one stale lock at the same time | The window is a few milliseconds and needs two manual starts. Accepted. |
| `core.hooksPath` in the app's test config | Repository configuration wins; tests with a hook set it locally (`createRepository`). Run the hook tests (below). |
| `credential.helper=""` | No test uses stored logins; catalog remotes are local folders or loopback without authentication. |
| `--attach` / `--open` and Git | Not isolated; documented. Backlog. |

## Tests

Order for each bug: write the test, run it on the unfixed code, see the named failure, fix, run again. Record both here. New nested runs use `runProduct` (`tools/test-runner/helpers.mjs`), own profile and port.
The kill script only calls `process.kill` on the nested app's main process: no error box, nothing of the user is touched.

**B5 — new `tests/tools/test-runner/app-exit.test.mjs`** (move `KILL_OWN_APP` from `selection.test.mjs` into `helpers.mjs` and import it in both), `requires: ["launch"]`

- `a crash of the app fails the waiting call at once and names the exit`
  Files: `a.test.mjs` with test 1 `await ctx.script(KILL_OWN_APP)` and test 2 `await ctx.waitFor("pages.all", () => true, { retryErrors: true, timeout: 60000 })`; `b.test.mjs` passing.
  Assert: both `a` results match `/The app under test exited \((code \d+|signal \w+).*\) (during|before) /` and contain the path of `test-results/app-main.log`; test 2's error equals test 1's;
  both `durationMs < 15000`; `b` is `not-run`; `run-end.errorSummary` contains `exited`.
  Unfixed: test 1 ends after about 30 s with a timeout text, test 2 after 60 s with `fetch failed`, the summary says `fetch failed`.
- Asked-for exits (guard, pass before and after): run `shell/lifecycle` "a launch during the quit creates no window" and "the last window keeps its name over a restart", and `selection` "a run that loses the app".

**B8, product — `tests/tools/test-runner/selection.test.mjs`**, `requires: ["launch"]`

- `a narrowed rerun keeps the failures it did not run`
  Seed the list with `a.test.mjs` `a`, `a.test.mjs` `b`, `b.test.mjs` `c` (all pass); run `--rerun-failed --grep ^a$`. Assert: list = `b`, `c`; `report.md` contains `2 saved failures were not part of this run`;
  `report.json.savedNotRun === 2`. Unfixed: the list is empty.
- `a skipped test and a test outside the folder stay saved`
  Files: `a.test.mjs` with `a` (passes) and `m` (`{ requires: ["mic"] }`), `../outside.test.mjs` (exists, not discovered). Seed `a`, `m`, `../outside.test.mjs` `x`, `gone.test.mjs` `y`; run `--rerun-failed`.
  Assert: list = `m` and `x`; one `STALE` / `rerun-stale` only for `y`. Unfixed: list empty, `x` called stale.
- Rewrite `rerun-failed with stale names fails and keeps the list` → `rerun-failed with only gone names fails once and clears the list`: first run exit 1, `errorSummary` contains
  `None of the saved failed tests exist`, list `failed: []`; second `--rerun-failed` exit 0. Unfixed: list unchanged.
- Unchanged and still right (run them): "a grep that matches nothing …", "a failed setup keeps the old rerun list", "rerun-failed after fixing an import …", "rerun-failed with nothing saved …".

**B8, suite — new `tests/tools/test-runner/saved-failures.test.mjs`** (no app needed; imports `writeAggregateReport` like `report-text.test.mjs` imports the module)

- `the suite report keeps the failures it did not run and writes a copy for the run`
  First add only the `root` option (on the old code without it, the test would overwrite the real `reports/`). Seed `<fixture>/last-failed.json` with three entries (one passes now, one is not selected, one whose
  test is gone); create a screenshot under `<fixture>/screenshots/`; call with `tests`, `runId: "r1"`, one passed and one `unexpected-pass` result.
  Assert: list = not-selected + unexpected-pass; `latest.md` says `1 saved failures were not part of this run` and lists the gone entry; `runs/r1/report.md` exists and each screenshot link, resolved from
  `runs/r1/`, is an existing file. Unfixed: list is empty, no `runs/r1/report.md`.
- Live check (the wrapper cannot run inside itself): before a UI test run put `{"pid":999999}` into `integration-test/.runner.lock` → it says it removed it and runs. With the id of a live shell → refused,
  `reports/latest.md` and `last-failed.json` unchanged (compare time stamps). Delete the file afterwards.

**B9 — new `tests/tools/test-runner/git-helper.test.mjs`**, `requires: ["git"]`

- `test git commands ignore the user's global and system configuration`
  Write a poison config in `ctx.fixture`: `commit.gpgsign=true`, `gpg.program=no-such-program`, `core.hooksPath=<folder with a pre-commit that exits 1>`. Set `process.env.GIT_CONFIG_GLOBAL` and
  `GIT_CONFIG_SYSTEM` to it (restore in `finally`). With `git` from `helpers/git-catalog.mjs`: `init`, then `commit --allow-empty -m x`; assert `log -1 --format=%an` is `Persephone UI Test`.
  Unfixed: the commit fails. The user's configuration files are never opened or changed.
- Proof over real tests: set `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` to a poison file in the scratch folder only for that command, and run one test each:
  `tools/git` (a `git-tree` test, the `git-models` hook test, `file-diff-revisions`), `editors/compare` (the Git one), `tools/catalog` (one publish test), with `--with git`. Unfixed they fail; fixed: pass, 0 skipped.
- App config (live, after any catalog test): `git config --file integration-test/.profile/test-gitconfig --list` shows the four new values.

**Checks:** `npm run typecheck` (with `test-host` strict), `npm run lint`.

## Acceptance criteria

- [x] A kill of the app during a call fails that test in seconds with `The app under test exited (…)` and the log path; every later call gives the same text; the run ends quickly.
- [x] `restartApp`, `launchSecondInstance`, `--keep-open` and the end of a run report no crash.
- [x] A narrowed or skipped rerun keeps the other saved failures and says how many; gone entries leave; "none exist" fails once and clears the list; both runners use `updateSavedFailures`.
- [x] `reports/runs/<run-id>/report.md` exists with working screenshot links; a run refused by the lock writes nothing; a lock of a dead process is removed.
- [x] Every git spawn of the tests uses `helpers/git.mjs` (except the two marked "stays"); the poisoned-configuration runs pass.
- [x] `src/test-host` is in the strict list; typecheck and lint pass; documents updated.

## For the backlog

- `poll.ts` checks its deadline only between reads: a read that hangs makes `waitFor` last up to the request timeout. Not small (the abandoned read must not run into the next step).
- `--open` / `--attach` apps use the user's Git configuration and have no push block.
- `lib/launcher.mjs` `restart`, `reconnect`, `launchSecondInstance` are unused; `lib/client.mjs` duplicates much of the product client.
- A killed run writes no list and no report.

## Files changed

| File | Change |
|---|---|
| `src/test-host/app-exit.ts` | new |
| `src/test-host/client.ts`, `launcher.ts`, `context-operations.ts`, `poll-expect.ts`, `timeouts.ts` | crash race, `stopRequested`, log path |
| `src/shared/test-saved-failures.ts` | new |
| `src/test-host/test-identity.ts`, `results.ts`, `runner.ts`, `human-reporter.ts` | list rule, message, saved-not-run line |
| `src/test-host/url-redaction.ts`, `scripts/typecheck-strict.mjs` | strict folder |
| `integration-test/run.mjs`, `lib/aggregate-report.mjs`, `lib/report.mjs` | list rule, run copy, lock, git config, dead code |
| `integration-test/tests/helpers/git.mjs` | new |
| `tests/helpers/git-catalog.mjs`, `git-http.mjs`, `tests/tools/git/{helpers,git-tree,git-models,file-diff-revisions,git-user-settings}`, `tests/editors/compare/compare.test.mjs` | use the helper |
| `tests/tools/test-runner/{helpers,selection}`, new `app-exit`, `saved-failures`, `git-helper` | tests |
| documents of step 10 | text |

## Files that need no change

`src/test-host/run-session.ts`, `attached-session.ts`, `context.ts`, `run-plan.ts`, `test-file-run.ts`, `test-attempt.ts`, `failure-bundle.ts`, `browser-helpers.ts`, `poll.ts`,
`src/main/test-mode/*`, `src/main/git/*`, `src/ipc/test-host-protocol.ts`, `integration-test/lib/{client,launcher,config,context}.mjs`, `test-setup.mjs`, `call.mjs`. No new i18n keys.

## Progress

- [x] B5: test (fails), fix, pass
- [x] B8 product: tests, fix
- [x] B8 suite and lock
- [x] B9
- [x] Strict folder, documents, typecheck, lint

## Implementation notes

Deviations from the plan:

- `untilAppExit` also has a `settled` flag (found in review). Every call attaches to the same `app.exit` promise, so
  without it the callback of the first call of the run built the crash message with that call's step. The B5 test now
  does an ordinary call before the kill and expects `during call script.execute`.
- The sentence about saved failures has a singular form (`1 saved failure was … it stays …`). It is one function,
  `savedNotRunText` in `src/shared/test-saved-failures.ts`, used by both runners.
- The stale-lock message leaves out "lock of" when the file holds no start time.

Test results (all runs one test each, 0 skipped):

| Test | Before | After |
|---|---|---|
| a crash of the app fails the waiting call at once and names the exit | failed: `MCP error -32001: Request timed out` | passed |
| the same, extended with the step check (fix without the flag) | failed: `during call windows[0].windowId` | passed |
| a narrowed rerun keeps the failures it did not run | failed: saved list empty | passed |
| a skipped test and a test outside the folder stay saved | failed: saved list empty | passed |
| rerun-failed with only gone names fails once and clears the list | failed: list unchanged | passed |
| the suite report keeps the failures it did not run and writes a copy for the run | failed: saved list empty (after `root` was added alone) | passed |
| test git commands ignore the user's global and system configuration | failed: `git commit` failed | passed |

Real tests with a made-up poisoned Git configuration, given only by `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` of the
command (`--with git`):

| Test | Before | After |
|---|---|---|
| Git Tree reports the unstaged working change and opens it in File Diff | failed | passed |
| a late revision does not replace the working side | failed | passed |
| Git Diff shows committed and working revisions and saves edits from the working side | failed | passed |
| Tools tab publishes a local toolset … and releases it | failed | passed |
| A commit on a new branch can be retried after a failed hook | passed (guard: the repository sets both values itself) | passed |

Guards after the change, all passed: "a slow download of one large file completes" (catalog Git over loopback HTTP,
with the empty `credential.helper`), "a launch during the quit creates no window", "the last window keeps its name over
a restart", "a run that loses the app …", "a failed setup keeps the old rerun list", "rerun-failed after fixing an
import …", "rerun-failed with nothing saved …", "a grep that matches nothing …", "Git history reads a signed commit …".

Live checks of the suite wrapper: a lock with a process id that does not exist was removed with a message and the run
went on; a lock with the id of a running process was refused and `latest.md` and `last-failed.json` kept their time
stamps; `--rerun-failed` with only gone entries failed once, cleared the list and then had nothing to run;
`test-gitconfig` holds the four new values.

Not run live: `--keep-open` after the change. It calls `retain()`, which detaches without an exit.
