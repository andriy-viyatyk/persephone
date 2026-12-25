# US-2649: parallel workers for the UI suite

Epic: [EPIC-287](../../epics/EPIC-287.md). Finding AUT2-1 (part 1) of
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).
Do this after [US-2648](../US-2648-one-test-app/README.md).

## Goal

`npm run test:ui -- --workers <n>` runs modules in `n` test apps at the same time. Tests that use something that the
whole computer shares run alone. With `--workers 1` (default) the order and the output are as today.

**Rule for the implementer:** do not open, list, move or delete anything under `integration-test/reports/runs/`. The
user has not decided about the old runs. No code of this task deletes it. The runner only writes its own new run folder.

## Background

- `integration-test/run.mjs` `main()` runs one module after another: `prepareProfile`, product runner (`runProduct`,
  `stdio: "inherit"`), `collectModuleReport`. One `try/catch` per module records a launch error for that module.
- Ports, profile name `uitest` and folder `.profile` are constants in `lib/config.mjs`, and some are literals in
  `run.mjs`, `lib/launcher.mjs`, `call.mjs`, `lib/http-fixtures.mjs`, tests and two fixture pages.
- The product test host gets the runner's environment (`utilityProcess.fork` in `test-mode/controller.ts`), so a test
  can read a worker variable.
- `writeAggregateReport` sorts results by selection order. The execution order does not change the report.
- The product runner ignores extra exports of a test file (`readFileHooks` reads only the four hook names;
  `validateTestDescriptors` checks only the default export). So `export const alone = "..."` is safe.

## One difference from the epic

The epic says that the tag `desktop` makes **its test** run alone. This does not work: tests in one file depend on each
other. In `core/desktop-state/desktop-requirement` a test minimizes the window, the next (`desktop`) test must be skipped, and a
later test restores it. In `core/startup/startup` the first test needs a fresh app. **Aloneness is per file**: a file is
alone when it exports `alone` or when any of its tests has the tag `desktop` (value `foreground`). A module is split by
file only.

## Decisions

### Worker record

`lib/config.mjs` gets `createWorker(index)`:

```js
{ index, profileName, profileRoot,
  ports: { mcp, video, http, https, mneme, tor } }
```

| Worker | name | folder | ports |
|---|---|---|---|
| 1 | `uitest` | `.profile` | 17865, 17866, 17867, 17868, 17700, 19052 |
| n | `uitest-<n>` | `.profile-<n>` | the same + 100 × (n − 1) |

`--workers` accepts 1 to 4 (`MAX_WORKERS`). With 4 no port meets another, and none meets the dev app (79xx, 9052).

The exported constants (`MCP_URL`, `PROFILE_ROOT`, `HTTP_FIXTURE_URL`, `HTTPS_FIXTURE_URL`, the ports, new
`PROFILE_NAME`, new `MNEME_PORT`) are computed from `createWorker(Number(process.env.PERSEPHONE_UITEST_WORKER ?? 1))`.
Tests use the constants. `run.mjs` and `lib/` use worker records and never the constants, so a variable left in the
user's shell cannot move the runner.

### Every shared thing

| Thing | For each worker |
|---|---|
| MCP, video, Mneme, Tor ports; seed `data/appSettings.json` | `prepareProfile(worker)` writes the worker's four ports into the copied settings |
| HTTP and HTTPS fixture servers | one `startHttpFixtures({ port, httpsPort })` per worker; all its state is inside that call. `buildBoardsCatalog` must take the port (it uses `HTTP_FIXTURE_PORT` for archive URLs) |
| `--mcp-port` | `worker.ports.mcp` (today the literal `17865`) |
| Profile folder and name | the worker record; `--profile`, `--profile-dir` |
| Named pipe / socket, single-instance lock, AppUserModelId | follow the profile name; `prepareProfile` probes `worker.profileName` (today `uitest`) |
| `work/`, `test-local-app-data`, `test-downloads`, `test-gitconfig`, `test-audio-capture.wav`, Mneme data, `board-data` | inside the profile |
| `git-catalogs` | `<profileRoot>/git-catalogs`; `test-environment.mjs` takes it from the profile path; `helpers/git-catalog.mjs` from `PROFILE_ROOT` |
| `os.tmpdir()/persephone-test-downloads/<profile name>` | follows the name |
| `mkdtemp` folders (test controller, tests) | already unique |
| Environment variables of the app | `testInstanceEnvironment(worker, files)`: catalog and update URLs use the worker's HTTP port; add `PERSEPHONE_UITEST_WORKER` |
| Fixture pages with fixed ports | derive from `location` (step 6) |
| `reports/screenshots` | file names are unique |
| `reports/runs/<runId>/...` | one folder per stage |
| `latest.*`, `last-failed.json`, lock | written once by the one runner |
| keep-open record | only worker 1 |
| `.vite` build and dev server, `snip-tool/target`, `mneme` binaries, boards checkout | read only, shared. A prod build runs once before the workers |
| Recycle Bin | real and shared; test file names are unique |
| Registry, global shortcuts, jump list | no test registers in the registry; the app has no global shortcut or jump list (searched `src/main`) |
| Process lists (`git-http.mjs`, `native-box.mjs`, `capture-guard`) | filtered by own marker, port or process id |
| `tools/test-runner` nested runs | random profile name, fixture folder, free port. They start one more app |

### What runs alone

`export const alone = "<value>";`, one string per file. Allowed values:
`clipboard`, `foreground`, `native-dialog`, `port-80`, `time`, `virtual-desktop`.

| Test file (under `tests/`) | Evidence | `alone` |
|---|---|---|
| `boards/trees/transfer` | imports `helpers/clipboard.mjs` | `clipboard` |
| `capabilities/voice/voice-typing` | same; also real loopback audio | `clipboard` |
| `editors/folder/folder-view` | same; tag `desktop` | `clipboard` |
| `editors/grid/keyboard` | same; tag `desktop` | `clipboard` |
| `editors/graphics-preview/html` | same | `clipboard` |
| `editors/image/image` | same | `clipboard` |
| `editors/graphics-preview/mermaid` | same | `clipboard` |
| `editors/graphics-preview/svg` | same | `clipboard` |
| `shell/menus/menus` | same; tag `desktop` | `clipboard` |
| `sidebar/explorer/explorer` | same; tag `desktop` | `clipboard` |
| `tools/clipboard/capture-guard` | same; tag `desktop` | `clipboard` |
| `tools/clipboard/clipboard` | same; tag `desktop` | `clipboard` |
| `boards/sessions/sessions` | `server.listen(80, ...)` | `port-80` |
| `boards/window-reload/window-reload` | `server.listen(80, ...)` | `port-80` |
| `browser/automation/dialogs/user-answered` | real modal boxes (`helpers/native-box.mjs`) | `native-dialog` |
| `browser/popups/user-close` | same | `native-dialog` |
| `core/documents/drafts` | asserts `largestGap < 450` ms | `time` |
| `core/startup/launcher` | time window 4–10 s, `rustc` build, pipes | `time` |
| `browser/automation/input/editable` | two `< 3000` ms limits | `time` |
| `core/desktop-state/unseen-mode` | no `desktop` tag; same module as the three `desktop` files (US-2652) | `foreground` |
| `core/virtual-desktop/placement` | reads the user's current virtual desktop | `virtual-desktop` |
| `boards/extensions/link-handlers` | tag `desktop` | implied `foreground` |
| `core/desktop-state/desktop-awareness` | tag `desktop` | implied |
| `core/desktop-state/desktop-requirement` | tag `desktop` | implied |
| `core/startup/startup` | tag `desktop` | implied |
| `core/desktop-state/minimized-page-visibility` | tag `desktop` | implied |

File names are as of 2026-12-25. US-2650 to US-2652 change tests, and US-2652 merges small modules (for example the
graphics editors). Before you start, run the search again: the helper imports, `.listen(80`, the `desktop` tag, and the
files in this table. The discovery check finds a missed helper or port 80, but not a missed `time` file.

Safe in parallel, and why:

- Clipboard stand-ins (`clipboard-stand-in`, `clipboard-watch-stand-in`, `share-stand-in`): they replace functions in
  the test app and do not import `clipboard.mjs` (`copy-as`, `snip`, `private-copies`, `clipboard-helper`,
  `no-contact`, `watch-recovery`).
- `sendInputEvent` and CDP input go to the own page. `Control+Insert` in the grid inserts a row. The `input` test
  page uses an armed virtual clipboard.
- `save-dialog.mjs` and the settings-page file dialog are stubbed.
- Audio, speech and wake word use the fake device of each app. Window recording captures the own window; the occlusion
  switch keeps it painting.
- `tools/dev-build` works on copies in throwaway folders.
- Time limits of 4 s and more against a normal time far below (`actions`, `frames`, `url-waits`, `content-flush`,
  `no-contact`, `folder-view-modes`) stay parallel. If the proof runs or a full run fail on one, mark the file `time`.

### Discovery check (new `lib/discovery.mjs`)

It takes `discoverTests` out of `run.mjs`, with the clipboard-read refusal. It adds:

1. Read `module.alone`. Refuse a value outside the list. Set `descriptor.alone` on every test of the file:
   `module.alone`, else `"foreground"` if any test of the file has `desktop`, else undefined.
2. Follow static relative imports (`import ... from`, `export ... from`, `import "..."`) from each test file, with one
   cache. Parse text; do not load anything more.
3. Helper table, one constant:
   `{ "tests/helpers/clipboard.mjs": "clipboard", "tests/helpers/native-box.mjs": "native-dialog" }`.
   A file that reaches one without `alone` is refused. A file that reaches (itself included) `.listen(80` is refused.
4. Literal check on every `.mjs` under `tests/` and every `.html` under `fixtures/http/`, comments included:
   - ports: `/(?<!\d)(1786[5-8]|17700|19052)(?!\d)/`
   - profile name: `/(?<![A-Za-z0-9_])uitest(?![A-Za-z0-9_@-])/`
   - profile folder: ``/["'`\/\\]\.profile(?![\w-])/``

Messages:

```
tests/x/y.test.mjs reaches tests/helpers/clipboard.mjs. Add: export const alone = "clipboard";
tests/x/y.test.mjs listens on port 80. Add: export const alone = "port-80";
tests/x/y.test.mjs:12 writes the port 17867. Use the constants of lib/config.mjs.
```

The work is reading about 300 small files. `--list` must stay under 3 s (today about 1.5 s).

### Scheduling (new `lib/schedule.mjs`)

- A **stage** is `{ id, moduleId, tests, alone }`. With one worker: one stage per module, order of today. No split.
- With more workers, a module that has both kinds becomes two stages: `id` = `<moduleId>` and
  `<moduleId>.alone`. Both use the same test folder and their own `selection.json`, report folder and app start.
  Tests keep their order inside a stage.
- Phase 1: stages that may run together, sorted by number of runnable tests (most first; ties keep module order).
  Each free worker takes the next one. Start no more workers than there are phase-1 stages.
- Phase 2: after every worker has finished, the alone stages, one by one, on worker 1, module order.
- A module without a runnable test gives `skipped` results at once; it takes no worker.
- `--keep-open` with more workers: take the last runnable stage of the plan in module order and put it at the end of
  phase 2 (alone, worker 1). Only it gets `--keep-open`.
- Environment stop (exit 3): no worker takes a new stage. Running stages finish. The rest is `not-run`.
- Interrupt: stop every product runner that this run started (the runner keeps a `Set` of its children; nothing else
  is killed). Running and waiting stages are recorded as today ("Run interrupted by a termination signal.").
- A failure, crash, launch error or timeout stays with its stage (today's `try/catch`, moved into `module-run.mjs`).
- `--rerun-failed`, `--test`, `--area`, `--baseline`: no change; they work on the selection and the report.
- `desktopBefore` check: unchanged, per stage. The virtual-desktop file is alone, so nothing runs beside it.
- `--workers` is refused with `--attach` and `--open`.

### Output

One worker: `stdio: "inherit"` as today. More workers: `stdio: ["ignore", "pipe", "pipe"]`, both streams into one
buffer in arrival order. Resolve on `exit`, then wait for `close` at most `timeouts.shutdown`, then destroy the pipes
(a surviving grandchild can hold them; `TestLauncher.stop` does the same). Print:

```
[w2] browser/page-tools: started (14 tests)
[w2] browser/page-tools: finished in 41 s, 14 passed, 0 failed     <- followed by the buffered block
```

A runner crash: the lock stays and the next run removes it (dead process id). A left app holds its ports or pipe, and
the next run refuses with the port number. Check all workers' ports and pipes before the first start.

### Timeout scale

With more than one worker the computer is busy (today one release already took 22 s against 10 s waits). So the default
`--timeout-scale` is **2** when more than one worker runs, and 1 otherwise. A value that the user gives always wins
(`seen.has("--timeout-scale")`). Decide after the memory check: if it lowers the run to one worker, the default is 1.
The whole run uses one scale, also the alone phase. The runner prints one line:

```
Running 2 workers: --timeout-scale 2 (give --timeout-scale to change it).
```

`createTimeouts` in `main()` must be called after the worker count is known (or called again).

**Check: no proof may depend on a short scaled wait.** A larger scale makes a positive wait safer. It can break a
proof that must end before a fixed limit of the product. Searched `tests/` for waits that are caught and then judged:

- `tools/catalog/checkout-failures`, the Cancel test: `running.settled(8000)` must be shorter than the 10 s Git silence
  limit, so that Cancel and not the limit ends the download. With scale 2 it waits 16 s, and a broken Cancel would
  still pass. **Fix in this task:**

```js
// before
await ctx.call("window.screen.click", ['[data-name="progress-cancel"]'], DIALOG);
const outcome = await running.settled(8000);
ctx.expect(outcome !== undefined).toBe(true);
// after
const clicked = Date.now();
await ctx.call("window.screen.click", ['[data-name="progress-cancel"]'], DIALOG);
const outcome = await running.settled(8000);
ctx.expect(outcome !== undefined).toBe(true);
ctx.expect(Date.now() - clicked).toBeLessThan(9000);   // not scaled: below the 10 s silence limit
```

- The other caught waits (`values`, `documents`, `board-interrupted`, the rest of `checkout-failures`) wait for
  something that must happen. Scaling only makes them longer.
- "Nothing happens" proofs with a fixed quiet time (`QUIET_MS` in `sessions`, `window-reload`) are not scaled.

The search was by pattern. The implementer repeats it for `waitFor`, `expect.poll` and helpers with a `limit` argument,
and runs the changed test once with `--timeout-scale 2`.

### Memory (new `lib/memory.mjs`)

Measured on 2026-12-25: one idle test app has 5 processes, about 900 MB private memory (1.25 GB working set).

```js
/** For one worker: its test app (about 900 MB idle, measured 2026-12-25), its product runner and growth under test. */
export const TEST_APP_MEMORY_BYTES = 2000 * 1024 ** 2;
/** Left free for the user's own programs. */
export const MEMORY_RESERVE_BYTES = 2500 * 1024 ** 2;
export async function readFreeMemory() // { physical, commit | undefined }
export function workersThatFit(free, requested) // max(1, min(requested, floor((available - RESERVE) / TEST_APP)))
export function hasMemoryForApp(free) // available >= TEST_APP + RESERVE
```

`available` is the smaller of free physical memory and free commit.

- Windows: `Get-CimInstance Win32_OperatingSystem` through `powershell.exe` (async `execFile`, `-NoProfile
  -NonInteractive`): `FreePhysicalMemory` and `FreeVirtualMemory` (free commit), both in KiB. About 1.4 s.
- Linux: `MemAvailable` of `/proc/meminfo`; no commit check.
- A failed read: use `os.freemem()`.
- Before the start: lower the number of workers. Before each phase-1 stage: a worker above 1 checks again; if memory is
  low, it stops for the rest of the run.

```
--workers 3: free memory 16.2 GB, free commit 8.1 GB: enough for 2 test apps. Running 2 workers.
[w2] Memory is low (free commit 2.3 GB). This worker takes no more modules.
```

## Implementation plan

1. **`lib/config.mjs`**: `createWorker`, `MAX_WORKERS`, constants from the variable, `PROFILE_NAME`, `MNEME_PORT`.
   `TEST_PORTS` becomes `Object.values(worker.ports)`.
2. **`lib/launcher.mjs`**: `prepareProfile(timeouts, { worker, ports })`: folder, seed ports, pipe name, error texts.
   The default `ports` are all of the worker's ports; between modules only the app ports (the fixture server listens).
   The escape and symlink checks stay. `startRetainedApp` (US-2648) uses worker 1.
3. **`lib/http-fixtures.mjs`**: `buildBoardsCatalog(port)`.
4. **`lib/test-environment.mjs`**: take the worker and its profile path.
5. **Split `run.mjs`** (616 lines; it keeps the arguments, help, list, selection, lock call, build and the report):

   | New module | Gets |
   |---|---|
   | `lib/discovery.mjs` | `discoverTests`, `alone`, the two checks |
   | `lib/module-run.mjs` | `runStage(stage, worker, context)`: manifest, profile, environment, product arguments, `runProduct`, desktop check, `collectModuleReport`, retained app, `failureResult`, `readCurrentVirtualDesktop` |
   | `lib/schedule.mjs` | `planStages` (no I/O) and `runPlan` (worker loop, phases, stop rules) |
   | `lib/workers.mjs` | port and pipe checks and fixture server per worker, set of children and `stopAll`, start/finish lines, closing |
   | `lib/memory.mjs` | above |
   | `lib/keep-open.mjs` | `writeKeepOpen`, `readKeepOpenRecord` (now twice: `run.mjs` and `call.mjs`), `pidIsAlive`, `connectAttach` |
   | `lib/lock.mjs` | `openLock`, `readLockOwner`, `acquireLock` |

   `run.mjs` must end clearly smaller (about 300 lines).

   Stop handler, before and after:

```js
// before
const stopOnSignal = () => { interrupted = true; buildAbort.abort(); currentChild?.kill(); };
// after
const stopOnSignal = () => { interrupted = true; buildAbort.abort(); workers.stopAll(); };
```

6. **Literals in tests and fixtures**:

   | File | Change |
   |---|---|
   | `helpers/git-catalog.mjs` | `FIXTURE_ROOT` from `PROFILE_ROOT` |
   | `tools/mneme/helpers.mjs` | `PROFILE_ROOT`, `MNEME_PORT` from config; edit the comments |
   | `tools/mneme/mneme.test.mjs` | rename the test: "… starts on its port …"; a saved failed ID of the old name is reported once as gone |
   | `core/path-links/path-links.test.mjs` | `MNEME_PORT` |
   | `editors/env-vars/helpers.mjs` | `path.basename(PROFILE_ROOT)` in place of `".profile"` |
   | `tools/mcp-inspector/mcp-inspector.test.mjs` | `MCP_URL`, `HTTP_FIXTURE_URL`, `path.basename(PROFILE_ROOT)` |
   | `boards/catalog/catalog.test.mjs` | `` `${HTTP_FIXTURE_URL}/boards-catalog` `` |
   | `browser/permissions/permissions.test.mjs` | `new URL(HTTP_FIXTURE_URL).host` |
   | `browser/site-extensions/request-rules.test.mjs`, `saved-site-extensions.test.mjs` | `HTTP_FIXTURE_URL`, `HTTPS_FIXTURE_URL` with `localhost`; build the script strings with them |
   | `core/startup/startup.test.mjs` | `PROFILE_NAME` in the pipe path, title and snapshot text |
   | `core/startup/launcher.test.mjs` | `PROFILE_NAME` in the options, the pipe and the regular expression (`^<name>(-l\d+)?$`) |
   | `fixtures/.../site-extensions/request-rules.html`, `request-rules-frame.html` | see below |

   The two pages are served over HTTPS (HTTPS port = HTTP port + 1):

```js
const httpsOrigin = `https://localhost:${location.port}`;
const httpOrigin = `http://127.0.0.1:${Number(location.port) - 1}`;
```

   Add `export const alone = "…";` to the files with a value in the table above (not the "implied" ones).
   Make the Cancel fix of "Timeout scale" in `tools/catalog/checkout-failures.test.mjs`.
7. **`call.mjs`**: replace the literal 17865 in `waitForPortClosed` and the messages with the port of `MCP_URL`; use
   `lib/keep-open.mjs`.
8. **`run.mjs` arguments**: `--workers <n>`, integer 1–4; the default scale; help text.
9. **Other files**:
   - `.gitignore`: `/integration-test/.profile/` → `/integration-test/.profile*/`.
   - `scripts/linux-vm/vm.ps1` `$excludes`: add `--exclude=integration-test/.profile*`.
   - `eslint.config.mjs` `ignores`: add `integration-test/.profile*/**` (tests write TypeScript files into a profile).
   - `vite.renderer.config.ts`: no change (it ignores all of `integration-test/`).
10. **Documents**: `doc/standards/integration-tests.md` (ports per worker, `--workers`, `alone`, the refusal of
    literals, output, memory, default scale 2 with workers), `integration-test/README.md` (option and scale; "declare
    `alone`"; "never write a port, `uitest` or `.profile`"), `.claude/skills/ui-tests/SKILL.md` (full run command; scale;
    `alone` for new tests), `doc/standards/release-process.md` step 0, `doc/architecture/key-files/test-host.md`
    (new modules).
11. **Full pre-release command** (release-process and skill):
    `npm run test:ui -- --workers 2 --with virtual-desktop,git,mneme --desktop 2`.
    `desktop` tests need a visible window, so with `--desktop 2` run them on the main desktop afterwards, as today.
    Write the new duration only after a measured run.

## Proof

No full suite. Run with `--workers 1` first, then 2, and compare the results:

```
npm run test:ui -- --workers 2 --with git,mneme --area core/smoke,core/files,core/startup,core/path-links,capabilities/terminal,capabilities/proxy,shell/lifecycle,browser/page-tools,browser/automation/dialogs,boards/sessions,tools/tools-hub
```

It covers: restart (`core/files`, `shell/lifecycle`), HTTPS (`page-tools`), Mneme (`path-links`), terminal, Git
catalogs (`tools-hub`), alone without the user's clipboard (`sessions`, `dialogs`), and a split module
(`core/startup`).

Failure and crash (temporary files, delete them after; never commit):
`tests/zz-temp/fail/fail.test.mjs` with `ctx.expect(1).toBe(2)`, and `tests/zz-temp/crash/crash.test.mjs` with
`await ctx.script(KILL_OWN_APP)` (import from `../../tools/test-runner/helpers.mjs`). Add `zz-temp` to `--area`. Both
must fail alone while the other worker goes on.

Also check: Ctrl+C during two running modules leaves no Persephone process from this run and no listening port
(17865–17868, 17965–17968); `--keep-open` with a failure leaves one app on 17865; a new test file that imports
`helpers/clipboard.mjs` without `alone` is refused (temporary file).

## Results (2026-12-25)

### Progress

- [x] Implementation steps 1 to 10
- [x] Proof with 1 and with 2 workers
- [x] Failure and crash, Ctrl+C, `--keep-open`, `--rerun-failed`, low memory, refusals
- [ ] Step 11: the full pre-release run with 2 workers is not run and not timed (the user starts it)

### Proof selection (`--with git,mneme`, 120 tests, dev target)

| Run | Time | Result |
|---|---|---|
| `--workers 1` | 926 s | 116 passed, 4 failed (see below; the 26 tests of both modules passed after the fix) |
| `--workers 2`, first | 618 s | 119 passed, 1 failed (see below) |
| `--workers 2`, after both fixes | 621 s | 120 passed |

The gain is small for this selection: `tools/tools-hub` alone takes 450 s of the 621 s. With `--timeout-scale 2` the
11 waits of `core/path-links` that always run to their end take 20 s each instead of 10 s (module: about 210 s).

### Failures found, and their causes

- **4 tests, one worker** (`core/startup`, `shell/lifecycle`: "Could not close a popup menu during before-snapshot:
  Request timed out"): a regression of US-2650. `openCount` had read `menus.count` a second time after a timeout.
  Fixed in `src/test-host/browser-helpers.ts`: `openCount` repeats the read once after a request timeout.
- **`US-2620: a removal with a locked file is finished at the next start`, two workers** (`fetch failed`): not the
  foreground. `createRemote` ran Git synchronously and blocked the test host; after more than 5 s the next MCP call
  goes on a connection that the app has closed. A temporary test that blocks the host for 7 s fails the same way.
  Fixed twice: `createRemote` uses the new `gitAsync` of `tests/helpers/git.mjs`, and the test host opens a new connection for each request (`src/test-host/client.ts`),
  so a blocked process can no longer fail this way. Test: `tools/test-runner/blocked-host.test.mjs` (failed before the change, passes after it).
- **A cleanup wait that always ran to its end** (8 tests of `core/path-links`, 10 s each, 20 s with scale 2): `closePagesCreatedSince` waited until only the old pages were left, but the
  empty start page is gone by then and the last closed page leaves a new one. It now waits for the pages that it closed.

### Memory

| | Run 1 | Run 2 |
|---|---|---|
| Free memory / free commit before | 13.5 / 7.6 GB | 13.0 / 7.4 GB |
| Lowest free memory / commit during the run | 10.7 / 4.5 GB | 10.4 / 4.4 GB |
| One app with its runner (private): middle / highest | 1103 / 1724 MB | 1102 / 1764 MB |
| Both together: highest | 2797 MB | 2830 MB |

`TEST_APP_MEMORY_BYTES` stays 2000 MB: the highest measured value (1925 MB, in a cut run) and a small margin.

### Checks

- Failure and crash modules: each failed alone; the other worker went on. `--rerun-failed` with 2 workers ran both.
- Ctrl+C (a real console event, 2 modules running): no process or port of the run was left, the lock was released,
  36 tests of running and waiting modules were recorded as "Run interrupted by a termination signal."
- `--keep-open` with a failure: one app on 17865; `test:ui:call -- --close` closed it.
- `--open` and `--attach` with `PERSEPHONE_UITEST_WORKER=3` in the shell stayed on worker 1.
- Low memory (temporary source changes, removed): the start lowered 2 workers to 1; a worker 2 without memory took no
  module.
- The 10 changed tests outside the selection passed with 2 workers, the Cancel test at scale 2 among them.
- Not checked: `--app`, `--prod`, Linux, an environment stop in a live run (checked on `runPlan` alone), Ctrl+C with
  one worker.

### Differences from the plan

- `call.mjs` takes the port and address from `lib/keep-open.mjs` (worker 1), not from `MCP_URL`, so a variable in the
  shell cannot move it.
- The two fixes above (`src/test-host/browser-helpers.ts`, `tests/helpers/git.mjs`).
- The literal fix of the boards catalog test and the Cancel fix were made by the US-2653 work.

## Concerns

- **Foreground.** When one worker starts an app, Windows may give it the focus. A blur in another worker's app closes
  popovers and board context menus and commits inline editors. No product change now. A test that fails only with more
  workers for this reason gets `alone = "foreground"`. If many do, plan a test-instance option that shows windows
  without activating; it must not change which app counts as a test instance.
- **Memory.** 2000 MB and 2500 MB rest on one measurement of an idle app. A module with many windows, or a
  `tools/test-runner` nested app, needs more.
- **Scale 2** also doubles how long a real hang takes to fail.
- **Product runner kill on Windows.** `child.kill()` ends the runner; the app dies through the job object, as today.
  The Ctrl+C check proves it, also with `--app`.
- The alone phase holds about 25 files, among them long ones. The gain is smaller than `n` times.

## Acceptance criteria

- `--workers 1`: same order, output, report, scale and exit codes as today.
- `--workers 2` passes the proof selection with the same results as `--workers 1`.
- With more than one worker and no `--timeout-scale`, the scale is 2 and the output says so.
- The Cancel test cannot pass through the silence limit.
- No test or fixture contains a suite port, `uitest` or `.profile`; the discovery refuses a new one.
- A file that reaches a shared helper or port 80 without `alone` is refused.
- Low memory lowers the number of workers with a message, never below 1.
- Failure, crash and environment stop behave as written above. Ctrl+C leaves no process.
- Nothing under `reports/runs/` is deleted.
- Documents updated; `npm run lint` and `npm run typecheck` pass.

## Files that need no change

`src/**`, `integration-test/test-setup.mjs`, `lib/client.mjs`, `lib/report.mjs`, `lib/aggregate-report.mjs`,
`lib/context.mjs`, `seed/**` (ports are rewritten in the copy), the stand-in helpers, `vite.renderer.config.ts`,
tests that already import from `lib/config.mjs`, `tools/test-runner/**`.

## Files Changed

| File | Change |
|---|---|
| `integration-test/run.mjs` | `--workers`, default scale; code moved to `lib/` |
| `integration-test/lib/{discovery,module-run,schedule,workers,memory,keep-open,lock}.mjs` | new |
| `integration-test/lib/{config,launcher,http-fixtures,test-environment}.mjs` | per worker |
| `integration-test/call.mjs` | no literal port; shared keep-open reader |
| Test files of the `alone` table | `export const alone` |
| Tests, helpers and two fixture pages of step 6 | no literals |
| `tests/tools/catalog/checkout-failures.test.mjs` | unscaled time check for Cancel |
| `.gitignore`, `scripts/linux-vm/vm.ps1`, `eslint.config.mjs` | `.profile*` |
| Documents of step 10 | text |
