# 01 Main process: services and windows

Reviewed at commit `a1e2d0b09`. Line numbers drift, so search by symbol when they no longer match.

## Summary

**Verdict: Good.** Clearly better than the first round (then: Mixed). All 25 bugs of the first round are gone on the paths that
were named. No new High bug was found, and the new classes did not break an existing flow that I could find.

What is good:
- `AppLifecycle`, `WindowReadiness`, `WindowClose` and `page-move.ts` are small, each has one job, and the order of their
  steps is written down. They re-check their state after every wait. Overlaps with a closing window end in an answer.
- `durable-file.ts` and `JsonFileStore` handle the hard cases: unique temporary names, retry, links, disk full, read-only, and
  "unreadable is not empty". The claim by rename works with two windows or two processes.
- Working-copy Git has one runner with a plain rule (exit code 0 or failure) and careful guards for paths and links.
- The folders of `src/main/` now show the subsystems.

The 3 biggest problems:
1. **A watch that ends is never taken up again** for open documents, the Git tree and theme folders. Deleting and
   rebuilding an output folder is enough (MAIN2-B1). Network folders have the same gap (MAIN2-B7).
2. **One store was left out of the durable files:** `config.json` (electron-store). When it cannot be read, Persephone does not
   start at all (MAIN2-B2).
3. **User configuration of Git leaks in or gets lost:** `log.showSignature` breaks the history (MAIN2-B4), and `GIT_SSH` is
   dropped (MAIN2-B5).

## Coverage

- **Read in full:** `src/main.ts`; all of `src/main/app/`, `core/`, `git/`, `storage/`, `clipboard/`, `os/`, `windows/`,
  `ipc/`, `processes/`; `media/` except the audio files; `network/tor-*`, `network/session-proxy.ts`; `src/shared/node/`;
  `src/shared/window-state.ts`, `src/shared/windows-executable-lookup.ts`; the matching `src/ipc/main/` handlers. This
  includes what the first round did not open: `voice-typing-controller.ts`, `browser-registration*.ts`,
  `tor-src-protocol.ts`, `session-proxy.ts` and `coalesce-pending-call.ts`.
- **Read to trace callers:** in the renderer `path-watch.ts`, `file-watcher.ts`, `FileProvider.ts`, `FileTreeProvider.watch`,
  `source-watch.ts`, `PageTransfer.ts` (most), `RendererEventsService.ts` (most), `save-window-state.ts`, `data-files.ts`,
  `watched-data-file.ts`, `window-recording.ts`, `GitRepoModel.ts` and `GitChangesModel.ts` (parts), `SourceSync.ts` (parts);
  `BoardOwnerLifetime.ts`; `conf` in `node_modules`.
- **Not opened:** `client-certificate-policy.ts` (network, area 05), the native `snip-tool`, `mneme` and `launcher` crates, and the
  callers of `JsonFileStore` in other areas beyond a search.
- **How bugs were checked:** by reading, plus small scratch scripts outside the repository for `conf`, Git, `fs.watch`,
  PowerShell and a killed child process. Persephone was not started. Linux code was only read.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| MAIN-B1, B11 | holds | Launch gate, `listRead` guard and `cancelQuit` close it. A launch in the last seconds of a quit is dropped; this is a documented limit. |
| MAIN-B7 | holds | "saving" is answered first. A renderer whose thread is blocked for 2 seconds still counts as hung; this is by design. |
| MAIN-B9 | partly | Holds for every `JsonFileStore`. `config.json` never moved to it (MAIN2-B2). |
| MAIN-B5 | holds | A second fault of the same matcher is still there (MAIN2-B3). |
| MAIN-B18 | partly | The waits end. A window whose renderer crashed is loaded again only by a launch that names a file (MAIN2-B8). |
| MAIN-B2, B3, B4 | hold | Checked against the runner and the parsers. Two gaps with the user's Git settings are new entries (MAIN2-B4, B5). |

All others (MAIN-B6, B8, B10, B12 to B17, B19 to B25) hold in the code I read. The launcher half of MAIN-B21 is in area 12.

## Bugs

### MAIN2-B1: An open file is no longer watched after its folder was deleted and made again
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/main/os/path-watch-service.ts:586` and `:694`; `src/renderer/content/providers/FileProvider.ts:80-85`;
  `src/renderer/api/file-watcher.ts` (`onFileChange`, `DirectoryWatcher`); `src/renderer/api/path-watch.ts:79`
- **Trigger -> result:** Open `dist/report.json` with no Explorer on a parent folder. Run a build that deletes `dist` and creates
  it again. The page keeps the old text and never reloads. If the file had changed once before, the page is marked as
  deleted and modified, stays so although the file is back, and Save opens "Save As".
- **Why it happens:** A file is watched through its parent folder. Removing the folder ends the watcher, and the subscription gets one
  batch with `ended: "removed"`. Recovery exists in the renderer (`recoverRemoved`), but only for folders, and only the Explorer, the
  library and the Boards panel ask for it. `FileProvider` sets `isEnded` for good and calls back only when an earlier batch had
  arrived, so the usual first event is swallowed. `TextFileIOModel.setupWatch` runs only when the pipe changes. A recursive
  watcher of an open Explorer hides the problem, which makes it look random.
- **Fix:** Make recovery the normal behavior of every subscription, for files too, and send one `rescan` when the path is back
  (see MAIN2-2). Deliver the deletion also when it is the first batch.

### MAIN2-B2: A damaged or locked `config.json` stops Persephone from starting
- **Severity:** Medium   - **Status:** CONFIRMED (the store's behavior was reproduced with the installed `conf` 16)
- **Origin:** older; since EPIC-263 a failed window restoration also ends the app
- **Where:** `src/main/storage/e-store.ts:16-19`; `src/main/windows/window-geometry.ts:107-117`, `:151-168`;
  `src/main/windows/open-window.ts:74`, `:329`; "window restoration" in `src/main/app/main-services.ts`
- **Trigger -> result:** (a) `config.json` is not valid JSON (power loss, a disk fault, an edit by hand) or cannot be read at that
  moment. Every start shows an error box and exits. The user must find and delete the file. (b) The file is read-only,
  held by another program, or the disk is full. Moving a window blocks the main process for 1 second and then throws from a
  timer, which Electron shows as "A JavaScript error occurred in the main process".
- **Why it happens:** `new Store()` reads the file and throws on a syntax error, and each `get` reads it again. The first reader is the
  `OpenWindow` constructor, inside a required start row. `save()` runs in a `debounce` timer without a `catch`, and main has no
  `uncaughtException` handler. The file holds only window sizes, dialog folders and check times: nothing worth stopping for.
- **Fix:** Move it to `JsonFileStore` with `onSaveError: "warn"` (MAIN2-1). Smallest step: catch in `e-store.ts`, log, use defaults.

### MAIN2-B3: Excluding a folder in file search also skips folders whose name ends the same way
- **Severity:** Medium   - **Status:** CONFIRMED (the expression was run)   - **Origin:** older
- **Where:** `src/main/processes/search-worker.ts:115-117`
- **Trigger -> result:** Type `out` in the Exclude box. Files in `src/layout/` are not searched. `dist` skips `mydist/`, `test` skips
  `latest/`, `bin` skips `cabin/`. The result looks complete; nothing says that folders were left out.
- **Why it happens:** `matchFile` tests `relPath.includes(name + "/")`, a text search and not a path segment. The setting promises "any
  folder with that name". The walk already leaves out exact names through `matchDir`, so the test has no use.
- **Fix:** Delete the `dirNames.some(...)` part of `matchFile`.

### MAIN2-B4: The Git history is broken when the user has `log.showSignature` on
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced with Git 2.55 and a signed commit)   - **Origin:** older
- **Where:** `src/main/git/working-copy-log.ts:117`, `:151`
- **Trigger -> result:** A user who signs commits has `log.showSignature = true`. In the Git Tree, a signed commit has the hash
  `"No signature\n0445cb60..."` (or the text of gpg before it). Its line in the graph is not connected, its file list fails, and the
  commit message starts with the signature check.
- **Why it happens:** Git prints the check to stdout before the formatted record. The number of NUL fields stays right, so `parseLog`
  accepts it.
- **Fix:** Pass `-c log.showSignature=false` from one place in the runner. Let `parseLog` refuse a hash that is not one
  (`isGitObjectId` exists in `src/shared/git-object-id.ts`).

### MAIN2-B5: Git loses the user's SSH and credential program
- **Severity:** Medium   - **Status:** CONFIRMED in code; not run against a server   - **Origin:** older (EPIC-225)
- **Where:** `src/main/git/git-binary.ts:77-85` (filter at `:81`)
- **Trigger -> result:** The user has `GIT_SSH=...\plink.exe` or `GIT_SSH_COMMAND` in the environment, as is common with PuTTY keys. Fetch,
  pull and push work in a terminal and fail in Persephone with a permission error, because plain `ssh` is used.
- **Why it happens:** `childEnvironment` drops every `GIT_*` variable and `SSH_ASKPASS`, because simple-git refuses guarded ones. Dropping
  `GIT_DIR`, `GIT_INDEX_FILE` and the like is right. The variables that say how to connect are dropped with them.
- **Fix:** For working-copy Git keep a short named list (`GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_SSH_VARIANT`, `GIT_ASKPASS`, `SSH_ASKPASS`) and
  allow them with simple-git's `allowUnsafeSshCommand` and `allowUnsafeAskPass`. Catalog Git keeps today's filter.

### MAIN2-B6: A window recording is deleted when its last step fails
- **Severity:** Medium   - **Status:** CONFIRMED (code path)   - **Origin:** older
- **Where:** `src/renderer/api/window/window-recording.ts:252-263`; `src/main/media/recording-service.ts:92`, `:96-107`, `:31-39`
- **Trigger -> result:** The disk fills up in minute 29 of a recording. Nothing is said while it runs. On Stop the user gets "could not
  finish", and all 29 minutes are deleted. The same happens when Windows refuses the rename for a moment.
- **Why it happens:** One failed chunk makes `chunkWrites` and `writeChain` reject from then on. `finish()` answers every error with
  `cancel()`, which removes the partial file. The final `rename` is a plain one, without the retry of `renameWithRetry`.
- **Fix:** Use `renameWithRetry`. Stop the recording at the first failed chunk with a message. When finishing fails, keep the partial
  file under its final name if it has content, and tell the user where it is.

### MAIN2-B7: A network folder that goes away is not watched again, or slows the window
- **Severity:** Medium   - **Status:** PLAUSIBLE (which error code Windows gives, and how long the check blocks, were not tested)
- **Origin:** older
- **Where:** `src/main/os/path-watch-service.ts:628-638`; `src/renderer/api/path-watch.ts:91-137`
- **Trigger -> result:** The Explorer shows a folder on a share. The laptop sleeps or the VPN drops, then comes back. Case 1: the
  Explorer shows no changes any more until it is opened again. Case 2: while the share is away, the window stops for a moment
  every 5 seconds.
- **Why it happens:** The watcher fails and main looks at the folder. "Not found" gives `removed`, any other code gives `error`. For
  `error` every consumer stops for good. For `removed` the renderer polls with `statSync` on its own thread, up to every
  5 seconds without an end, and a synchronous check of an unreachable share waits for the network timeout.
- **Fix:** Recover from `error` too, and let main do the check asynchronously (MAIN2-2).

### MAIN2-B8: A window whose renderer crashed stays blank after "Show" or a plain start
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older; EPIC-263 fixed only launches that open something
- **Where:** `src/main/app/launch-dispatch.ts:16`; `src/main/windows/open-windows.ts:247-251`, `:455-483`
- **Trigger -> result:** The renderer crashes while the window is hidden in the tray. The user clicks the tray icon or starts
  Persephone again. A blank window appears. Only opening a file from outside loads it again.
- **Why it happens:** `reloadIfGone()` is called only by `whenNormalWindowReady()`. `showWindows`, `bringToFront` and `focus` only show.
- **Fix:** Call `reloadIfGone()` in the reveal (`OpenWindow.focus`) and in `showWindows` / `makeVisible`.

### MAIN2-B9: Setting the default browser never tells Windows and leaves a file named `$null`
- **Severity:** Low   - **Status:** CONFIRMED (the same command shape was run)   - **Origin:** older
- **Where:** `src/main/os/browser-registration-windows.ts:59-72`
- **Trigger -> result:** Register or unregister Persephone as a browser. The shell gets no change message, and a file `$null` with an
  error text appears in the current folder of the app.
- **Why it happens:** `execSync` runs the line through `cmd.exe`. There `2>$null` writes to a file of that name, and `cmd` and PowerShell
  remove the quotes around `shell32.dll`, so the C# code does not compile. `stdio: "ignore"` and `catch` hide it.
- **Fix:** `execFileSync` with `-EncodedCommand`, or call `SHChangeNotify` through `koffi`, which is already used in
  `virtual-desktop-manager.ts`. Remove the first statement: it does nothing.

### MAIN2-B10: A write to a clipboard watcher that just died can raise an error box in main
- **Severity:** Low   - **Status:** PLAUSIBLE (the unhandled `EPIPE` was reproduced with a killed child; the timing in the app was not)
- **Origin:** older
- **Where:** `src/main/processes/sidecar-process.ts:78-91`, `:224`
- **Trigger -> result:** The watcher process ends (task manager, crash) while main is busy or the computer sleeps. The next ping or
  clipboard question is written before Node has seen the exit. "A JavaScript error occurred in the main process" appears.
- **Why it happens:** The `try` around `stdin.write` does not catch the later `error` event, and `stdin` has no listener.
  `command-runner.ts` and `clip-service-windows.ts` have one.
- **Fix:** `proc.stdin.on("error", ...)` in `spawnAndAwaitReady`, with a log line.

## Refactorings

### MAIN2-1: Retire electron-store
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/storage/e-store.ts`; users `window-geometry.ts`, `dialog-folder-memory.ts`, `version-service.ts`,
  `src/main/board/published-boards-service.ts`
- **Problem:** Main has two kinds of small stores with different rules. Guardrail 15 names `JsonFileStore` for data files, and this one
  is the exception that nobody states. It causes MAIN2-B2, reads the file on every `get`, and blocks for a second on a locked file.
- **Refactor:** `AppStateStore` in `storage/`: one `JsonFileStore` with `onSaveError: "warn"`, values in memory, the same `get` / `set`.
  Read the old `config.json` once when the new file is missing. Remove the package.
- **Payoff:** One rule for all of main's files, one dependency less, MAIN2-B2 gone.
- **Risk / contracts:** Keep the creation on first use (`--profile`). Keep window sizes of boards through the import.

### MAIN2-2: Let the path-watch service own recovery
- **Priority:** P2   - **Effort:** M (together with MAIN-9)
- **Where:** `src/main/os/path-watch-service.ts`; `src/renderer/api/path-watch.ts:79-140`; the same `isEnded` /
  `hasReceivedBatch` guard in `file-watcher.ts` (twice), `library-service.ts`, `FileProvider.ts`, `FileTreeProvider.ts`
- **Problem:** Each consumer decides what an ended watch means, and five of them hand-write the same small state machine. Three ask for
  recovery, four do not, and nothing tells a new author which to choose.
- **Refactor:** The service keeps a subscription whose target is gone, checks the target asynchronously with a growing delay, opens the
  watcher again and sends `rescan`. `ended` stays for "revoked" and for a target that never existed. The guards and
  `recoverRemoved` go away. This is one more class in the split of MAIN-9 (`PathWatchRecovery`).
- **Payoff:** MAIN2-B1 and B7 disappear for all consumers. "What happens when a watched path goes away" has one answer.
- **Risk / contracts:** Board `watch` promises an `ended` batch, so keep that at the board boundary. Keep the rule "no wait between
  finding a watcher and registering".

### MAIN2-3: Say what the disposal phases mean now
- **Priority:** P3   - **Effort:** S
- **Where:** `src/main/app/main-services.ts:85`, `:483-494`
- **Problem:** `disposalPhase: "before-gate" | "quit"` describes the old quit gate. Since EPIC-263 all disposers start in one
  run, and the phase only gives the order, with "quit" rows reversed and two extra rows in the middle.
- **Refactor:** Put module services and board storage into the table as rows. Replace the phase by a `disposeFirst` flag.
- **Payoff:** The order of a quit can be read from the table.
- **Risk / contracts:** Keep the present order: path watch and private MCP first, then module services and board storage.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| MAIN-1, 2, 3, 6, 7 | done | Clean; no old path is left in use. |
| MAIN-4 | open | P3: five hand-written `spawn` calls of `persephone-snip`; the clipboard and dialog ones have no time limit. |
| MAIN-5 | open | Less urgent, P3: the wrong callers of MAIN-B23 are fixed, but the event sets are still chosen per call. |
| MAIN-8 | open | P3 now: the bugs are fixed and the file reads well in sections. |
| MAIN-9 | open | P2: `flushSubscription` (109 lines) can still overlap with itself, and empty batches are still sent. Do it with MAIN2-2. |
| MAIN-10 | open | P3: `core/utils.ts` is half paths, half launch parsing, and `core/` now imports from `app/`. |
| MAIN-11 | open | P3: `start()` right after `stop()` can join the start that is ending. `restartMneme` still goes around `restart()`. |

## Small items

- `native-dialog-tracker.ts`: `withNativeDialogSync` has no caller, and nothing adds to `messageBoxControllers`. Remove both.
- `open-window.ts:31`: `customSession` is never used.
- `open-window.ts:145-165` repeats `window-zoom-service.ts`; call `zoom()` and `resetZoom()`.
- `open-window.ts:183` logs every address the window navigates to; an address can hold a token.
- `src/ipc/contracts/window.ts:32`: the `setCanQuit` endpoint has no caller in the renderer, and it goes around `WindowClose`. Remove it.
- `renderer-window.ts:37-39`: the promise of `loadURL` / `loadFile` is not handled; a failed load logs an unhandled rejection.
- `endpoint-registry.ts:58-61`: a reply to a closed window throws again inside the `catch` (still open from the first round).
- `git-binary.ts:135-143`: a failed probe of the system Git (5 seconds at a busy start) is still kept until a restart.
- `working-copy-status.ts`, `detectRepo`: a repository that Git refuses because of its owner (`safe.directory`) looks like "no
  repository". Common on network drives and WSL folders. One line with Git's text would help.
- `fileIconCache.ts` keeps one icon per extension, so all `.exe` and `.lnk` files show the icon of the first one.
- `version-service.ts:12-15`, `:169-176`: a re-export and a wrapper object that only repeat functions.
- `worker-host.ts` and `search-service.ts`: bodies still have the indentation of their old wrapper functions.
- `windows-env.ts:2` and `command-runner.ts:20-21` have comments cut by removed task ids; `killAllCommands` names `will-quit`.
- `doc/architecture/key-files/main-process.md`: the row "Cross-window page move" names `page-tab-transfer.ts` but not
  `PageTransfer.ts`, the owner of the renderer half.
