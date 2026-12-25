# US-2648: `--open` starts a real test instance

Epic: [EPIC-287](../../epics/EPIC-287.md). Finding AUT2-2 of
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).

## Goal

`npm run test:ui -- --open` starts a test instance: the same instance options, Chromium switches and environment as an
owned run. Each list has one owner. The old launcher and client code without a caller is removed.

## Background

- `run.mjs` `main()` starts `--open` with `createLauncher` (`lib/launcher.mjs`). The app gets only `.`, `--profile` and
  `--profile-dir`. It gets no `--test-instance`, no switches and no test variables. So it uses the user's Git
  configuration, real `%LOCALAPPDATA%`, real devices and the Recycle Bin, and `--attach` then runs tests against it.
- An owned run gets its arguments from `TestLauncher.arguments()` in `src/test-host/launcher.ts`:
  `buildTestInstanceOptions()` (`src/ipc/test-host-protocol.ts`) and the module constant `CHROMIUM_SWITCHES`.
- It gets its environment from `runProduct()` in `run.mjs` (certificate fingerprint, boards-catalog URL, update URL,
  audio WAV, Git silence limit, Git configuration file) and two files that `run.mjs` writes into the profile
  (`writeTestAudioCaptureWav`, `prepareTestGitConfig`).
- `run.mjs` is plain JavaScript. It can import a `.ts` file only when Node can strip its types and every import in it
  has a real extension. `launcher.ts` imports its neighbours with `.js` names, so it cannot be imported. `test-host-protocol.ts` imports
  only `node:path` and loads in Node 24 (checked). `src/shared/mcp-result-type.ts` has no imports and loads too
  (checked).
- The product reads every test variable only in a test instance. The URLs are accepted only for loopback
  (`parseTestLoopbackUrl`). The Git file is accepted only as `<profileDir>/test-gitconfig` (`getTestGitConfigGlobal`).
  The certificate handler is installed only in a test instance (`certificates.ts`).

## Decisions

1. **Switches owner: `src/ipc/test-host-protocol.ts`.** Move `CHROMIUM_SWITCHES` and its whole comment there and export
   it. The test host and `run.mjs` import it.
2. **Environment owner: new `integration-test/lib/test-environment.mjs`.** It writes the WAV and the Git configuration
   and builds the environment. Owned runs and `--open` use the same functions.
3. **The fixture servers do not run during `--open`.** The app still gets all variables. The URLs point at
   `127.0.0.1:17867`. With no server, a request fails, and a test instance never falls back to a published address.
   During `--attach` the runner starts the fixture servers on the same ports, so the same URLs work. The certificate
   trust is installed when the app starts, so HTTPS tests work under `--attach` too.
4. **`--open` uses `DEV_MAIN_PATH`** for the dev and prod targets, as an owned run does (today it passes `.`).
5. **`--open` gets no `--test-log-dir`.** `--attach` captures no app logs today. That does not change.
6. **`launch` means: the test restarts the app or starts a second instance.** Under `--attach` there is no child
   process to restart. Media, voice and board-service tests no longer need the tag for isolation, because the attached
   app is a test instance. No test file changes its tags in this task.

## Implementation plan

### 1. `src/ipc/test-host-protocol.ts`

Add below `buildTestInstanceOptions`:

```ts
/** <the comment that is on CHROMIUM_SWITCHES in launcher.ts today, unchanged> */
export const CHROMIUM_SWITCHES: readonly string[] = [
    "--password-store=basic",
    "--disable-features=DbusSecretPortal,CalculateNativeWinOcclusion",
];
```

Keep the file free of imports with relative paths. Add one line to its header comment: `integration-test/run.mjs`
loads this file with Node type stripping, so it must keep only erasable TypeScript and no relative import.

### 2. `src/test-host/launcher.ts`

Delete the local constant and its comment. Import `CHROMIUM_SWITCHES` in the existing import from
`"../ipc/test-host-protocol.js"`. `args.push(...CHROMIUM_SWITCHES)` stays.

### 3. New `integration-test/lib/test-environment.mjs`

Move from `run.mjs`, code unchanged: `writeTestAudioCaptureWav`, `prepareTestGitConfig`,
`TEST_GIT_CONFIG_GLOBAL_ENV`, `GIT_CATALOG_FIXTURE_ROOT`. Export:

```js
/** Write the files that a test instance reads from its profile. */
export async function writeTestProfileFiles(profilePath) // -> { audioCaptureFile, gitConfigFile }

/** The environment of a test instance (owned run or --open). */
export function testInstanceEnvironment({ audioCaptureFile, gitConfigFile }) // -> env

/** The environment of a product runner that attaches: the app already has its own. */
export function attachedRunnerEnvironment() // -> env
```

`testInstanceEnvironment` returns `process.env` plus the six variables that `runProduct` sets for `owned` today.
On Linux it deletes `CHROME_DESKTOP` (same reason as `TestLauncher.appEnvironment`; use `isLinux` from
`src/shared/platform.ts`). `attachedRunnerEnvironment` keeps today's result for `owned: false`.

### 4. `integration-test/run.mjs`

- `runProduct(executable, args, onChild, env)`: only spawn and wait. Before:

```js
async function runProduct(executable, args, onChild, owned, testAudioCaptureFile, testGitConfigFile) {
    const env = { ...process.env, PERSEPHONE_TEST_TRUSTED_CERTIFICATES: …, … };
```

  After:

```js
const files = options.attach ? undefined : await writeTestProfileFiles(profilePath);
const env = files ? testInstanceEnvironment(files) : attachedRunnerEnvironment();
exitCode = await runProduct(executable, args, onChild, env);
```

- Remove both calls of `writeTestAudioCaptureWav`: the one after the first `prepareProfile` and the one in the module
  loop. `writeTestProfileFiles` replaces them: in the module loop (owned run) and in the `--open` branch.
- The `--open` branch:

```js
if (options.open) {
    const files = await writeTestProfileFiles(profilePath);
    const app = await startRetainedApp({ timeouts, target: options.target, appPath: options.app,
        profilePath, env: testInstanceEnvironment(files), isInterrupted: () => interrupted });
    console.log(`MCP_URL=${app.url}\nIntegration app left open (PID ${app.pid}). Close: npm run test:ui:call -- --close`);
    return;
}
```

  `startRetainedApp` writes the keep-open record (pass `writeKeepOpen` in, or return the pid and let `run.mjs` write it
  and call `app.release()`). If writing fails, it stops the app, as today.
- Delete from `finally` the whole `if (launcher) { … }` block, and the variables `launcher` and `openRetained`.
  Proof that the `--keep-open` branch in it is dead: `launcher` is assigned only inside `if (options.open)`, and
  `parseArguments` refuses `--open` together with `--keep-open`.
- Change `--help` and `renderHelp` text: say that `--open` starts a test instance.
- `--open` with `--desktop` cannot be used today (`--desktop` needs `--with virtual-desktop`, which `--open` refuses).
  Leave it.

### 5. `integration-test/lib/launcher.mjs`

Replace `createLauncher` with one function `startRetainedApp`. It keeps today's `start`, `stop` and `detach` logic.

- Arguments: dev and prod `electronPath` with `DEV_MAIN_PATH`; exe `appPath`. Then
  `"--profile", "uitest", "--profile-dir", profilePath`, then
  `...buildTestInstanceOptions({ port: 17865 })`, then `...CHROMIUM_SWITCHES`.
- `spawn` as today (`stdio: "ignore"`, `windowsHide: false`, `detached: true`) plus `env`.
- Remove `launchSecondInstance`, `restart`, `reconnect`, `healthy`, the getters and `targetCommand`.
- Remove `BASE_TIMEOUTS.secondInstance` from `lib/config.mjs` only if the search below finds no reader (the product has
  its own value in `src/test-host/timeouts.ts`).

### 6. `integration-test/lib/client.mjs`

Keep: `constructor`, `connect` (with `childState`, the launcher needs it), `rawCall` (used by `screenshot` and by
`tests/browser/private-sessions/agent-dialogs.test.mjs`), `call`, `callText`, `screenshot`, `close`, and
`raceTimeout` as an export (used by `launcher.mjs`). Remove `healthy` (use `this.client`), `lastCallPath`,
`lastResponse`, the `childExit` race in `rawCall`, and the prose decoder.

`decodePrimary` reads `_meta` with `readCallMeta` from `../../src/shared/mcp-result-type.ts`, like
`decodeStructured` in `src/test-host/client.ts`. No attention policy and no redaction. Order:

1. `result.isError` → error "returned isError".
2. `!meta.structured` → error "returned no `persephone/blocks` metadata". An app without it (only an old build given
   with `--app`) is not supported by `test:ui:call`.
3. `meta.pending`: with `--dialog`, `meta.pending.kind === "dialog"` and only roles `pending`, `attention`, `events`,
   `marker` → `{ pending: true }`; else "is still pending". (A pending script stays an error, as today.)
4. `meta.attention` or role `attention` without `--dialog` → "returned unexpected attention".
5. Body = the block with role `body`; none → "returned no primary body".
6. `meta.truncated` without `maxLength` → "was truncated without maxLength".
7. Other roles than `attention`, `events`, `truncated`, `tip`, `warning`, `hint` → "unexpected … content".
8. Text only → body. `resultType` `string` → body; `json` → `JSON.parse`; else try to parse.

### 7. Comparison for `npm run test:ui:call` (implementer runs it before and after, and records the output)

| # | Command after `--` | Expected (same as before) |
|---|---|---|
| 1 | `app.version` | the version string, no quotes |
| 2 | `pages.count` or another number/object member | pretty JSON |
| 3 | `<path> --text` | the body text as sent |
| 4 | a method that returns nothing | same printed text |
| 5 | `no.such.member` | error, raw reply, exit code 1 |
| 6 | a call that opens a dialog, with `--dialog` | `{ "pending": true }` |
| 7 | the same without `--dialog` | error |
| 8 | any call while a dialog is open, without `--dialog` | "unexpected attention" error |
| 9 | a long value with `--max-length 20` | truncated body |
| 10 | a long value without `--max-length` | same result as before (error or full value) |
| 11 | `window.screen.screenshot` | relative path under `screenshots/` |
| 12 | `--close` | "closed; keep-open record removed", app gone |
| 13 | any call with no app | connect error |

Error messages may differ in wording after the change; exit codes may not.

### 8. Documents

`doc/standards/integration-tests.md`:

| Today | After |
|---|---|
| "`--open` and `--attach` instances are not test instances: no fake media, no redirects, the real `%LOCALAPPDATA%`, …" | "The app that `--open` starts is a test instance with the same redirects. `--attach` uses it." |
| "`--open` starts no servers and installs no trust, and `--attach` cannot change the trust of its running app, so HTTPS fixture tests need a normal owned run." | "`--open` trusts the fixture certificate. The fixture servers run only while `--attach` runs." |
| "The product reads both variables only in a test instance … attach does not pass them." | "… `--open` passes them at start; an `--attach` run uses the values that the app already has." |
| "`--open` and `--attach` apps are not test instances and use the user's Git configuration." | "The `--open` app uses the test Git configuration and its push block." |
| "Declare `launch` when a test restarts the app, launches another instance, uses media capture, playback or voice, or opens a board service." | "Declare `launch` when a test restarts the app or starts a second instance." |
| Targets bullets for `--open` / `--attach` | Say "test instance". |

`integration-test/README.md`: the sentence "Add `requires: ["launch"]` when it restarts the app, starts a second
instance, uses audio or voice, or opens a board service." becomes "… when it restarts the app or starts a second
instance."

`.claude/skills/ui-tests/SKILL.md`: rewrite the sentences that say that `--open`/`--attach` get no fixture trust, no
fake media or WAV, the real `%LOCALAPPDATA%`, and are "non-test instances", and that media and board-service tests
declare `launch`.

`assets/guides/agents/web-app-tests/attached-runs-and-results.md`: the two sentences about the certificate and the
boards-catalog URL that name `--open`/`--attach`. Say: attaching to an app that is not a test instance gives no trust
and no fake catalog.

`doc/architecture/key-files/test-host.md` line 7: add `test-environment.mjs` to the text if the folder entry does not
cover it; no new row is needed.

`doc/tasks/backlog.md`: remove
- "**`test:ui --open` and `--attach` use the user's Git configuration** and have no block for a push. (US-2633)";
- under "Test runner follow-ups from US-2327": "`integration-test/lib/client.mjs` keeps its own prose decoder (…)".

## Proof that the removed code has no caller

Run from the repository root and record the result:

```bash
grep -rnE "launchSecondInstance|\.restart\(|reconnect|healthy|lastCallPath|lastResponse|secondInstance" \
  integration-test --include=*.mjs --exclude-dir=tests
grep -rnE "captureFailure|writeReports" integration-test
grep -rn "lib/launcher\|lib/client\|lib/report" integration-test
```

At planning time: `launchSecondInstance`, `restart`, `reconnect` are only defined and returned in `launcher.mjs`;
`ctx.launchSecondInstance` in tests is the product context, not this file. `captureFailure` and `writeReports` do not
exist any more in `integration-test/` (`lib/report.mjs` has only `saveScreenshot`, used by `call.mjs`).

## Checks

- `npm run typecheck`, `npm run lint`.
- `npm run test:ui -- --open`, then `test:ui:call` cases above, then `--close`.
- While open: prove the push block with one Git test under attach
  (`npm run test:ui -- --attach --with git --area tools/catalog --test "<one short test>"`), and check that
  `.profile/test-gitconfig` exists.
- `--attach` with one HTTPS test (`browser/page-tools`, name part "certificate"): it must pass.
- One owned module (`core/smoke`) to prove the move of the environment code.

## `--close` and `--attach` with a test instance (checked in the code)

- `--close`: a test instance quits when its last window closes (it has no tray), so `window.close` still works. The
  `taskkill` fallback checks that the command line holds the profile folder; it still does.
- `run.mjs` `connectAttach` checks only the record and the MCP URL: no change.
- The product runner reads the port from the profile settings (17865). `verifyAttachedProfile` compares
  `userData`: no change.
- `AttachedSession` reads and restores unseen mode. A test instance has it on by default; the runner's before/after
  check stays correct.
- Tests tagged `launch` are still skipped under `--attach`.

## Concerns

- Node prints a "Module type … is not specified" warning on stderr when it loads a `.ts` file. `run.mjs` already does
  this for `platform.ts`. `call.mjs` will now print it too. stdout does not change. Accepted.

Other than that, none open. A test instance does not ask for script consent and has no tray. Both are the same in owned runs.

## Acceptance criteria

- The `--open` app has `--test-instance`, `--test-mcp-port=17865` and both switches on its command line, and all test
  variables.
- The switch list exists once. The environment list exists once.
- An HTTPS fixture test passes under `--attach`.
- The `test:ui:call` cases give the same result as before.
- `client.mjs` reads no prose; `launcher.mjs` has no function without a caller.
- Documents and backlog are updated. Lint and typecheck pass.

Do not open, list, move or delete anything under `integration-test/reports/runs/`. This task plans no code that does.

## Files that need no change

`src/main/test-mode/**`, `src/test-host/client.ts` and the rest of `src/test-host/` except `launcher.ts`,
`integration-test/call.mjs`, `integration-test/test-setup.mjs`, `lib/aggregate-report.mjs`, `lib/report.mjs`,
`lib/http-fixtures.mjs`, the seed folder, all test files.

## Files Changed

| File | Change |
|---|---|
| `src/ipc/test-host-protocol.ts` | owns `CHROMIUM_SWITCHES` |
| `src/test-host/launcher.ts` | imports it |
| `integration-test/lib/test-environment.mjs` | new: profile files and environment |
| `integration-test/lib/launcher.mjs` | `startRetainedApp`; dead functions removed |
| `integration-test/lib/client.mjs` | reads `_meta`; reduced |
| `integration-test/run.mjs` | uses the two modules; dead branch removed |
| `integration-test/lib/config.mjs` | unused timeout removed, if unused |
| `doc/standards/integration-tests.md`, `integration-test/README.md`, `.claude/skills/ui-tests/SKILL.md`, `assets/guides/agents/web-app-tests/attached-runs-and-results.md`, `doc/tasks/backlog.md` | text |

## Implementation results (2026-12-25)

- [x] Steps 1 to 6: switch owner, `lib/test-environment.mjs`, `startRetainedApp`, reduced `client.mjs`, `run.mjs`.
  `BASE_TIMEOUTS.secondInstance` had no reader and is removed. `--help` names `--open` and `--attach`.
- [x] Step 7: `test:ui:call` comparison. [x] Step 8: documents and backlog.
- [x] Proof of removed code: the first and second searches find no removed function (the one `healthy` hit is the text
  "MCP connection is not healthy" in `client.mjs`; no `captureFailure` or `writeReports`). The third finds the imports
  of `call.mjs`, `run.mjs` and `private-sessions/agent-dialogs.test.mjs`.
- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check`: exit 0.
- [x] `--open`: the app (by the pid in `keep-open.json`) has `--test-instance --test-mcp-port=17865
  --password-store=basic --disable-features=DbusSecretPortal,CalculateNativeWinOcclusion`. `.profile/test-gitconfig`
  and `test-audio-capture.wav` exist; the Git file has the push block lines. The environment variables of the running
  process were not read.
- [x] `test:ui:call` before and after: every exit code is the same. The output differs only in page ids, stack trace
  lines and `main.unseenMode.enabled` (`false` before, `true` now). `--close` removed the record and the process was
  gone; a call with no app ends with exit code 1 ("MCP did not become ready").
- [x] Git under `--attach`: `boards/catalog`, "installs into a folder with missing parents": 1 passed, 0 skipped. Every
  Git test of `tools/catalog` declares `launch`, so none runs under `--attach`. The test proves that the app uses the
  test Git configuration (`insteadOf`); no push was tried.
- [x] HTTPS under `--attach`: `browser/page-tools`, name part "certificate": 2 passed.
- [x] Owned run `core/smoke`: 2 passed.
- Not run: `--open` with `--prod` or `--app`, Linux.
