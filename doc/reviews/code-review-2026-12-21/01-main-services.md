> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 01 Main process: OS services and windows

## Summary

**Verdict: Mixed.** The structure is good. The runtime edges (startup, quit, failure results, writes) are weaker than the
structure suggests.

What is good:
- The 2026-12 targets landed: `launch-dispatch.ts` is one launch path, `trayService` gives one close-to-tray answer,
  `WindowGeometry` owns bounds, `selectPlatformBackend` gives one shape per OS concern, and `external-executable.ts`
  owns tool lookup for Tor, VLC and terminals.
- `ClipboardHistoryStore`, `main-channel-table.ts`, `onWebContentsGone`, `renderer-rpc.ts`, `src/main/git/` and the
  guarded IPC binding are focused modules with clear contracts.
- `main-services.ts` is still a readable table.

The 3 biggest problems:
1. **Startup and quit have unguarded gaps.** A second launch that arrives while the app starts creates a window before
   the saved windows are read, and overwrites the saved list (MAIN-B1). Every "quit" disposer runs twice and is not
   awaited (MAIN-1). A window that is still saving is destroyed after 2 seconds (MAIN-B7).
2. **`git-service.ts` reports failures as success, and loses paths.** simple-git treats "exit code 1, empty stderr" as
   success, so a pull conflict or a commit refused by a quiet hook returns `ok: true`. Renames and non-ASCII names are
   parsed wrongly (MAIN-B2 to B4). All were reproduced with simple-git 4.0.2 in a scratch repository.
3. **Recovery files can be lost.** The file that lists a window's tabs is written in place, and `JsonFileStore` treats
   "could not read" as "empty" and then overwrites the file (MAIN-B8, B9).

## Coverage

- **Read in full:** `src/main.ts`, `main-setup.ts`, `main-services.ts`, `launch-*.ts`, `launcher-path.ts`,
  `command-line-linux.ts`, `application-profile.ts`, `stdio-guard.ts`, all `window-*` / `open-window*` files,
  `page-move.ts`, `drag-model.ts`, `json-file-store.ts`, `e-store.ts`, `ui-preferences.ts`, `i18n-locale.ts`, `utils.ts`,
  `dialog-folder-memory.ts`, `path-watch-service.ts`, `clipboard-service.ts`, `clipboard-history-store.ts`, `clip-service*`,
  `system-clipboard.ts`, `git-service.ts`, `git-binary.ts`, `src/main/git/*`, `command-runner.ts`, `sidecar-process.ts`,
  `mneme-service.ts`, `tor-service.ts`, `tor-executable.ts`, `video-stream-server.ts`, `vlc-launcher.ts`, `worker-host.ts`,
  `search-service.ts`, `search-worker.ts`, `pipe-server.ts`, `version-service.ts`, `snip-service.ts`,
  `recording-service.ts`, `desktop-awareness*`, `virtual-desktop-manager.ts`, `windows-sso.ts`, `windows-env.ts`,
  `external-executable*`, `tray-service*`, `unseen-mode.ts`, `host-fullscreen-controller.ts`, `keep-screen-awake.ts`,
  `global-mute-service.ts`, `native-dialog*`, `linux-*`, `renderer-rpc.ts`, `renderer-window.ts`,
  `webcontents-lifetime.ts`, `main-channel-table.ts`, `channel-delivery.ts`, `os-drag*`, `page-capture.ts`,
  `ipc-sender-*`, `app-asset-protocol.ts`, `html-preview-protocol.ts`, `routed-fetch-protocol.ts`, `media-grants.ts`,
  `one-shot-frame-grant.ts`, and the matching `src/ipc/main/` handlers.
- **Read in part, to trace callers:** `launcher/src/main.rs`, `board-window-identity.ts`, `terminal-launcher*.ts`,
  `audio-service.ts` (window lifetime), `BoardOwnerLifetime.ts`, `board-trust-store.ts`, and in the renderer
  `RendererEventsService.ts`, `PagesPersistenceModel.ts`, `PagesLifecycleModel.ts` (page move), `fs.ts`,
  `VideoStreamSession.ts` and the Git tree models.
- **Not opened:** `client-certificate-policy.ts`, `coalesce-pending-call.ts` callers, `voice-typing-controller.ts`,
  `browser-registration*.ts`, `tor-src-protocol.ts`, `session-proxy.ts`, `snip-tool/` beyond a search.
- **How bugs were checked:** by reading. Nothing was run in Persephone. Small scratch scripts checked simple-git, the
  profile parser, `SidecarProcess` and `where`.

## Bugs

### MAIN-B1: A second launch during startup creates a window before the saved windows are loaded
- **Severity:** High   - **Status:** CONFIRMED (code path; not reproduced in a running app)
- **Where:** `src/main/main-setup.ts:55-64`, `:109-112`; `src/main/launch-dispatch.ts:8-12`, `:24-28`;
  `src/main/open-windows.ts:146-159`, `:198-203`, `:353-362`
- **Trigger -> result:** Persephone is closed. The user selects two files in Explorer and opens them. Each launcher finds
  no pipe and starts Electron; the second process hands its arguments to the first. Result: an extra window that the
  registry does not know, the second file is not opened, and `openWindows.json` is overwritten with `[{index: 0}]`. Other
  saved windows (with their unsaved tabs and names) are no longer restored.
- **Why it happens:** Electron emits `second-instance` right after `ready`. Our `ready` handler first awaits
  `components.whenReady()` and then the recording cleanup (`main-services.ts:312-323`), and only then restores windows. In
  that gap `handleSecondInstance` calls `bringToFront()` -> `ensureNormalWindow()` -> `createWindow()` with an empty
  registry, and `saveState()` writes the file. `restoreState()` then replaces `this.windows`, so the live window is
  orphaned: `windowReady` is refused, `whenReady` never resolves, and the queued file is never sent. The app protocols are
  also not registered yet when that window loads. Nothing checks whether restoration has run.
- **Fix:** `launch-dispatch.ts` keeps a queue until `dispatchStartupLaunch` has run, then drains it. As a safety net,
  `OpenWindows` refuses to create a window or save before `restoreState`.

### MAIN-B2: Git commands that fail quietly are reported as success
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced with simple-git 4.0.2)
- **Where:** `src/main/git-service.ts:23-30`, `:438-453`, `:638-662`; `src/main/git-binary.ts:251-257`
- **Trigger -> result:** (a) Fetch, then Pull with a conflict: Git prints `CONFLICT` to stdout and nothing to stderr. `pull`
  returns `{ ok: true, summary: "...CONFLICT..." }`, and the user gets a **success** toast. (b) A pre-commit hook that exits
  1 without output, or nothing staged: `commit` returns `ok: true`. "Commit & Push" (`GitChangesView.ts:304`) then pushes
  without the commit.
- **Why it happens:** simple-git's default error rule needs a non-zero exit code **and** stderr output. `createGit` does not
  set an `errors` handler, and `hadConflicts` is only computed in the `catch`.
- **Fix:** Pass an `errors(error, result)` plugin for working-copy instances that rejects on any non-zero exit code with
  stdout plus stderr. Check the reads that expect exit code 1 (`git config <key>`); they already catch. Consider the same
  for `catalogGit` after checking its commands.

### MAIN-B3: Renamed files lose their old path in the status list
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced)
- **Where:** `src/main/git-service.ts:193-206`; used by `src/renderer/editors/git-tree/GitChangesView.ts:31-32` and
  `src/renderer/components/git-tree/GitChangesModel.ts:125`
- **Trigger -> result:** `git mv old new`, then Unstage in the Changes panel. Only `new` is unstaged and the deletion of `old`
  stays staged, so the next commit deletes the file. Discard misses the old path the same way.
- **Why it happens:** The code splits `path` on `" -> "`. simple-git returns `{ path: "new", from: "old" }`, so `oldPath` is
  never set.
- **Fix:** Use `f.from`. Remove the arrow parsing.

### MAIN-B4: A commit's file list is wrong for non-ASCII names, merges and renames
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced; for merges, also in this repository: 0 files listed, 540 changed)
- **Where:** `src/main/git-service.ts:325-347`; used by `src/renderer/editors/git-tree/CommitDiffPanelModel.ts:49`
- **Trigger -> result:** Select a commit that touches a file with a Cyrillic name: the list shows a quoted octal string
  (`"\321\204..."`) and its diff is empty on both sides. Select a merge commit: the list is empty. A rename appears as a
  delete plus an add.
- **Why it happens:** `diff-tree` runs without `-z`, so Git quotes the path. It prints nothing for a merge unless told which
  parent to use, and it does not detect renames without `-M`. The comment promises "vs its first parent" and `R`/`C` rows.
- **Fix:** Diff against the first parent with `-z -M`, and parse with `parseNulList` from `src/main/git/git-output.ts`.

### MAIN-B5: One unreadable file stops the whole file search
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/search-worker.ts:151`, `:289-299`, `:331-335`
- **Trigger -> result:** Search a folder that holds a text file the user cannot read (locked by another program, no
  permission, a cloud placeholder that is offline). The search ends with an error; later files are never searched.
- **Why it happens:** The folder read, the `stat` and the binary check each have a `catch`, but `searchFileContent()` does
  not. Its `readFileSync` error reaches the outer handler, which posts `error`.
- **Fix:** Catch per file and skip it. Better: count skipped files and show the number in the "complete" message.

### MAIN-B6: Changing the Tor SOCKS port breaks every Tor page
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/tor-service.ts:397-419`, `:425-431`; setting text in `src/renderer/api/settings-schema.ts:56`
- **Trigger -> result:** Open a Tor page once (this writes `torrc`), then change "Tor SOCKS port" because the port is in use,
  which is what the setting says to do. Tor still starts on the old port, and pages use the new port. All requests fail,
  while the page says "connected".
- **Why it happens:** `ensureTorrc` writes the file only when it is missing, to protect user edits.
- **Fix:** Pass `--SocksPort <port>` on the command line; it overrides the file, and user edits stay.

### MAIN-B7: The 2-second force-close can destroy a window that is still saving
- **Severity:** Medium   - **Status:** PLAUSIBLE (how often a save takes over 2 seconds was not measured)
- **Where:** `src/main/open-window.ts:100-121`; `src/renderer/api/internal/RendererEventsService.ts:150-173`;
  `src/renderer/api/internal/save-window-state.ts:6-15`
- **Trigger -> result:** Close a window with many or large unsaved pages on a slow disk, or during a recording that must be
  finalized. After 2 seconds the window is destroyed: the last edits are lost, or the recording is deleted
  (`recording-service.ts:81` cancels it when the window goes).
- **Why it happens:** The timer cannot tell "hung" from "busy". Board windows answer `"prompting"` to stop it; normal windows
  send nothing until everything is saved.
- **Fix:** The renderer answers `"saving"` at once. Main then allows a longer limit (for example 30 s). Silence for 2 seconds
  still means hung.

### MAIN-B8: The file that lists a window's tabs is written in place
- **Severity:** Medium   - **Status:** CONFIRMED (mechanism); the loss needs a crash or kill during the write
- **Where:** `src/renderer/api/pages/PagesPersistenceModel.ts:64-67` -> `src/renderer/api/fs.ts:69-76`, `:140-144`, `:435`;
  read by `src/main/window-states.ts:8-22`; deleted by `src/main/open-windows.ts:252-262`
- **Trigger -> result:** Power loss, a renderer crash, or MAIN-B7's forced close while `openFiles<N>` is being written leaves
  cut-off JSON. At the next start the window opens empty. If the window is one of several and is closed, main reads the
  broken state as "no pages worth keeping" and deletes the file.
- **Why it happens:** `writeFileSync` truncates first. The most important recovery file does not use the temp-and-rename that
  `JsonFileStore` uses for much smaller files.
- **Fix:** Atomic write for `saveDataFile` (see MAIN-7). `windowStates.getState` must report "unreadable" apart from
  "missing", and `windowOnClose` must keep an unreadable file.

### MAIN-B9: `JsonFileStore` treats an unreadable file as empty, then the next save replaces it
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/json-file-store.ts:35-42`, `:72-96`; callers that ignore `status`: `src/main/open-windows.ts:350`,
  `src/main/ui-preferences.ts:33`, `src/main/site-permission-store.ts:81`, `src/main/download-service.ts:423`,
  `src/main/site-extension-trust-service.ts:57`, `src/main/catalog/catalog-adoption-store.ts:50`;
  `src/main/board-trust-store.ts:122-138` saves over the file at once
- **Trigger -> result:** Antivirus or a backup tool locks a file for a moment at startup, or one entry fails validation. The
  store returns defaults, and the first save writes them: saved windows, site permissions or board trust are gone. Board
  trust also re-imports the old `trustedBoards.txt`, so a board whose trust was removed later can become trusted again.
- **Why it happens:** Any read error except `ENOENT` becomes `"invalid"`, and only two of the nine users look at it
  (`result-store.ts:83`, `source-registry.ts:152`).
- **Fix:** In the store: retry a locked read briefly, and move an invalid file to `<name>.bad` before the first save. Board
  trust should migrate only on `"missing"`.

### MAIN-B10: A failed save of `openWindows.json` leaves a window that cannot be closed
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/open-window.ts:308-316`; `src/main/open-windows.ts:242-262`, `:345-347`;
  `src/main/json-file-store.ts:54-70`
- **Trigger -> result:** The disk is full, or another program holds the file when a second window closes. The window stays on
  screen and ignores every later close.
- **Why it happens:** `close()` sets `this.window = null`, calls `onClose`, and only then destroys the window. `saveState()`
  throws by default, so `destroy()` is skipped. Later closes work on `null`.
- **Fix:** `onSaveError: "warn"` for this store, and destroy in a `finally`.

### MAIN-B11: After a cancelled quit, close-to-tray stops working
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/main-setup.ts:34-37`; `src/main/open-windows.ts:75-78`, `:289-300`, `:327-328`
- **Trigger -> result:** Tray -> Quit with a dirty board window, then Cancel in its save prompt. The app keeps running. From
  then on, closing the last window quits the app although close-to-tray is on.
- **Why it happens:** `doQuit` is set to true and nothing resets it. The `"cancel"` branch only clears the timer.
- **Fix:** Reset `doQuit` on `"cancel"`. MAIN-1 gives the flag one owner.

### MAIN-B12: Seeking in an HTTP video leaves upstream connections open
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/video-stream-server.ts:539-590` (`:588`)
- **Trigger -> result:** Seek several times in a video served from a URL. Each seek drops the local request but keeps the
  remote connection open and paused. A server that limits connections per client then stops answering.
- **Why it happens:** `sourceResponse.pipe(res)` does not destroy the source when `res` closes. The file path uses
  `pipeline`, which does. A request that has not answered yet is not cancelled either.
- **Fix:** `pipeline(sourceResponse, res)`, plus an abort signal from `res` "close" into `makeHttpRequest`.

### MAIN-B13: Video headers are sent to another site after a redirect
- **Severity:** Medium (security)   - **Status:** CONFIRMED
- **Where:** `src/main/video-stream-server.ts:593-629`
- **Trigger -> result:** Open a video from a cURL command with `Cookie` or `Authorization`. The server redirects to a file host
  on another domain. The credentials are sent to that host.
- **Why it happens:** The redirect branch passes the same `headers` on without comparing origins.
- **Fix:** Drop `Authorization`, `Cookie` and `Proxy-Authorization` when the origin changes, as browsers and cURL do.

### MAIN-B14: Two videos opened at the same moment break the video server
- **Severity:** Low   - **Status:** CONFIRMED (race; the window is a few milliseconds at first use)
- **Where:** `src/main/video-stream-server.ts:148-170`
- **Trigger -> result:** Two video pages restore together. The second start fails with "address in use", and so does every
  later one until restart. Board-pipe videos then show an error; other videos fall back to the plain URL or path.
- **Why it happens:** `ensureServerRunning` has no in-flight guard. The second call overwrites `httpServer` with a server that
  never listens, and the listening one is no longer referenced. Each failed call also leaks a cleanup interval.
- **Fix:** Wrap it in `coalescePendingCall`; set `httpServer` and the interval only after "listening".

### MAIN-B15: A video session expires while its page is still open
- **Severity:** Low   - **Status:** PLAUSIBLE (how long Chromium keeps one request open was not tested)
- **Where:** `src/main/video-stream-server.ts:22`, `:156-164`, `:203`
- **Trigger -> result:** Pause a local or HTTP video for more than 30 minutes, then seek. The server answers 404 and the player
  shows an error.
- **Why it happens:** `lastAccessed` changes only when a request starts. Only pipe sessions are kept while a request is active.
- **Fix:** Count active requests for all sources. Pages already delete their sessions, so expiry is only a backstop: tie the
  session to its renderer with `onWebContentsGone` and drop the timer.

### MAIN-B16: Clipboard history can store content marked "do not store"
- **Severity:** Medium (privacy)   - **Status:** PLAUSIBLE (no guard exists; the timing was not reproduced)
- **Where:** `src/main/clipboard-service.ts:223-272`, `:334-339`
- **Trigger -> result:** Copy a large image, then text, then a password from a password manager, all within a moment. While
  the image is encoded, the text event waits in the queue. When it runs, `clipboard.read()` returns the password, which is
  saved to disk.
- **Why it happens:** The exclusion flags belong to the queued event, but the content is read later from the live clipboard.
  Nothing compares `event.sequence` with the newest sequence.
- **Fix:** Skip the capture when a newer sequence has arrived before or after the read; the newer event captures its own
  content. For a full fix, ask the watcher for the current sequence after the read.

### MAIN-B17: The clipboard watcher's "no answer" check never fires
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/clipboard-service.ts:353-370`, `:291-326`
- **Trigger -> result:** The watcher hangs. The panel keeps showing "healthy". After the laptop sleeps, the opposite happens: a
  false error until the next answer.
- **Why it happens:** Each ping moves the deadline 3 seconds ahead, and pings run every second, so the deadline is never
  reached. A pong does not touch it.
- **Fix:** Store the time of the last pong and compare against that.

### MAIN-B18: Waiting for a window that never becomes ready has no limit
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/open-windows.ts:171-173`, `:242-270`; `src/main/renderer-rpc.ts:108-117`;
  `src/main/launch-dispatch.ts:42`, `:51`; `src/main/page-move.ts:44-51`
- **Trigger -> result:** A window closes or its renderer fails to load before `windowReady`. An MCP `call`, a file open or a
  page move to that window waits forever.
- **Why it happens:** `whenReady` has no reject path, and `requestRenderer` starts its timeout and listens to its signal only
  after the wait. The comment in `page-move.ts:44` ("The lifetime deadline covers target readiness") is therefore not true.
- **Fix:** Reject `whenReady` when the window closes, and race the wait against the timeout and the signal (see MAIN-6).

### MAIN-B19: A failed page move loses the page
- **Severity:** Medium   - **Status:** PLAUSIBLE (needs a target that fails or takes over 30 seconds)
- **Where:** `src/main/page-move.ts:23-63`; `src/renderer/api/pages/PagesLifecycleModel.ts:494-504`, `:532-568`
- **Trigger -> result:** Drag a tab out to a new window and close that window before it loads. The page is in neither window.
  Unsaved text stays only in a cache file that no window lists.
- **Why it happens:** After `movePageOut` the source has removed the page. The failure branches release the board owners but do
  nothing with `savedPage`.
- **Fix:** On failure, send `movePageIn` with `savedPage` back to the source window, or to any normal window if it closed.

### MAIN-B20: Terminal lookup prefers a program in the current folder
- **Severity:** Medium (security)   - **Status:** CONFIRMED for `where`; PLAUSIBLE for `start`
- **Where:** `src/main/external-executable-windows.ts:17-19`; used by `src/main/terminal-launcher-windows.ts:12`, `:30-45`;
  `openWindowsTerminal` in the same file runs `start` with the target folder as its working folder
- **Trigger -> result:** Open a file from a downloaded folder that contains `pwsh.exe` while Persephone is closed, then use
  "Open terminal". `where pwsh` lists the current folder first, and the first line is used, so the planted program runs.
  `cmd /c start` with a bare name has the same search rule in the folder the terminal opens in.
- **Why it happens:** `where` searches the current folder before PATH, and the app's current folder is the caller's.
- **Fix:** Search PATH only. `git-binary.ts:58-70` already has such a function, also named `findWindowsExecutable`; keep one.
  Always pass `start` an absolute path.

### MAIN-B21: Named-profile launches can fail or open an extra page
- **Severity:** Low   - **Status:** PLAUSIBLE (the argument order comes from the comment at `utils.ts:135-136` and the
  Electron docs; the parser result was reproduced)
- **Where:** `launcher/src/main.rs` (`spawn` closure pushes `--profile <name>` after the operands);
  `src/main/application-profile.ts:15-20`; `src/main/utils.ts:132-151`; `src/main/main-setup.ts:109-112`
- **Trigger -> result:** Open a file or board shortcut for a named profile while that profile is still starting. Chromium moves
  switches ahead of values, so `--profile` takes the file path as its value. The parser throws "Invalid profile name." in
  the `second-instance` handler, and the file is lost. With `--profile-dir` too, the profile folder opens as a page.
- **Fix:** The launcher uses `--profile=<name>`, `--profile-dir=<dir>` and `--board=<root>`, as Linux does. The handler catches
  parse errors.

### MAIN-B22: Script workers can hang their caller and outlive their window
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/worker-host.ts:137-208`
- **Trigger -> result:** A worker function that calls `process.exit()` never settles the caller's promise. A worker in an endless
  loop keeps a CPU core busy after its window closes, until the app quits.
- **Why it happens:** There is no `exit` listener, and cleanup runs only when a message arrives. Search and commands both watch
  their owner; this host does not.
- **Fix:** Handle `exit`, and end the owner's workers through `onWebContentsGone`.

### MAIN-B23: A renderer reload leaves commands, Tor leases and searches running
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/command-runner.ts:174`; `src/main/tor-service.ts:494`; `src/main/search-service.ts:93`;
  `src/main/recording-service.ts:81`. Reload source: `RendererEventsService.handleReloadForLanguage`
- **Trigger -> result:** Start a long command with `app.proc`, then change the language. The page reloads, the process keeps
  running with no owner, and nothing in the UI can stop it. A Tor fetch lease keeps Tor running until the window closes.
- **Why it happens:** These sites do not include `did-navigate`; path watch and HTML preview do. See MAIN-5.
- **Fix:** Use the shared "document gone" rule.

### MAIN-B24: Changes to `.asar` files are dropped by path watching
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/path-watch-service.ts:124-141`, `:548-569`
- **Trigger -> result:** An `.asar` file is created in a watched folder. The Explorer panel does not show it, and an unhandled
  rejection is logged.
- **Why it happens:** `normalizePath` refuses any path with an `.asar` part. That rule is for subscription targets, but event
  paths use the same function, and `handleRawEvent` is called with `void`.
- **Fix:** Separate "validate a target" from "compute a key".

### MAIN-B25: A failed update check counts as done
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/version-service.ts:77-83`; `src/main/main-services.ts:361-362`
- **Trigger -> result:** Start the app offline: no new check for 24 hours. An app that lives in the tray for weeks checks only
  once, 5 seconds after start.
- **Fix:** Store the time only after a successful answer, and repeat the check daily.

## Refactorings

### MAIN-1: One owner for the app lifecycle (startup gate, quit state, disposal)
- **Priority:** P1   - **Effort:** M
- **Where:** `src/main/main-setup.ts:33-113`; `src/main/main-services.ts:428-451`; `doQuit` in `open-windows.ts:43`, `:76`,
  `:327`, `window-names.ts:86`
- **Problem:** The table is clear, but the sequence around it is not:
  - `will-quit` fires twice. `disposeMainServices("quit")` runs on the **first** pass, next to the service gate, and again on
    the second. The phase names suggest "before" and "after" the gate. Every disposer must happen to be idempotent.
  - Async disposers are dropped (`void result`, `:448`), and pending `JsonFileStore.save()` calls are not flushed.
  - `startMainServices` has no error isolation. One failing "ready" row (a throwing `restoreState`, or the tray, which
    rethrows by design on Windows) stops all later rows: pipe server, catalogs, update check.
  - "Is the app restored yet" does not exist, which caused B1. `doQuit` is a public field set in three places, which caused
    B11.
- **Refactor:** An `AppLifecycle` class with the states `starting`, `running`, `quitting`. It owns the launch queue until
  restoration, `requestQuit()` / `cancelQuit()`, and one disposal run: before-gate rows, module services, then "quit" rows
  once, awaited together under the existing 5-second limit, with store flushes. Each start row runs in its own `try` with its
  name in the log; rows that must stop startup say so. `main-setup.ts` only connects Electron events to it.
- **Payoff:** Removes the bug class of B1 and B11. A new service no longer has to survive being disposed twice.
- **Risk / contracts:** Keep the order of the setup phases, the synchronous scheme registration before `ready`, and the
  GPU crash-limit switch.

### MAIN-2: Give working-copy Git one runner and NUL-based parsers
- **Priority:** P1   - **Effort:** M
- **Where:** `src/main/git-service.ts` (whole file), `src/main/git-binary.ts:220-267`, `src/main/git/git-output.ts`
- **Problem:** Catalog Git has a bounded runner, output parsers and push classification in `src/main/git/`. Working-copy Git
  repeats weaker versions: line splitting, its own rejection regex (`:626`), `.env()` chosen per call, and no deadline. Reads
  turn every error into an empty list, so "Git failed" and "no changes" look the same. B2 to B4 all come from this layer.
- **Refactor:** Move the file to `src/main/git/` as `working-copy-log.ts`, `working-copy-status.ts` and
  `working-copy-mutations.ts` over one `runWorkingCopy(dir, args, { mutating })` that sets the environment, the exit-code rule
  and a deadline for network commands. Use `parseNulList` and `classifyPushRejection`.
- **Payoff:** One place decides what a Git failure is. Non-ASCII paths work everywhere.
- **Risk / contracts:** Keep the never-throw IPC results and `GIT_OPTIONAL_LOCKS=0` for reads (it prevents a refresh loop).

### MAIN-3: Group the 157 files at the root of `src/main/`
- **Priority:** P2   - **Effort:** M (mechanical)
- **Where:** `src/main/*.ts`
- **Problem:** Prefixes help for some families (24 `board-*` files), but the flat folder hurts in two ways. Many subsystems are
  split between the root and a folder: `cdp-service.ts` and `cdp/`, `git-service.ts` and `git/`, `browser-service.ts` and
  `browser/`, `module-service-supervisor.ts` and `module-service/`. An agent that opens the folder misses the entry point.
  And small files with generic names (`utils.ts`, `drag-model.ts`, `launch-operand.ts`, `page-move.ts`) do not show their
  subsystem.
- **Refactor:** Pure moves, one commit per group. Entry points go into the existing folder of their subsystem.

  | Folder | Takes from the root |
  |---|---|
  | `app/` | `main-setup`, `main-services`, `application-profile`, `stdio-guard`, `launch-*`, `launcher-path`, `pipe-server`, `version-service`, `i18n-locale`, `windows-env`, `app-asset-protocol`, `utils`, `constants` |
  | `windows/` | `open-window*`, `window-*`, `renderer-window`, `page-move`, `drag-model`, `host-fullscreen-controller`, `tray-service*`, `native-dialog*`, `dialog-folder-memory`, `desktop-awareness*`, `virtual-desktop-manager`, `unseen-mode`, `keep-screen-awake`, `global-mute-service`, `voice-typing-controller` |
  | `ipc/` | `ipc-sender-*`, `renderer-rpc`, `webcontents-lifetime` |
  | `storage/` | `json-file-store`, `e-store`, `ui-preferences`, plus the atomic writer (MAIN-7) |
  | `processes/` | `sidecar-process`, `command-runner`, `command-line-linux`, `worker-host`, `search-*`, `mneme-service`, `snip-service` |
  | `os/` | `external-executable*`, `linux-*`, `clip-service*`, `system-clipboard`, `os-drag-*`, `fileIconCache`, `windows-sso`, `browser-registration*`, `terminal-launcher*`, `vlc-launcher` |
  | `clipboard/` | `clipboard-service`, `clipboard-history-store` |
  | `media/` | `video-stream-server`, `recording-service`, `media-grants`, `one-shot-frame-grant`, `page-capture`, `audio-*` |
  | `network/` | `tor-*`, `session-proxy`, `session-src-protocol`, `routed-fetch-protocol`, `browser-network-service`, `network-logger` |
  | `board/`, `capability/` | the remaining `board-*` and `capability-*` files, with `main-channel-table` and `channel-delivery` |
  | existing `git/`, `cdp/`, `mcp/`, `browser/`, `module-service/` | their root entry points |

- **Payoff:** "Where is X" becomes one folder listing of about 12 names, and import zones can be stated per folder.
- **Risk / contracts:** About 290 path mentions in docs, `eslint.config.mjs` (zones and the `platformChecks` list), scripts and
  tests must move too. `search-worker.ts` is a build entry in `scripts/`. Several files use `__dirname`; the bundle is one
  file, so that does not change. Do this after the bug fixes and after the uncommitted audio work lands.

### MAIN-4: One helper for one-shot `persephone-snip` commands
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/clip-service-windows.ts:9-66` (twice), `src/main/snip-service.ts:32-59`,
  `src/main/windows-sso.ts:67-110`, `src/main/native-dialog-tracker.ts:79-123`
- **Problem:** Five copies of "spawn the tool, collect stdout, check the exit code, parse JSON". Only the SSO copy has a time
  limit. A hung `clipboard-read` or `dialog-info` therefore blocks the caller forever. The path lookup lives in the screen-snip
  service, so clipboard, SSO and dialogs import "snip".
- **Refactor:** `snip-tool.ts` with `getSnipToolPath()` and
  `runSnipTool(args, { input?, timeoutMs, sensitive? }): Promise<{ code, stdout } | undefined>`. Callers keep only parsing. The
  screen snip passes no limit, because it waits for the user.
- **Payoff:** About 100 lines less, and a time limit everywhere.
- **Risk / contracts:** SSO output is a credential: the helper must never log stdout.

### MAIN-5: Name the rules for "the renderer that owned this is gone"
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/webcontents-lifetime.ts`; 20 call sites with five different event sets; direct `"destroyed"` listeners in
  `clipboard-service.ts:403`, `search-service.ts:93`
- **Problem:** Each caller picks from `destroyed`, `render-process-gone` and `did-navigate`. The reason is written down in two
  places only, and four callers are wrong (B23). A new author copies the nearest call.
- **Refactor:** Two named functions: `onRendererDocumentGone` (all three events, for things started by page code: commands,
  workers, searches, leases, previews, watches) and `onWebContentsDestroyed` (for things that belong to the window). The event
  list becomes private; a call that needs another set states why.
- **Payoff:** The choice becomes a question with two answers. Fixes B22 and B23.
- **Risk / contracts:** Path watch must handle a crash as well after this change; check that it re-subscribes.

### MAIN-6: Move window readiness into `OpenWindows`
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/open-windows.ts:14-22`, `:91-96`, `:171-173`; own waits in `renderer-rpc.ts:109`,
  `launch-dispatch.ts:42`, `mcp/ai-vision/main-root.ts:140`, `mcp/ai-vision/test-window-operations.ts:125-128`,
  `module-service-supervisor.ts:339`
- **Problem:** The record exposes `whenReady`, `ready` and `rendererReady`. Six callers wait on it, two of them with their own
  timeout wrapper, the rest without any limit.
- **Refactor:** `openWindows.waitUntilReady(index, { signal, timeoutMs })`, which rejects with `window-unavailable` when the window
  closes. The resolver becomes private.
- **Payoff:** Fixes B18 at the root and deletes two wrappers.
- **Risk / contracts:** Keep the MCP error codes.

### MAIN-7: One atomic file writer
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/json-file-store.ts:54-70`, `:114-131`; `src/main/clipboard-history-store.ts:315-330`, `:402-422`;
  in-place writes: `src/renderer/api/fs.ts:75`, `src/main/board-storage.ts:252`, `:266`
- **Problem:** Four versions of temp-and-rename, none with a retry for the short locks that are common on Windows, while the most
  valuable files (tab lists, unsaved text, board data) are written in place.
- **Refactor:** `src/shared/node/atomic-file.ts` with `writeFileAtomic` and `writeFileAtomicSync` (unique temp name, rename with a
  short retry on `EPERM`/`EBUSY`/`EACCES`, cleanup). Use it in `JsonFileStore`, the clipboard store, board storage and the
  renderer's data and cache files. User documents keep in-place writes: rename would change their attributes and links.
- **Payoff:** Fixes B8 and most of B9 and B10.
- **Risk / contracts:** File names and formats do not change. Check the import zones for the shared location.

### MAIN-8: Split `video-stream-server.ts`
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/video-stream-server.ts` (695 lines); open since the 2026-11 review (MAIN-14)
- **Problem:** Session table, HTTP server, MP4 rewriting, HTTP proxy and pipe serving share one file and module state. Four bugs
  (B12 to B15) sit in the server and proxy parts.
- **Refactor:** `mp4-faststart.ts` (layout and offset patching), `http-media-source.ts` (request, redirects, cancellation) and a
  `VideoStreamServer` class (single start, sessions, owner lifetime).
- **Payoff:** The bug fixes land in small files. The MP4 code can be read without the server.
- **Risk / contracts:** The URL shape `/video-stream/<id>` and the default port 7866.

### MAIN-9: Turn `path-watch-service.ts` into classes
- **Priority:** P2   - **Effort:** M
- **Where:** `src/main/path-watch-service.ts` (780 lines; `flushSubscription` is 109 lines)
- **Problem:** Watcher pooling, subscriptions, move tracking (announced moves and file-identity moves) and diagnostics share eight
  module-level variables. The move rules are spread over five functions. A flush awaits up to 1,000 `stat` calls, and a second
  flush of the same subscription can overtake it, so batches can arrive out of order. While a move is in progress, empty
  batches are sent on every timer tick.
- **Refactor:** `PathWatchPool` (OS watchers), `PathMoveTracker` (intents, identity matching, "was this path moved"),
  `PathWatchSubscription` (pending events, one flush at a time, classification). The service object stays the public API. Skip
  empty batches.
- **Payoff:** The move rules can be read in one file, and ordering is guaranteed.
- **Risk / contracts:** Keep the batch format, the W2/W3 rules in the comments, and "no await between finding a watcher and
  registering".

### MAIN-10: Separate launch parsing from `utils.ts`
- **Priority:** P3   - **Effort:** S
- **Where:** `src/main/utils.ts:71-211`; `src/main/launch-operand.ts`, `launch-inputs.ts`
- **Problem:** `utils.ts` has 40 importers, mostly for `getDataFolder` and `getAssetPath`. Half of the file is launch-argument
  parsing, which is also spread over two tiny files.
- **Refactor:** `launch-arguments.ts` takes `launchOperands`, `parseLaunchArguments`, `resolveBoardRoot`, the path checks and
  `launchOperandToLocalPath`. `utils.ts` becomes `app-paths.ts`.
- **Payoff:** "How are arguments parsed" is answered by one file.
- **Risk / contracts:** `utils.ts` is imported before `userData` is set; keep the lazy lookups.

### MAIN-11: Let `SidecarProcess` own restart
- **Priority:** P3   - **Effort:** S
- **Where:** `src/main/sidecar-process.ts:134-239`; `src/main/mneme-service.ts:122-133`
- **Problem:** Two nearly equal wait-for-exit functions. `start()` right after `stop()` can join the attempt that is ending, or start
  while the old process still holds its lock file. `restartMneme` stops and starts by hand and skips the safe `restart()`.
- **Refactor:** One `stop({ graceful })` that remembers the exiting process; `start()` waits for it. Mneme uses `restart()`.
- **Payoff:** Callers no longer choose between three stop methods.
- **Risk / contracts:** `stop()` must still act at once during quit.

## Small items

- `git-service.ts:227-250`: the remote branch list contains an extra `origin`, because `%(refname:short)` of `origin/HEAD` is
  `origin`. The tree hides it; agents see it in `refs.remoteBranches`. Filter on the full ref name.
- `git-service.ts:10-12`: "v1 exposes exactly two operations" is wrong (there are 20). Several comments there are broken by
  removed task ids (`:324`, `:350`, `:366`, `:391`); the same in `windows-env.ts:2` and `command-runner.ts:20-21`, `:298`.
- `git-binary.ts:148-156`: a failed Git probe (for example its 5-second limit at a busy start) is cached until restart.
- `native-dialog-tracker.ts`: `withNativeDialogSync` has no caller, and nothing adds to `messageBoxControllers`. Remove both.
- `open-window.ts:153-171` repeats `window-zoom-service.ts`. Call `zoom()` and `resetZoom()`.
- `open-window.ts:308`: `close()` does not clear `quitTimeout`, so `onClose` runs a second time 2 seconds later. Harmless today.
- `open-window.ts:190` logs every navigated URL, which can contain tokens.
- `version-service.ts:9-12`, `:115-120`: re-export and wrapper object; callers can use the functions.
- `os-drag-service-linux.ts` is the same call as the Windows branch in `os-drag-service.ts:46-48`. Merge them.
- `one-shot-frame-grant.ts:12-24`: six ordering flags describe small historical differences between five grants. Two profiles
  ("frame-bound", "id-only") would be easier to check.
- `worker-host.ts` and `search-service.ts:80-174` still have the indentation of their old wrapper functions.
- `drag-model.ts`: rename to describe the job (it joins the two halves of a cross-window tab drop).
- `endpoint-registry.ts:49-55`: replying to a closed window throws inside the `catch`, which causes an unhandled rejection.
- `folder-structure.md`: "`main-setup.ts` # Application setup and window creation"; it no longer creates windows.
