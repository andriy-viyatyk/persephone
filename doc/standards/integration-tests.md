# UI integration tests

The contract of the UI suite in `integration-test/`. To write a first test and run it, start with
[`integration-test/README.md`](../../integration-test/README.md). When an agent may run tests:
[Smoke test, not UI tests](../agents-common.md#smoke-test-not-ui-tests).

## Parts

- **Product runner** (`src/main/test-mode/`, `src/test-host/`): test execution, context APIs, exact selection
  manifests, requirements, timeout scaling, page cleanup, screenshots and per-invocation reports. How it is built:
  [UI test runner](../architecture/ui-test-runner.md). Its user guide is
  [web-app tests](../../assets/guides/agents/web-app-tests/index.md).
- **Suite wrapper** (`integration-test/run.mjs`): test discovery, area and name filters, suite requirement tags,
  seed and profile lifecycle, HTTP fixtures, target choice, the `--baseline` comparison and the aggregate report.
- **Suite setup** (`integration-test/test-setup.mjs`): adds `fixture()`, `httpUrl()`, `httpsUrl()` and `_getClient()`
  to each context. These are suite members, not product context APIs. `test()` comes from
  `integration-test/lib/context.mjs`.

The runner reads the `call` result's `_meta` (`persephone/blocks`, pending, attention, truncated, error code), so
`--attach` needs Persephone 5.0.25 or newer. When a call answers "still running" with a
`runId` and no attention, the runner follows it with `script.result` until the call's own timeout ends. It never
repeats the call.

## Layout and naming

- A test file is `tests/<area>/<module>/<feature>.test.mjs`; deeper module paths are allowed. The area or module id
  is the path under `tests/` without the file name, such as `core/smoke`. `--list` shows the tree with counts.
- A file imports `test()` from `lib/context.mjs` and default-exports one descriptor or an array.
- Append a test to the module that owns its feature. Create a module folder when no owner exists, and add an area
  only with a new roadmap phase.
- A module stays under about 50 tests and 8 minutes. Each module starts its own app, and modules of up to about 8 to 10
  minutes already balance well between two or three workers. Split a larger one into feature submodules, never numbered chunks.
- A helper has one owner. Steps of one module go in `tests/<area>/<module>/helpers.mjs`; steps of several modules of
  an area in `tests/<area>/helpers.mjs` (or in the module that owns the feature, which exports them); steps of several
  areas in `tests/helpers/`. Extract on the second copy. `npm run lint` refuses a helper of 40 tokens or more that two
  files write with the same name and body (`scripts/test-helpers-check.mjs`). It does not find a renamed or changed
  copy: look for an owner before you write a helper.
- A call that must fail uses `ctx.expect.rejects(fn, { message, code })`, not a `try` with a flag.
- Common owners: `cleanup.mjs` (`bestEffort`, `removeFixtureDirectory`, `closePageQuietly`), `shell-helpers.mjs`
  (`closePage`, `waitDialog`, `answerDialog`).
- Browser tests are under `tests/browser/<module>/`; their pages and assets are under `fixtures/http/browser/<module>/`.
  `tests/browser/tor/fake-tor.mjs` is a loopback stand-in for the Tor executable and its SOCKS proxy.
- Board tests are under `tests/boards/<module>/`; shared setup and trust helpers are in `tests/helpers/boards.mjs`.
- Capability tests are under `tests/capabilities/<module>/`.
- Other shared helpers in `tests/helpers/`: `git-http.mjs` (a loopback Git server with modes for a bad line),
  `board-publish.mjs` (Board Info Publish, Push and Release steps), `linked-items.mjs` (junctions inside the fixture
  folder), `catalog-items.mjs` (toolset and site-extension steps), `deny-access.mjs` (makes a write fail on Windows), `native-box.mjs` (Win32 input to native windows of
  the test instance), `terminal-board.mjs` (opens a terminal session from a fixture board), `share-stand-in.mjs` (a network share
  that can go away and come back), `pending-call.mjs` (a call that asks a question) and `mcp-reply.mjs` (a call's whole reply).
- Board fixtures go under `fixtures/boards/<module>/`, each board in its own folder. Offline provider boards go
  there too.
- `tests/core/data-files/` covers unreadable, locked and atomically written data files of both processes. It damages
  or locks files of the isolated profile with `ctx.restartApp(whileStopped)`; its `helpers.mjs` holds the shared steps.

Tests run independently and leave committed fixtures unchanged. Each test closes the pages it opens: save changed
pages and close them with `pages.closePage`. Close an error notice that the test provokes (`ctx.app.ui.alerts.closeAll()`):
it stays open and covers buttons of the next tests. Reset each mutable fixture at the start of a test
(`ctx.call('fs.write', [ctx.fixture(rel), content])`). Put files that a test creates in a per-test folder under
`ctx.fixture()`, above all for attach runs. Never add a fixed sleep; use `ctx.waitFor`. Do not weaken an assertion
to make a test pass; repair the application.

**A call that asks a question.** While its dialog is open, the app soon answers "pending" instead of the result, so
awaiting that reply does not wait for the work. Start the call with `startCall(ctx, member, args)` of
`helpers/pending-call.mjs`, answer the dialog, then await the function it returned. `{ dialog: true }` is enough when
the test waits for a visible result.

**Unlike your dev app:** with `--desktop` the test window never has the focus (`document.hasFocus()` is
false; look at `document.activeElement`). In a production build main-process scripts are off until the test sets
`main.scripting.enabled` (`inMain` of `helpers/main-script.mjs` does).

## Test context

The product context has `app`, `root`, `openBrowser`, `usePage`, `handle`, `call`, `callText`, `set`, `waitFor`,
`expect`, `script`, `restartApp`, `launchSecondInstance`, `file` and `log`.

**The `app` stand-in.** `ctx.app` is a stand-in for call paths, not a live object: each property read or method call
makes a round trip and must be awaited. Call options are bound with `withOptions({ timeout?, maxLength?, dialog? })`;
path calls (`call`, `callText`) take the same options. Prefer the stand-in (`ctx.app.boards.*`,
`ctx.app.pages[id].editor.*`); use `ctx.call` for paths the stand-in cannot express,
`ctx.callText` for exact text, and `ctx.set(path, value, { timeout? })` to assign a writable property. Assigning
through `app` throws, because it cannot be awaited. A stand-in used as an awaitable resolves its call result and its
`then` returns the chained Promise. Returning a stand-in from an async helper therefore reads it; return
`ctx.handle(node)` to keep it a stand-in. `.catch` and `.finally` are rejected; use `try { await node } catch {}`.
Function arguments cannot cross the call boundary; use `waitFor({ selector })` on the browser editor or
`ctx.script(code)`. An unknown member on a page model adds a hint to list the model's `aiVision.members` descriptor;
the hint does not inspect or call the missing property.

`ctx.root` is the unscoped form: it reaches `windows`, `main` and `guides`. Explicit `ctx.app.windows[i]` paths are
also deliberate cross-window access. Awaiting `ctx.app` with no path describes the selected window, not the
renderer overview. Prefer unprefixed paths. The `_getClient()` adapter gives `rawCall` (scoped to the test window in
attached runs) and `listTools()` (global).

**Errors.** A coded error from any namespace of the call tree arrives as `Error [<code>]: <message>`, and `ctx.call`
errors carry `error.code` (a refused user-opened private browser page is `private-page`). Assert both the message
and the code when the contract defines one.

**Waiting.** `ctx.waitFor(pathOrCallback, predicate, options)` accepts `timeout`, `maxLength`, `dialog`,
`allowNavigation`, `message` and `retryErrors`, returns the matching value, and puts `message` before a timeout
error. It retries a false predicate. Callback and predicate errors propagate at once; `retryErrors: true` retries
read errors until a match or timeout, but not predicate errors, environment stops or lifetime cancellation.

`ctx.expect.poll(callback, options)` gives the callback `ctx` and retries callback errors and matcher mismatches. Its
async matchers mirror `ctx.expect(value)`, including `.not`. Matcher arguments are checked before sampling, and
`toThrow` needs each sample to be a synchronous function. It accepts `timeout`, `interval` and `message`, with the
`waitFor` timeout and interval as defaults. A timeout
reports the matcher and a compact last value or error. Each polling assertion logs one `wait-start` and one
`wait-result` or `wait-error` event.

**Expected failures.** `ctx.expect.rejects(fn, { message?, code? })` passes when the call of `fn` fails and resolves
with the error. A failure of the run is not the expected one: an environment stop and an ended test are always thrown
again, an app exit and a request timeout unless `message` is given and matches.

**Un-awaited work.** A body or hook that returns fails if a host operation it started (a context call, a stand-in
call, `waitFor`, `expect.poll`, `expect.rejects`, a setup-adapter call) was never awaited or is still running. Starting a call and
awaiting it later is allowed, and so is `Promise.all`. The host tracks this at the public context surface
(`TestLifetime.track`), not its own reads. After such a failure, or a body that threw, it waits for the running
operations for at most the request timeout, so they do not run into the next test; after a timeout it does not
wait. `tools/test-runner/assertions` covers these rules and the matcher type rules.

**File hooks.** Named `beforeAll`, `beforeEach`, `afterEach` and `afterAll` exports are optional. Each gets a context
with its own lifetime and `--test-setup` members. `beforeEach` and `afterEach` run on every attempt; file hooks run
only when a test of the file is runnable. File pages stay open through attempts and are cleaned after `afterAll`.
Hook failures use `<beforeAll>` / `<afterAll>` pseudo-results or the test result, and appear in reports and
`tests.log`. See [file hooks](../../assets/guides/agents/web-app-tests/file-hooks.md).

**Restart.** `ctx.restartApp(whileStopped)` runs the optional function after the owned app stopped and before it
starts again. The app is started again even when the function throws, and the error is then thrown. The setup hook
gets `{ file, name, profileDirectory, attach }`, the context, and a getter for the current MCP client, so a
restart uses the replacement connection.

**Modifiers.** `test.skip`, `test.only` and `test.fails(name, fn, { reason })` are supported. If any selected test
uses `test.only`, only those run. A failing `test.fails` is `expected-failure`; a passing one is `unexpected-pass`,
which fails the run and is saved for rerun. A test that passes after a failed retry is `flaky`. `expected-failure`
and `flaky` do not fail the run. A test that still fails after its retries is `failed`.

**Desktop state.** `main.session.locked` and `windows[i].desktopVisible` are live main-process values:
`ctx.call("main.session.locked", [])`. The `main` and `windows` roots stay unprefixed by the test window scope.

**Deleting folders.** Test modules run in Electron's Node, where a recursive `rmSync` follows junctions and deletes
what they point to. Use `fs.promises.rm`, and unlink a test's junctions first.

## Requirement tags

A test declares `test(name, run, { requires: [...] })`. The host checks requirements on every run, also for an exact
selection; a test with a missing one is skipped with the reason.

| Tag | Supplied by |
|-----|-------------|
| `network`, `mic`, `tor`, `git`, `mneme` | `--with` |
| `virtual-desktop` | `--with`, together with `--desktop` (Windows) |
| `launch` | every owned run; skipped under `--attach` |
| `published-board-checkout` | the wrapper, when the boards checkout exists; `--with` rejects it |
| `windows`, `linux`, `webgl` | the platform; skipped elsewhere before file hooks (Linux test machines have no GPU for Chromium, and only game boards need `webgl`) |
| `desktop` | a live visibility check after window selection |

Declare `launch` when a test restarts the app or starts a second instance. The Tor network test needs `network`, `tor` and `PERSEPHONE_TEST_TOR_EXE` (a compatible Tor
executable, `tor.exe` on Windows). A test that uses a local `persephone-boards` checkout declares
`published-board-checkout`: the wrapper looks at `../persephone-boards/boards`, or at `PERSEPHONE_BOARDS_DIR`, and
the skip reason names the missing path and that variable.

## Sandbox and isolation

The suite never uses the user's app or data.

- Profile `integration-test/.profile`, identity `uitest`. Ports: MCP 17865, video 17866, Mneme 17700, Tor 19052,
  HTTP fixtures 17867, HTTPS fixtures 17868. These belong to worker 1; see [Workers](#workers) for the others.
- Each module id, nested ones too, gets a new profile: `seed/` is copied over `.profile`, then `fixtures/` over
  `.profile/work`, and the worker's ports are written into the copied settings. `seed/data/appSettings.json` turns MCP on, turns Mneme off and sets `link-open-behavior` to
  `internal-browser`, so URL actions stay in the test app. `seed/config.json` marks the published-boards catalog as
  checked far in the future, so the app never fetches it from GitHub and starts with an empty catalog. The app imports
  it into `data/appState.json` at its first start.
- The wrapper refuses occupied ports, an existing `uitest` pipe or socket, a profile path that is a link, and a
  second run (`integration-test/.runner.lock`). A lock of a process that no longer runs is removed with a message;
  a lock that names a running process, or that cannot be read, is removed by hand. A refused run writes no report.
  The wrapper never stops the user's app.
- Test instances start with fake media (`use-fake-device-for-media-stream`, `mute-audio`), so a test reaches no
  real microphone or speaker. After each profile reset the wrapper writes `.profile/test-audio-capture.wav`
  (4 seconds, 48 kHz, mono) and passes it as `PERSEPHONE_TEST_AUDIO_CAPTURE_FILE`; only a test instance uses it, and
  only for an existing WAV file.
- They start with `--password-store=basic` and `--disable-features=DbusSecretPortal`, so a locked Linux login keyring
  cannot stall them (Windows and macOS ignore both). The same list turns off `CalculateNativeWinOcclusion`, so board
  frames keep drawing on another virtual desktop (Windows). These are command-line switches because
  `app.commandLine.appendSwitch` is too late.
- Their main process gets `%LOCALAPPDATA%` = `<userData>/test-local-app-data` before child processes start, so board
  runtimes, models and enrollment data stay in the test profile.
- The terminal host with its shells, board services and board `execute` / `executeNode` processes also get `USERPROFILE`, `HOMEDRIVE` / `HOMEPATH`,
  `APPDATA`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` under `<userData>/test-home`. Their `PATH` is `<userData>/test-bin`
  (only a `node.cmd` that forwards to the host's `node.exe`) plus `%SystemRoot%`, `System32`, `System32\Wbem` and
  `System32\WindowsPowerShell\v1.0`, so user-installed CLIs are unavailable. `CLAUDECODE` and `CLAUDE_CODE_*` are
  removed. App-level process startup keeps its usual environment.
- The app that `--open` starts is a test instance with the same redirects. `--attach` uses it.
- Deleted items go to `<userData>/test-trash/`. Names that start with `persephone-ui-test-bin-` use the real bin;
  only a test of the bin itself uses that prefix, with small files (or a sparse file that is refused before it
  reaches the bin).
- Browser downloads skip the Save dialog and go to `<userData>/test-downloads/`, with a ` (n)` suffix for a taken
  name. The path is in `app.downloads.downloads[i].savePath` after completion. `waitForDownload()` returns the
  suggested file name, copied path, size, MIME type and URL.
- Runner results redact URL credentials, query values and fragments, and replace URLs outside HTTP(S) with
  `[redacted URL]`; direct browser facade calls return the original URL. Logs and reports scrub secrets the run has
  seen (storage state and clipboard text) of 8 characters or more. File, test name, status, times and report paths
  are never changed.
- Owned instances start with `main.unseenMode.enabled` on, so a minimized window does not throttle tests, and
  every embedded browser guest and its frames report `visible` and `document.hidden === false`; popup windows report
  real visibility. Hidden `visibilitychange` events are suppressed, and turning the mode off restores the real state
  with one event. A new document can see a stale value in its first script. Each attached run reads the
  value, turns it on for setup, tests and cleanup, and restores it. A hard kill of the host skips that restore.
  Guest visibility is described in [Unseen mode and guest visibility](../architecture/browser/webviews-and-processes.md#unseen-mode-and-guest-visibility).
  `tests/core/desktop-state/minimized-page-visibility.test.mjs` covers the top page and a same-origin iframe;
  cross-origin and out-of-process iframe first-script behavior is a manual live check.

## Clipboard

The user is working on the same computer, so a test never reads their clipboard into a log and never loses it.

- A test that writes the system clipboard uses `tests/helpers/clipboard.mjs`: `withUserClipboard` is the outermost
  wrapper, around the cleanup too, and the file has
  `export { restoreClipboard as afterEach } from "<that helper>";`. The content is saved and written back inside the
  main process of the test app. No `restartApp` inside.
- A test of clipboard code that does not need the real clipboard uses `clipboard-stand-in.mjs`, and on top of it
  `clipboard-watch-stand-in.mjs` for the history watcher.
- The runner refuses a test file that calls `clipboard.read` or `clipboard.readText` on `navigator` or `electron`.

## Fixtures and servers

`ctx.fixture(relativePath)` returns the isolated copy under `.profile/work` and cannot leave it. Commit fixtures as
UTF-8 without BOM, LF, with a final newline. `ctx.httpUrl(path)` and `ctx.httpsUrl(path)` take an absolute local
path such as `/route?query=value`.

The wrapper starts read-only servers on 17867 (HTTP) and 17868 (HTTPS), both serving `fixtures/http/`, once per run
and worker, each with its own counters. A fixture page takes an origin from its own address, never a fixed port.
The HTTPS server uses the committed test-only certificate in `lib/tls/`. Normal owned runs pass its exact SHA-256
fingerprint to the test instance, which accepts only that certificate error. `--open` trusts the fixture
certificate. The fixture servers run only while `--attach` runs.

Special routes:

- `/refused` redirects to an unused loopback port, for transport failures.
- `/boards-catalog/` is a fake published-board catalog with version manifests, screenshots and ZIP archives, built
  from `fixtures/boards-catalog/` at server start (with sizes and SHA-256 values, so no binary is committed). Owned
  launches and `--open` get `PERSEPHONE_TEST_BOARDS_CATALOG_URL`.
- `/update-release/latest` is a fake latest release for the update check. It answers 404 until
  `/update-release/control?mode=ok` (`mode=fail` restores it). Each control call resets the request count that
  `/update-release/stats` returns. Owned launches and `--open` get `PERSEPHONE_TEST_UPDATE_URL`; without it a test instance makes
  no update request.
- `/guarded?m=<marker>` counts the requests of one marker, read by `/guarded/stats?m=<marker>`. `cookie=1` answers 403
  without the cookie `us2548=1`; `name=<file>` sends an attachment.

The product reads both variables only in a test instance and accepts only an `http://127.0.0.1` URL; `--open` passes
them at start, and an `--attach` run uses the values that the app already has. Catalog tests use the fake catalog and owned launches and never reach the published catalog or the
network. A test may start its own HTTP server or proxy (CONNECT, SOCKS5) with `node:http` or `node:net`: bind an
ephemeral loopback port, assert that requests went through it, and close every server and socket in `finally`.

Owned launches and `--open` also get `PERSEPHONE_TEST_GIT_SILENCE_MS` (10000): a catalog download that receives nothing ends after
that limit instead of the product's 180 s. Only a test instance reads it.

The app reads its default catalog repository on every catalog load. Owned launches and `--open` route its GitHub address to
`.profile/test-default-catalog.git`, which has an empty `catalog.json`.

**Git.** A test runs its own Git commands through `tests/helpers/git.mjs` (`git(args, options)`, `testGitEnv()`):
no global or system configuration, no inherited `GIT_*` variable, a made-up author and `main` as the default branch.
The app under test of an owned run uses `.profile/test-gitconfig` as its global configuration. The system file still
applies to it, so the wrapper sets `commit.gpgsign=false`, `tag.gpgSign=false`, `core.hooksPath` to an empty folder
and an empty `credential.helper` (no stored login is used). A repository's own values win; a test that needs a hook
sets `core.hooksPath` in its repository. The `--open` app uses the test Git configuration and its push block.

### Published boards

`tests/published-boards/<subject>/<board-id>.test.mjs` holds the tests of one board. The subjects are the modules:
`documents`, `file-inspectors`, `editors-and-games`, `agents`, `speech` and `audio`. A new board's file goes into the
module of its subject; a new module needs a new subject.
`tests/published-boards/helpers.mjs` provides `openPublishedSample(ctx, boardId, sampleRel)` for file viewers and
`openPublishedBoard(ctx, boardId)` for boards without a sample. `sampleRel` is relative to
`fixtures/boards-samples/`, such as `audio-player/sample.wav`. Both register the local board copy, check that the
editor belongs to that root, activate the page and wait for `editor.frameReady`. They return `id`, `editor`, `root`
and, for a sample, `file`. Use the `editor` stand-in (`editor.app.getStats()`); wait for board methods or state
before asserting. Close every handle in `finally` with `closePublishedSample()`, which closes the page and then
unregisters the board; board-process shutdown is asynchronous, so cleanup retries removing the old copy. The copy
leaves out `.git`, `node_modules`, `ui.log`, ZIP files and simple entries of the checkout's `.gitignore`: create
runtime data in the copy and never depend on ignored files. Declare `launch` and `published-board-checkout`.
`tests/helpers/published-boards.mjs` is the cross-area registration helper.

Keep samples small, synthetic and offline, under `fixtures/boards-samples/<board-id>/`, and copy mutable ones with
`ctx.fixture()`. Generate structured files in the test when that is smaller or clearer
(`tests/published-boards/office-samples.mjs` builds the Office packages; the PDF test builds its PDF). Check a sample
copied from another checkout for personal data and record its source. Tests use no network; do not open a torrent
sample unless the test verifies that opening it starts no discovery.

## Workers

`--workers <n>` (1 to 4, default 1) runs modules in `n` test apps at the same time. The runner stays one process with
one lock, one selection, one aggregate report and one saved list of failures.

| Worker | Profile name | Folder | Ports |
|---|---|---|---|
| 1 | `uitest` | `.profile` | 17865, 17866, 17867, 17868, 17700, 19052 |
| *n* | `uitest-<n>` | `.profile-<n>` | the same + 100 × (*n* − 1) |

**Tests learn their worker from the environment.** The wrapper sets `PERSEPHONE_UITEST_WORKER` for the product
runner, and `MCP_URL`, `PROFILE_ROOT`, `PROFILE_NAME`, `HTTP_FIXTURE_URL`, `HTTPS_FIXTURE_URL`, `HTTP_FIXTURE_PORT`,
`HTTPS_FIXTURE_PORT` and `MNEME_PORT` of `lib/config.mjs` follow it. A test, helper or fixture page never writes a
suite port, `uitest` or `.profile`: discovery (also `--list`) refuses it, comments included.

**Two phases.** First the modules that may run together: each free worker takes the next one, the largest first (by
runnable tests; one with the tag `git` counts for ten). Then everything that runs alone, one after another, on worker 1. A module with both kinds of
file is split into `<module-id>` and `<module-id>.alone`, each with its own app start and report folder. With one
worker there is no split and no reordering.

**A file that uses what the whole computer shares exports `alone`.** Aloneness is per file, because the tests of a
file depend on each other.

```js
export const alone = "clipboard";
```

| Value | Shared thing |
|---|---|
| `clipboard` | the system clipboard |
| `foreground` | the focused or visible window |
| `native-dialog` | real modal boxes of the operating system |
| `port-80` | a fixed port |
| `time` | a time limit that a busy computer breaks |
| `virtual-desktop` | the user's virtual desktop |

A test with the tag `desktop` makes its file `foreground` without an export. Discovery refuses a file that reaches
`helpers/clipboard.mjs` or `helpers/native-box.mjs` through relative imports, or listens on port 80, without `alone`.
It cannot find a `time` file: declare it yourself.

**Memory.** Before the start the wrapper compares free memory (on Windows also the free commit limit) with what one
test app needs (`lib/memory.mjs`) and lowers the number of workers with a message, never below 1. A worker above 1
checks again before each module and takes no more when memory is low.

**Output.** With more than one worker, a module prints one line when it starts, and when it ends one line with the
counts followed by its whole output as one block. Without `--timeout-scale` the scale is then 2.

**Failures and stops.** A failure, crash, launch error or timeout stays with its module; the other workers go on. An
environment stop starts no new module, lets the running ones finish and reports the rest as not run. Ctrl+C stops the
product runners that this run started, and their apps end with them.

`--keep-open` with more workers moves the last selected module to the end, where it runs alone on worker 1, so
`--open`, `--attach` and `test:ui:call` keep port 17865. `--attach` and `--open` accept no `--workers`.

## Targets and modes

| Target | Command | Notes |
|--------|---------|-------|
| `dev` (default) | `npm run test:ui` | Needs `npm start`; the wrapper checks `.vite/dev-server.json`, the server and the dev bundle. |
| `prod` | `--prod` | One guarded production build that replaces `.vite/build`. Refused while a dev server runs (a marker of a stopped server does not block). Run `npm start` again before dev tests. |
| `exe` | `--app <path>` | Windows: `persephone.exe`, run through its sibling `persephone-test.exe`. Linux: an executable named `persephone`, run with `--test` (no Linux package is built or verified here). |

`--prod` and `--app` exclude each other. Paths are passed as separate arguments, so spaces work.

- `--keep-open` leaves only the last selected owned module running after a failure.
- `--open` resets and starts the target as a test instance, records it in `reports/keep-open.json` and leaves reports
  unchanged. It takes no selection options. Close it with `npm run test:ui:call -- --close` before a run that resets the profile.
- `--attach` runs the selection against the retained test instance. It needs the live record and the profile pipe, copies
  fixtures over the existing work folder, verifies that `main.runtime.paths.userData` is the profile folder, and
  never resets or stops the app. It captures no test-mode app logs. It excludes `--keep-open`, `--prod`, `--app` and
  `--desktop`.

**Standalone runs.** `persephone-test.exe <file.mjs> --profile <name> [--log <file> | --log-dir <folder>]` runs a test
file without the suite. The controller starts a test-host process and a separate visible Persephone, and they talk
over a per-run MCP endpoint, so the host survives renderer restarts. A named profile must be free unless `--attach`
uses a running one whose MCP server is on; attach does not take over its shutdown.
`persephone-test.exe --init <folder>` copies the starter suite of `assets/test-suite-template/` into an absent or empty
folder and exits without a window.

**Attached windows.** With `--attach`, the runner creates a test window by default, scopes its own operations and
unprefixed context and `rawCall` paths to it, and closes it after per-test cleanup. `--window <index-or-title>`
selects an open window instead: a number is a record index, `name:<name>` an exact case-insensitive persistent name,
other text a unique case-insensitive substring of the window title. `--window-name <name>` creates a named window or
reuses its live match; it excludes `--window`. Set a name with `windows[i].name`. Names survive a restart for
windows of the startup snapshot; an explicitly closed window loses its name, and a restored closed record keeps its
name until opened or renamed. No match and an ambiguous title report only the match count; titles can collide, so prefer a name or an index.

Human output shows the window index, optional name and Electron `windowId` before test events; JSON Lines
`run-start` has `testWindow: { index, windowId, name? }`, left out when setup fails before selection.

**Session pages.** `ctx.usePage({ url, title? })` adopts a signed-in browser page of the test window. A string URL is a
case-sensitive prefix, a string title a case-sensitive substring, and either may be a regular expression. All given
criteria must match exactly one page. The page must use a normal profile: the URL of an incognito or Tor page is not
available. The handle has `pageId`; the page is not reloaded or closed between tests. A selected window stays open
after the run, while owned and runner-created windows are disposed, so their session pages do not persist.

**Linux.** Run from the Linux checkout with Node 24. The wrapper loads shared `.ts` modules by type stripping. It
probes and attaches through the Unix socket under `$XDG_RUNTIME_DIR`, which must be set, and checks the `uitest`
socket before deleting the profile (on Windows the endpoint is a named pipe).

## Selecting tests

- `--area a,b` takes whole path segment prefixes: `core` includes `core/smoke`, not `core-x`. An unknown prefix
  fails before the profile reset and lists the module ids.
- `--test <text>` is a substring of the test name.
- `--list` prints the filtered module tree with test and skip counts and the reason of each platform skip. It
  starts no app and takes no lock; `--with` and `--attach` change the skip counts. It excludes `--open`,
  `--keep-open` and `--rerun-failed`.
- `--rerun-failed` takes the failed and not-run tests from `reports/last-failed.json` by file and name, and reports
  removed ones as gone. A saved `<beforeAll>` or `<afterAll>` selects its whole file. An empty list exits 0 and
  writes no report; a list whose tests are all gone exits 1 once and is cleared. A rerun keeps the saved failures
  that it did not settle (rule: `src/shared/test-saved-failures.ts`, used by both runners).
- `--baseline <file>` compares each selected test's status with an earlier `latest.json` by file and name. Each
  changed, missing or added test is a `BASELINE` line in the output and `latest.md`, and any difference fails the
  run. Durations and screenshot paths do not count. To keep a baseline, copy `latest.json` (for example to
  `reports/baselines/`, which is ignored) before the change you want to check.

## Timeouts

Base values at `--timeout-scale 1` (`src/test-host/timeouts.ts`). The scale applies once to all of them and to the
wrapper's own dev-server probe (3000 ms) and second-instance deadline.

| Bound | ms |
|-------|----|
| Test attempt | 300000 |
| App start (MCP accepts) | 30000 |
| One MCP call | 30000 |
| `waitFor`, `expect.poll`, `openBrowser` navigation | 10000 |
| Poll interval and attention retry | 200 |
| Page cleanup reads | 3000 |
| Each stage of app shutdown | 5000 |
| Failure screenshot | 5000 |
| Second instance | 15000 |

The test attempt bound covers `beforeEach` and the body; `afterEach` gets its own bound of the same length, file
hooks use the run-level one, and each retry starts a new one. `--test-timeout <ms>` sets the run default and `timeout`
on `test`, `test.skip`, `test.only` or `test.fails` overrides it; `0` turns it off. The wrapper does not forward
`--test-timeout`. With more than one worker the wrapper's default scale is 2; a given `--timeout-scale` always wins. A
proof that must end before a fixed limit of the product measures the time itself, unscaled. Explicit `waitFor` and `expect.poll` timeouts are scaled; an explicit `interval` is not. A
dispatched MCP call or arbitrary JavaScript cannot be cancelled and may finish after expiry; later context and
setup-adapter calls reject.

## Product host options

| Option | Meaning |
| --- | --- |
| `--test-setup <module>` | Load a setup module that adds members to each context. |
| `--test-selection <json-file>` | Version 1 manifest of exact `{ file, name }` identities. |
| `--with <tag,...>` | Enable opt-in requirement tags (not `launch` or platform tags). |
| `--timeout-scale <number>` | Scale the timeouts above. |
| `--test-timeout <ms>` | Default attempt bound; `0` disables. |
| `--keep-open` | Keep an owned app after a failure and record its PID and MCP URL. |
| `--mcp-port <port>` | Request a port (1024-65535) for an owned app; default is ephemeral. |
| `--desktop <number\|name>` | Place owned windows on a Windows virtual desktop. |
| `--grep <regex>` | Case-sensitive JavaScript regular expression on test names, applied after the manifest and rerun selection. |
| `--retries <n>` | Retry failed tests up to `n` times; default 0. |
| `--reporter <human\|json-lines>` | JSON Lines writes versioned run, test, hook-failure and run-end events to stdout and diagnostics to stderr. |
| `--summary-only` | Drop the per-test detail block of human output; not with `json-lines`. |

The wrapper passes its own options as separate arguments, `--mcp-port` with the worker's port, and `--keep-open` only
to the last runnable module. It does not forward other product options.

## Page cleanup and attention

Before each file hook and test the runner snapshots page ownership and browser pop-ups. In owned runs and
runner-created windows, cleanup closes the pages and pop-ups first opened during the test, also pages opened through
`ctx.call`; editorless workspace pages count. In a selected `--window` it closes only tracked `ctx.openBrowser` pages
and their new pop-ups, logs other new pages (`leave-unowned-pages`), sweeps dialogs and menus of that window only,
never closes the window and does not look at other windows. A `ctx.usePage` page is never closed, even if it
appeared after the snapshot or was also opened with `openBrowser`; new pop-ups on a session page are closed, older
or untrackable ones stay.

Closing an owned page allows the unsaved-changes prompt and answers `Don't Save`. Cleanup sweeps renderer dialogs
(`dialogs[i]`) and popup menus (`menus[0]`) in the test window before the page snapshot and again after closing:
`Unsaved Changes` gets `Don't Save`, other dialogs get `cancel()`. Native OS dialogs are outside cleanup. A dialog
found before the snapshot is dismissed and fails the test, as does a dialog left after cleanup; a prompt that
cleanup itself raises does not. Cleanup actions are logged.

The runner retries its own bookkeeping reads up to three times when attention is present, one poll interval apart. It
never replays test calls. Attention in the test window fails the test with its cause. Attention in another window,
persistent unidentifiable attention on a runner read, or a closed or replaced test window stops the run (exit 3).
The interrupted test and the remaining ones are `not-run`, and the interrupted one may already have changed state.
`--rerun-failed` then selects the failures and the not-run tests. Untracked OS dialogs may give no attention reply.

## Reports and exit codes

A run never drops a test silently:

- A file that cannot load is a failed `<module import>` result under every filter.
- Zero selected tests is a setup failure (exit 1, no app).
- A run that ends early marks every planned test without a result `not-run`.
- Only a run that planned tests replaces the product `last-failed.json`; clearing the default `test-results/` folder
  keeps the file.
- Exit codes: 0 pass, 1 failure or setup or argument error, 3 environment stop. The wrapper exits 2 for its own bad
  arguments.

**Per module:** `reports/runs/<run-id>/<module-id>/` holds `report.md`, `report.json`, `last-failed.json`,
`tests.log`, screenshots, failure bundles and the app logs (`app-main.log`, `app-console.log`, `site-console.log`,
`network.log`, with request metadata only, no headers or bodies; no logging outside test mode). `tests.log` records
lifecycle and steps as JSON lines, and a failed test reports the step that threw even if cleanup ran after it.
`report.md` can name the source `Location:` when the stack has a frame of the test file; `report.json` keeps it and
retry details. The console ends with a `Summary:` of non-passed tests.

**Suite:** `reports/latest.md`, `latest.json`, `last-failed.json` and `screenshots/`; the same report is also written
to `reports/runs/<run-id>/report.md` and `report.json`, which a later run does not replace. They keep the `tests/...`
identities and skip reasons, list `failed`, `unexpected-pass` and `not-run` for rerun, keep hook failures, and record every selected
test as failed when the product run cannot report it. A setup or launch failure links the module's `app-main.log`.
`latest.md` also lists the waits of passed tests that ran to their limit (5 s and more): right in a test that proves
that nothing happens, else wasted time.

**Failure bundle.** A thrown test writes `failures/<...>.json` per failed attempt (not for cleanup-only failures, and
not with `--log` alone, which writes no reports). `report.md` links the last one; `report.json` stores its path even
when a later retry passes. It lists page id, owned or session kind, URL, title, page errors, console errors, failed
requests and screenshot paths (or `null`), at most the newest 100 entries of each list, collected since attempt
start from the active tab, so it is best-effort; capture errors are listed under `Capture errors` and do not change
status. Failed requests include transport errors and HTTP 400-599 responses (method, URL, status, no duration). It
holds no headers, bodies or referrers; URL credentials, fragments and query values are removed, also in error text
and console arguments. Page text, titles and screenshots can be sensitive: treat the artifacts as local and keep
`reports/` and `test-results/` in `.gitignore`. Attached runs capture only the pages under test and never the window.

## Virtual desktop

`npm run test:ui -- --with virtual-desktop --desktop 2` runs the placement module on an existing Windows virtual
desktop (a number from 1 or an exact case-insensitive name; a missing one reports the desktops and says to create one
with Win+Ctrl+D). It is for owned runs only. Placed windows show inactive, ignore focus requests (still recorded for
policy checks) and `windows[i].desktopVisible` says whether each is on the current desktop. `desktopVisible` is false
for a destroyed, minimized, hidden, locked or other-desktop window, and `main.session.locked` follows Windows lock
events. Native file dialogs are managed by Windows and may not appear on the chosen desktop. A maximized window is not
restored there, because that would activate it. A test that needs any of this declares `desktop`. A failed placement ends
the run with an error. How placement works:
[Desktop placement](../architecture/ui-test-runner.md#desktop-placement).
