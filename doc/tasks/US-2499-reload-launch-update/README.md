# US-2499: Reload, named-profile launch and update check

Epic: [EPIC-263](../../epics/EPIC-263.md). Implement after US-2495.

## Goal

A reloaded window leaves nothing running that only the old document could control. A second launch is read with the
arguments the user typed. A failed update check does not count as a check, and a running app repeats it.

Findings: MAIN-B23 (the rule of MAIN-5, not that refactoring), MAIN-B21, MAIN-B25. All three are present in the code.
MAIN-B22 is fixed (see [MAIN-B22](#main-b22-script-workers)).

## Differences from the epic design

1. **`--name=value` in the launcher is not enough for MAIN-B21.** Measured with Electron 44.9.3 (two-process probe
   with its own `userData`): Chromium moves every switch ahead of every value in the command line a running instance
   receives, and adds a switch of its own.

   | Sent by the second launch | Received in `second-instance` `commandLine` (exe omitted) |
   |---|---|
   | `a.txt --profile uitest` | `--profile --allow-file-access-from-files <app> a.txt uitest` |
   | `a.txt --profile uitest --profile-dir d` | `--profile --profile-dir --allow-file-access-from-files <app> a.txt uitest d` |
   | `a.txt --profile=uitest --profile-dir=d` | `--profile=uitest --profile-dir=d --allow-file-access-from-files <app> a.txt` |

   So today `--profile` takes a switch as the profile name (both `--profile-dir` and
   `--allow-file-access-from-files` match the name pattern, so nothing throws), the name is opened as a file when it
   exists, and the profile folder opens as a page. The launcher fix does not reach the separate form typed by a user
   or script (documented in `assets/guides/getting-started.md`, and the only launcher on Linux is the executable),
   or passed by the test harnesses.

   Proposal, in addition to the launcher change: the second instance sends its own `process.argv` as the
   `additionalData` of `app.requestSingleInstanceLock()`; the same probe received it unchanged in all forms. The first
   instance parses that and falls back to `commandLine`. Step 5.
2. **The parse guard sits in `parseLaunchInputs`, not only in the second-instance handler.** `launch-inputs.ts` also
   parses at module load, before `main.ts` reaches its own `try`; an invalid `--profile` value there is an uncaught
   load error instead of the "profile error" box. Step 6.
3. **The update check needs a test-only source.** A test instance has no periodic check because its profile is named,
   but a test instance on the default profile does check, and About → Check for updates reaches GitHub from any test
   instance. After step 7 a test instance never reaches GitHub. With the loopback override set, a test instance runs
   the periodic check against the fixture server.

A non-busy board's `execute` job still survives a reload (main keeps the old board ports); that is PLAT-B3, not done
here.

## Background

### "The renderer document is gone" (MAIN-B23)

`onWebContentsGone(webContents, callback, options)` (`src/main/webcontents-lifetime.ts`) has the default event set
`destroyed`, `render-process-gone`, `did-navigate`. Without `repeat` the first event ends the subscription; with
`repeat` only `destroyed` ends it. This task uses the default set; it adds no new rule or event list.

Facts about `did-navigate`:

- It is emitted for a committed **main-frame** navigation of that `WebContents` only. Same-document navigation emits
  `did-navigate-in-page`; a subframe (board iframe) emits `did-frame-navigate`; a `<webview>` guest is its own
  `WebContents`, so its navigation emits nothing on the app window.
- It also fires for the first load. No subscription of these owners exists then: each is made on a request from the
  loaded document.
- A request of the new document cannot reach main before `did-navigate` of the reload: `ipcRenderer` uses a
  frame-associated interface that is ordered with the navigation commit, and the event is emitted while the commit is
  processed. `OpenWindow` (`open-window.ts`, "A new document replaces the renderer") and `html-preview-protocol.ts`
  already depend on this order. Requests the old document sends before the commit arrive before it. This is reasoned
  from the code, not measured; the UI test's "new command survives" assertion covers it.

Who can start work in the four owners: only the main frame of an app window renderer (`guardIpcSender` /
`isAppRenderer`; `bindDomain` and the `guardedIpc*` helpers use it). That is normal windows and board windows.
`<webview>` guests, board iframes and browser-session windows are refused. The audio window passes the guard and uses
none of the four. Board `persephone.execute()` / `executeNode()` reach `command-runner` through a port sink whose id
is the frame session id, not a `WebContents` id.

| Owner | Started by | Today's watch | Ends at reload after this task | Stays |
|---|---|---|---|---|
| `command-runner.ts`, renderer sink (`String(sender.id)`) | `app.proc.execute` (scripts, agent scripts, tools) | `destroyed`, `render-process-gone`; `reapSender` unsubscribes, the next `start` subscribes again (`repeat` has no effect) | every job of that window, with its process tree | jobs of other windows (other sink id); board jobs (frame-session sink id); programs already detached from the job's tree |
| `tor-service.ts`, fetch leases (`fetchLeases` by sender id) | `nodeFetch({ tor: true })`, including `HttpProvider`, HLS and board `fetch` of that window | `destroyed`, `render-process-gone`, once; `fetchLeaseSenders` is cleared in the callback, so the next acquire subscribes again | that window's lease count | other windows' counts and all `activePartitions`; the shared daemon stops only when both are empty, after the 60 s `FETCH_IDLE_GRACE_MS` |
| `tor-service.ts`, page leases (`activePartitions`) | Tor browser pages | `private-session.ts` already uses the default set | unchanged | unchanged |
| `search-service.ts` (one worker per sender) | File search panel | `sender.once("destroyed")`, guarded by `watchedSenders` | that window's worker | other windows' workers |
| `recording-service.ts` (one entry per owner) | screen/page recording | `destroyed`, `render-process-gone`, once per recording | that window's recording, its partial file and media grant | other windows' recordings, finished files |

There are no detached or persistent commands in `command-runner`: `detached` only makes a POSIX process group.
Terminal sessions are a different service and survive a reload on purpose; do not touch them.

A late `close` of a reaped process sends `exit` to the new document; execute handles filter by `jobId`
(`p_<counter>_<timestamp>`), so nothing receives it.

Tor lease accounting across a reload: an old document's pending `acquireFetch` may resume after `releaseAllFetch`. On
success it only answers a dead document. On failure `bumpLease(-1)` clamps at zero; a new document that acquired in
between joined the same pending start and fails with it, so no live lease is taken away.

### Launch arguments (MAIN-B21)

- `launcher/src/main.rs`: the `spawn` closure appends `--profile <name>` and `--profile-dir <dir>` after the operands;
  the cold-start `resolved` list keeps `--board <root>` separate. It does not understand an incoming
  `--board=<root>`: cold start would resolve it as a relative path.
- `src/main/application-profile.ts` `parseApplicationProfile` accepts both forms. **It does not change.**
- `src/main/utils.ts` `launchOperands` accepts `--board <root>` and `--board=<root>`. It does not change.
- `src/main/launch-inputs.ts` `parseLaunchInputs` is used at module load and by `handleSecondInstance`
  (`launch-dispatch.ts`); a parse error throws through both.
- Holders of the separate form, all still accepted: Windows board `.lnk` files and `setAppDetails`
  (`board-window-identity.ts` `boardLaunchCommandLine`, they target the launcher, which converts); documented command
  lines; `src/test-host/launcher.ts` and `integration-test/lib/launcher.mjs`. Linux desktop entries already use
  `--name=value` (`board-shortcut-linux.ts`). The installer's registry entries and shortcuts pass only `"%1"`/`"%V"`.
- `launcher/` has no tests; `cargo test` only compiles.

### Update check (MAIN-B25)

`src/main/version-service.ts` writes `version-check-lastTime` after every attempt. The only automatic call is the
`startup maintenance` row of `main-services.ts`, once, 5 s after start, for the default profile. About calls
`checkForUpdates(true)`. `version-check-lastNotified` is persisted, so one version is announced once across repeats
and restarts. `src/main/test-mode/published-boards-catalog.ts` is the pattern for a test-only loopback source.

### MAIN-B22: script workers

Completely fixed by EPIC-261, no work here. `src/main/worker-host.ts` subscribes each worker to
`onWebContentsGone(event.sender, cleanup)` with the default event set, so a closed, crashed or reloaded window
terminates the worker, and `worker.terminate()` also stops an endless loop. An `exit` listener fails the caller when a
worker ends without a result (`process.exit()`); messages posted before the exit are delivered first, so a normal
result is not turned into an error. `error` is handled the same way, and `settled` makes each path run once.

## Implementation plan

### MAIN-B23

- [x] **1. `src/main/command-runner.ts`, `wireSenderReaping`** — use the default set.

  ```ts
  // before
  const stop = onWebContentsGone(sender, reap, { events: ["destroyed", "render-process-gone"], repeat: true });
  // after
  const stop = onWebContentsGone(sender, reap);
  ```

  `reapSender` already removes the `senderReapers` entry, so the next `start` of the new document subscribes again.
  Update the comment ("destroyed / crash / reload").

- [x] **2. `src/main/tor-service.ts`, `acquireFetchForSender`** — drop the `events` option:
  `onWebContentsGone(sender, releaseSender);`. Keep it without `repeat`.

- [x] **3a. `src/main/search-service.ts`, `start`** — replace the `once("destroyed")` listener. `repeat` keeps the one
  subscription per sender that `watchedSenders` assumes.

  ```ts
  if (!watchedSenders.has(sender)) {
      watchedSenders.add(sender);
      onWebContentsGone(sender, () => terminateSearch(senderId), { repeat: true });
  }
  ```

  Update the header comment and the comment above the block ("closed or reloaded").

- [x] **3b. `src/main/recording-service.ts`** — use the default set, and watch from the moment the owner is reserved.
  Today a window that goes away while the partial file is being opened is noticed only when destroyed; after a reload
  the entry would stay and block every later recording of that window.

  In `startRecording`, directly after `byOwner.set(owner.id, id)`:

  ```ts
  const stop = onWebContentsGone(owner, () => { void cancelRecordingsForOwner(owner.id); });
  ```

  When `open` throws, call `stop()`. After `open`, replace `if (owner.isDestroyed())` with
  `if (owner.isDestroyed() || byOwner.get(owner.id) !== id)`, call `stop()` there, and keep the rest of that block.
  Put `stopOwnerLifecycle: stop` into the entry and delete the later `onWebContentsGone` line.

  In `cancelRecordingsForOwner`, do not clear the media grant after an await (`removePartial` already clears it
  synchronously, and the new document may have armed its own):

  ```ts
  export async function cancelRecordingsForOwner(ownerId: number): Promise<void> {
      const id = byOwner.get(ownerId);
      const entry = id ? byId.get(id) : undefined;
      if (entry) return removePartial(entry);
      byOwner.delete(ownerId);
      clearRecordingMediaGrant(ownerId);
  }
  ```

### MAIN-B21

- [x] **4. `launcher/src/main.rs`** — the launcher passes only attached values, and accepts both forms.
  - In the argument loop, before the final `else`: an argument starting with `--board=` and longer than that prefix is
    pushed to `raw_args` as two entries, `"--board"` and the value. The pipe loop and the cold start then need no
    second spelling.
  - `spawn` closure:

    ```rust
    if let Some(name) = &profile { args.push(format!("--profile={name}")); }
    if let Some(dir) = &profile_dir { args.push(format!("--profile-dir={dir}")); }
    ```
  - Cold-start list: replace the `map` with a loop that joins the board option:

    ```rust
    let mut resolved = Vec::new();
    let mut i = 0;
    while i < raw_args.len() {
        let arg = &raw_args[i];
        if arg == "--board" && i + 1 < raw_args.len() {
            resolved.push(format!("--board={}", resolve_arg(&raw_args[i + 1])));
            i += 2;
            continue;
        }
        let keyword = arg == "--board" || (i == 0 && arg.eq_ignore_ascii_case("diff"));
        resolved.push(if keyword { arg.clone() } else { resolve_arg(arg) });
        i += 1;
    }
    spawn(&resolved);
    ```
  - The early `spawn_electron(&args)` fallbacks for invalid profile options stay: the app reports the error.

- [x] **5. Original arguments of a second launch.** Owner: `src/main/launch-inputs.ts`.

  ```ts
  /** Chromium reorders a second instance's command line; the lock data carries the original one. */
  export function singleInstanceData(): { argv: string[] } {
      return { argv: process.argv };
  }

  export function secondInstanceCommandLine(commandLine: string[], data: unknown): string[] {
      const argv = (data as { argv?: unknown } | null | undefined)?.argv;
      return Array.isArray(argv) && argv.every((value) => typeof value === "string") ? argv : commandLine;
  }
  ```

  - `src/main.ts`: `app.requestSingleInstanceLock(singleInstanceData())`.
  - The `second-instance` listener (in `main-setup.ts` today; after US-2495 wherever it connects the event to
    `lifecycle.launch(run)`):

    ```ts
    app.on("second-instance", (_event, commandLine, workingDirectory, data) => {
        const argv = secondInstanceCommandLine(commandLine, data);
        if (hasTestInstanceOptions(argv)) return;
        // inside US-2495's lifecycle.launch(...)
        handleSecondInstance(stripTestInstanceOptions(argv), workingDirectory);
    });
    ```

    `stripTestInstanceOptions` and `launchOperands` are reused unchanged.

- [x] **6. Parse guard, `src/main/launch-inputs.ts` `parseLaunchInputs`.**

  ```ts
  if (hasTestControllerArguments(commandLine)) return [];
  try {
      return parseLaunchArguments(launchOperands(commandLine), workingDirectory);
  } catch (error: unknown) {
      console.warn(`Launch arguments ignored: ${errMessage(error)}`);
      return [];
  }
  ```

  `handleSecondInstance` then gets no inputs and reveals the app. At module load the app continues to `main.ts`,
  whose own parse shows the profile error box. `launch-dispatch.ts` does not change. Correct the comment in `utils.ts`
  `launchOperands` ("a second instance's command line" now applies to the fallback only).

### MAIN-B25

- [x] **7. Test-only source.**
  - New `src/main/test-mode/loopback-url.ts`: `parseTestLoopbackUrl(value: string | undefined): string | undefined`,
    moved from the validation inside `published-boards-catalog.ts` (which then calls it).
  - New `src/main/test-mode/update-check.ts`: `TEST_UPDATE_URL_ENV = "PERSEPHONE_TEST_UPDATE_URL"`,
    `getUpdateCheckSource(): { mode: "app" } | { mode: "test"; url?: string }` using `isTestInstance()`.

- [x] **8. `src/main/version-service.ts`** — owner of the check schedule and of the "successful answer" rule.
  - `fetchLatestRelease(): Promise<{ answered: false } | { answered: true; release: ReleaseInfo | null }>`:

    | Answer | `answered` | time stored |
    |---|---|---|
    | 2xx, JSON with a string `tag_name` | true, release | yes |
    | 2xx, `prerelease: true` | true, `null` | yes |
    | non-2xx (rate limit 403/429, 404, 5xx) | false | no |
    | network error, invalid JSON, no string `tag_name` | false | no |
    | test instance without the override | false, no request | no |

    The URL is `GITHUB_API_URL` in mode `app`, `source.url` in mode `test`.
  - `checkForUpdates`: store `lastCheckTime` only when `answered`. Due rule:
    `const elapsed = Date.now() - lastCheckTime; if (!force && elapsed >= 0 && elapsed < CHECK_INTERVAL_MS) return result;`
    (a clock set back does not stop the checks).
  - Schedule:

    ```ts
    const FIRST_CHECK_DELAY_MS = 5000;
    const CHECK_LOOK_INTERVAL_MS = 60 * 60 * 1000;

    export function startUpdateChecks(): void;  // no-op when already started, or when checks are off
    export function stopUpdateChecks(): void;   // clears both timers; safe to call twice
    ```

    Checks are on: mode `app` and `!applicationProfileName()`, or mode `test` with a URL. One `setTimeout` for the
    first check, then `setInterval`; each tick calls `checkForUpdates()` and logs a rejection. The stored time makes
    an hourly look do at most one successful request a day, and at most one failing request an hour.
  - Sleep and resume need no `powerMonitor` handler: the comparison uses wall-clock time, so the first tick after
    resume checks, and a failure while the network is not back is retried an hour later.

- [x] **9. `src/main/main-services.ts`** — remove the check from `startup maintenance` (and the then unused
  `applicationProfileName` import if nothing else uses it) and add a row:

  ```ts
  {
      name: "update checks",
      service: { start: () => versionService.startUpdateChecks(), dispose: () => versionService.stopUpdateChecks() },
      startPhase: "ready",
      disposalPhase: "quit",
  },
  ```

  Add both functions to the `versionService` object.

- [x] **10. Test support.** `integration-test/run.mjs`: for owned runs set
  `PERSEPHONE_TEST_UPDATE_URL: \`${HTTP_FIXTURE_URL}/update-release/latest\`` next to the boards catalog variable, and
  delete it from `env` otherwise. `integration-test/lib/http-fixtures.mjs`: routes `/update-release/latest` (mode
  `fail`, the default: 404; mode `ok`: `{"tag_name":"v999.0.0","html_url":"<fixture url>","published_at":"2026-01-01T00:00:00Z","body":"","assets":[]}`;
  counts requests), `/update-release/control?mode=fail|ok` (sets the mode, resets the count),
  `/update-release/stats` (`{ requests }`). Document the variable in `doc/standards/integration-tests.md` next to
  `PERSEPHONE_TEST_BOARDS_CATALOG_URL`.

  Implement steps 7, 9, 10 and the schedule first, run the update test while the time is still stored after a failure
  (it must fail at the second start), then apply the "store only on answer" change.

### Checks

- [x] `npm run typecheck`, `npm run lint`.
- [x] `cargo build --release` and `cargo test` in `launcher/`.

## Tests

Run only these, by file or test filter, before and after the fix. Delete nothing else from the profile.

1. `integration-test/tests/core/startup/startup.test.mjs` — new test **"a second launch opens only the file it
   names"**. The user launches the app again with one file. Record the page ids, call
   `ctx.launchSecondInstance([file])`, wait for the file's page, and expect the new ids to be exactly that page. Fails
   today: the harness passes `--profile uitest --profile-dir <dir>`, so the profile folder opens as a second page.
   Deterministic: inputs are delivered in order and the folder is sent before the file. Close the new page after.

   Same file, **"a second launch that cannot be parsed reveals the app"** (the parse guard). The harness cannot send an
   invalid profile option (the second process stops at its own parse), so emit the event with
   `ctx.app.main.script.execute`: minimize the window, then
   `electron.app.emit("second-instance", {}, [process.execPath, "--profile", "bad name!"], process.cwd())`. Expect no
   script error, the window restored and the same page ids. Fails today: the listener throws.

2. `integration-test/tests/core/session/session.test.mjs` — new test **"a command of a reloaded window ends"**.
   - Write a script file that writes `process.pid` to a file and then waits (with a 120 s self-exit as a safety net).
     Start it with `script.execute`: `app.proc.execute('node "<script>"'); return true;`. Wait for the pid file.
   - Set `window.__us2499 = 1` with `window.screen.evaluate`, then change the language with
     `ctx.app.languages.apply(...)` (see `core/settings/settings.test.mjs`, without `restartApp`). Wait until the
     marker is gone and `pages.all` answers.
   - Wait until `process.kill(pid, 0)` throws. Fails today: the process stays.
   - Start a second copy from the new document, wait for its pid and expect it to be alive.
   - `finally`: kill both pids, restore the language and wait for that reload.

3. `integration-test/tests/core/startup/update-check.test.mjs` (new) — **"a failed update check is repeated at the
   next start"**.
   - Fixture mode `fail`. `ctx.restartApp(callback)`: delete `version-check-lastTime` and
     `version-check-lastNotified` from `<userData>/config.json` (path from `ctx.app.main.runtime.paths`, read before
     the restart).
   - Poll `/update-release/stats` until one request, then wait 1500 ms (the answer is from loopback).
   - Mode `ok`, `ctx.restartApp()`. Poll until a request arrives and `config.json` holds
     `version-check-lastNotified: "999.0.0"`. Fails with the time stored after a failure: no second request.
   - `finally`: mode `fail`.

No UI test for: the Tor fetch lease (needs a Tor executable and exposes no lease count), search (no way to hold a walk
open deterministically), recording (the language reload already stops it before the reload; only a crash or a dev
reload reaches the main-side path), the launcher (Rust, started outside the harness) and the hourly repeat (the
interval is not shortened for tests).

Manual check of the launcher: copy the built `persephone-launcher.exe` to a scratch folder beside a small
`persephone.exe` that prints its arguments, run it with `--profile unused-name file.txt` and `--board <folder>`, and
read the arguments.

## Concerns

- **Does a reload kill something a user wants to keep?** A program started with `app.proc.execute` and still in the
  job's process tree is killed, as a window close already does. The new document has no handle to it, so it could
  never be stopped from the UI.
- **Lock data from another version.** An older second instance sends none: the handler uses `commandLine` as today
  (the new launcher's attached forms then survive). An older first instance ignores the data.
- **Trust of the lock data.** Only a process of this user can send it, and it can already send any command line.
- **A test run and GitHub.** A test instance without the override makes no request at all. With the override only a
  `http://127.0.0.1:<port>` URL is accepted. The default fixture mode is 404, so other tests see no toast.
- **The toast is broadcast once.** With no window ready to receive it, the version is still marked as announced. This
  is today's behavior and is not changed.
- **US-2495** (implemented first) owns the second-instance connection and the disposal run. Step 5 changes only which
  argument list is passed on; step 9 is an ordinary table row.

### Found, not fixed here

- About shows "up to date" when a manual check fails: `checkForUpdates` never sets `UpdateCheckResult.error`.
- The integration harness and `src/test-host/launcher.ts` pass the separate profile form; step 5 makes it correct, so
  they stay as they are.

## Acceptance criteria

- [x] After a reload of a window, its `app.proc` processes are gone, its Tor fetch lease is released, its search
      worker is terminated and its recording is cancelled. Work of other windows, board jobs, Tor pages of other
      windows and everything the new document starts keep running.
- [x] A second launch opens exactly the named files, folders, boards or diff, with the profile options in either form
      and in any position. A command line that cannot be parsed reveals the app and throws nothing.
- [x] The launcher passes only `--profile=`, `--profile-dir=` and `--board=`, and accepts both forms.
- [x] A failed update check stores no time; the check is looked at hourly while the app runs, succeeds at most once in
      24 h, announces a version once, and stops at quit. Named profiles do not check. A test run never reaches GitHub.
- [x] Typecheck, lint and the launcher build pass; tests 1–3 failed before and pass after.

## Test results

Before the fix (test 3 with the test-only source and the schedule in place, the time still stored after a failure):

| Test | Result |
|---|---|
| `core/startup` "a second launch opens only the file it names" | failed: the new pages were `Empty, only.txt` |
| `core/startup` "a second launch that cannot be parsed reveals the app" | failed: the window stayed minimized (the launch failed with "Invalid profile name" and was only logged) |
| `core/session` "a command of a reloaded window ends" | failed: the process was still alive |
| `core/startup` "a failed update check is repeated at the next start" | failed: no request after the restart |

After the fix all four pass. The session test waits up to 90 s for the reload, because a request that reaches the window
while it reloads is never answered.

Launcher: `cargo build --release` and `cargo test` (no tests exist) pass. The argument check with a stand-in
`persephone.exe` (always with `--profile <unused name>`, so that no running app is reached) showed `--profile=`,
`--profile-dir=` and `--board=` for both input forms, and `diff` with resolved paths.

`npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/command-runner.ts` | default "document gone" set |
| `src/main/tor-service.ts` | default set for fetch leases |
| `src/main/search-service.ts` | `onWebContentsGone`, repeat |
| `src/main/recording-service.ts` | watch from the reservation; default set; no grant clear after await |
| `launcher/src/main.rs` | attached `--profile=`, `--profile-dir=`, `--board=`; accept `--board=` |
| `src/main/launch-inputs.ts` | lock data, `secondInstanceCommandLine`, parse guard |
| `src/main.ts` | lock data |
| `src/main/main-setup.ts` (or US-2495's `app-lifecycle.ts` connection) | read the lock data |
| `src/main/utils.ts` | comment only |
| `src/main/version-service.ts` | answered rule, schedule, start/stop |
| `src/main/main-services.ts` | `update checks` row |
| `src/main/test-mode/loopback-url.ts` (new) | shared loopback URL check |
| `src/main/test-mode/update-check.ts` (new) | test-only release source |
| `src/main/test-mode/published-boards-catalog.ts` | use the shared check |
| `integration-test/run.mjs`, `integration-test/lib/http-fixtures.mjs` | update fixture |
| `integration-test/tests/core/startup/startup.test.mjs`, `update-check.test.mjs` (new), `core/session/session.test.mjs` | tests |
| `doc/standards/integration-tests.md`, `doc/architecture/key-files.md` | new variable, new test-mode files |

## Files that need no change

`src/main/webcontents-lifetime.ts`, `src/main/worker-host.ts`, `src/main/browser/private-session.ts`,
`src/main/board-host/BoardBridgeConnections.ts`, `BoardJobRetention.ts`, `BoardOwnerLifetime.ts`, `src/main/terminal-service.ts`,
`src/renderer/api/internal/RendererEventsService.ts`, `src/renderer/api/proc.ts`, `node-fetch.ts`,
`src/main/application-profile.ts`, `src/main/launch-dispatch.ts`, `src/main/pipe-server.ts`,
`src/main/board-window-identity.ts`, `board-shortcut-linux.ts`, `build/installer.nsh`, `src/ipc/test-host-protocol.ts`,
`src/renderer/editors/about/AboutView.ts`.
