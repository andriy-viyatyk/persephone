# 02 Board platform across processes (second round)

Reviewed at `a1e2d0b09`. First-round report: [02-board-platform.md](../code-review-2026-12-21/02-board-platform.md).

## Summary

**Verdict: Good. Clearly better than the first round (Mixed, leaning Good).** No High bug found. I found no way for a
board to get, or keep after a reload, rename, update or folder replacement, a permission the user did not accept.

What is good:

- **Trust.** `BoardTrustService` changes, saves and publishes in one queue. A record belongs to a board identity, an
  unreadable manifest gives no permission and loses nothing, and `recheckBoardAt` runs before a board file is served and
  before a service, program, terminal or site script starts.
- **The end of a service process has one owner.** `ModuleServiceProcess.scope` replaced the three teardown lists, and the
  table on it says who registers what. The end codes are derived in one place (`serviceEnd`).
- **`CapabilityInvocation`** made the router readable: three short dispatch methods, one guard, no dead branches left.
- **Reload** ends frames, frame registrations, `board://` counts and pipes of the old document, and keeps the page owners.
- The shared primitives (`service-channel`, `pending-requests`, `wire-error`, `write-session-lifecycle`, `resource-scope`)
  still hold under a full read.

The 3 biggest problems:

1. **The terminal has no flow control while its page is away or is attaching** (PLAT2-B1, B2). A reload during heavy output
   can end the shell, and on a fast pty it can end every terminal.
2. **A link handler stays bound to a tab that no longer shows the board** (PLAT2-B3). Every later link of that board
   shows the wrong tab and then times out.
3. **Older, smaller gaps in lifetimes around the service lease and the capture sources** (PLAT2-B6, B7), where one kind of
   consumer is not told that its source ended. PLAT-4 (capture profile) is still the right cure for the second.

## Coverage

**Read in full:** `src/main/board-host/` with all of `rpc/`, `src/main/capability/`, `capability-resume/`,
`src/main/module-service/`, `src/main/terminal/`; `src/main/board/` except the files below; `src/main/ipc/`
(`main-channel-table`, `channel-delivery`, `renderer-rpc`, `webcontents-lifetime`), `core/resource-scope.ts`,
`processes/command-runner.ts`; `src/main/media/audio-service.ts`, `audio-capture-state.ts`, `media-grants.ts`,
`one-shot-frame-grant.ts`, `global-mute-service.ts`; `src/terminal-host/`, `src/module-service-host/`,
`src/node-script-host/`; `src/ipc/renderer-rpc.ts`, `provider-wire.ts`, `capability-bus-channels.ts`,
`module-service-channels.ts` and the board, capability, audio, voice, module-service, pipe and runner handlers; the shared
protocol primitives, `board-grant`, `board-permissions`, `board-root`, `board-stable-identity`; `src/renderer/audio/`
except the inner math of `DtlnEngine`; `src/renderer/api/capabilities/`, `module-service/`, `speech/`, `translation/`,
`terminal*.ts`, `renderer-rpc.ts`; `src/renderer/ui/voice-typing/`.

**Skimmed:** `published-boards-service.ts`, `board-shortcut*.ts`, `board-window-identity.ts`, `src/ipc/board-bridge/`
(`ui-catalog`, `boot`, `port-protocol`, `frame-protocol`), `src/ipc/contracts/boards.ts`, and, only for traces:
`BoardFrameSession.ts`, `board-lifecycle.ts`, `board-page-router.ts`, `request-board-trust.ts`, `BrowserSessionService.ts`.

**Not opened:** the other files of `src/ipc/contracts/`, `capability-contract.ts` (normalization part),
`recording-service.ts`, `page-capture.ts`, `video-stream-server.ts`, the page-move code.

No build, test or running app was used. Two facts were measured with small node scripts: the parse speed and the buffer limit
of `@xterm/headless`, and `fs.promises.realpath` on a junction.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| PLAT-B3, B15 | holds | `reapHostFrames` on `did-navigate`; the connection detaches resumable channels and the router watches no window for a board page. |
| PLAT-B7 | holds | Children that cannot be read are left out; an error of the asked folder stays an error. |
| PLAT-B8 | holds | The host process is used until its `exit`. One leftover: `ensureHost` forks before it looks at `disposed` (Small items). |
| PLAT-B10, B11 | holds | The renderer can only select stored paths. `permissionKey` compares meaning, not key order. |
| PLAT-B16 | holds for its case | The pump waits for a running flush and notices the end of the shell. The attach path of the same pump has another gap (PLAT2-B1). |
| PLAT-B19 | holds | One sender per lease. Nothing takes a new lease after a service restart, so a watch can stay silent (PLAT2-B6, older). |
| US-2509 | holds | Rename, replaced folder and broken manifest are closed. Two follow-ups are in the backlog (data keyed by path; folder replaced while the dialog is open). `recheckBoardAt` added one small cost (PLAT2-B9). |

PLAT-B1, B4, B5, B6, B9, B12, B13, B14, B17 and B18 hold. PLAT-B2 (page move) belongs to the pages area and was not checked.

## Bugs

### PLAT2-B1: Heavy output while a terminal re-attaches ends the shell
- **Severity:** Medium   - **Status:** CONFIRMED in code, not run live   - **Origin:** older
- **Where:** `src/terminal-host/session-output.ts:103-109` (`push`), `src/terminal-host/session.ts:121-138` (`attach`)
- **Trigger -> result:** A build or a `cat` of a large file prints fast in the Terminal board. The window reloads (a language
  change) or the tab moves to another window -> if more than 1 MiB arrives while the board attaches again, the session
  closes with `channel-backpressure` and the running command is killed. Resuming exists to prevent exactly this.
- **Why it happens:** `attach` binds the pump with `hold = true` and then waits for `mirror.snapshot()` and `sendScreen()`.
  While `holding`, `push` appends to `pending` and returns before the line that pauses the pty. When `pending` passes
  `MAX_PENDING_BYTES`, `overflow()` calls `onFatal`, which is `end()`, which kills the pty. The snapshot waits until the mirror
  has parsed everything queued before it, so output that ran ahead during the reload makes the wait longer. Measured:
  50-80 ms to serialize a full scrollback, and a parse speed of 7 MB/s for short lines (44 MB/s for long ones).
- **Fix:** Pause the pty when the pump is bound with `hold`; the flush after `sendScreen` already resumes it. See PLAT2-1.

### PLAT2-B2: A flooding detached terminal can crash the terminal host, and with it every terminal
- **Severity:** Medium   - **Status:** PLAUSIBLE: the throw and the missing guard are confirmed; that a pty outruns the
  parser long enough was not measured (likely on Linux, unlikely through ConPTY)   - **Origin:** older
- **Where:** `src/terminal-host/screen-mirror.ts:22`, `src/terminal-host/session.ts:160-162`, `session-output.ts:86-94`
- **Trigger -> result:** A command such as `yes` runs while the page is away (reload, move, or a busy board behind another
  editor) -> the mirror's queue passes 50 million characters, `write` throws, and the utility process exits. All local
  terminals of all windows close with "Terminal host exited".
- **Why it happens:** `unbind()` resumes the pty and nothing limits it afterwards: "Never awaited: the output pump does not
  depend on the parse". xterm refuses more than 50,000,000 queued characters with "write data discarded, use flow control"
  (reproduced with the installed package). The exception leaves node-pty's data event, and the host has no handler.
- **Fix:** Count unparsed characters through the `write` callback, and pause the pty above a limit. See PLAT2-1.

### PLAT2-B3: Links of a board go to a tab that no longer shows the board
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older (2026-09-28)
- **Where:** `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts:122-139` (`dispatch`), `:235-254` (`onFrame`, `drain`)
- **Trigger -> result:** Click a link that a board handles. Then open another file in that tab from the Explorer, or update
  the board and choose "Close board & continue", which leaves the tab open and empty. Click another link of the board ->
  Persephone brings the old tab forward and the open fails with a timeout after about 10 s. This repeats until that tab
  is closed. If the tab now shows a different board, that board receives the request and its payload.
- **Why it happens:** A reservation is kept in `reservationsByRoot` until `page.disposed`, which only `PageModel.dispose()`
  sends. An editor change or `page.detach(editor)` does not end it. `dispatch` uses a found reservation without asking
  whether its page still hosts the board; only the path without a reservation asks `findPagesByBoardRoot`. `drain` takes the
  frame by page id and never compares `frame.boardRoot`, although the frame carries it.
- **Fix:** Use a bound reservation only while `findPagesByBoardRoot(root)` still contains its page, otherwise drop it and
  choose again. In `drain`, require the frame's root to equal the reservation's root. See PLAT2-2.

### PLAT2-B4: Two pages of one board that start together can lose each other's source grants
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/main/board/board-file-access.ts:228-248` (`recordSourceReads`); same shape in `:120-131` (`recordPickedPaths`)
- **Trigger -> result:** Two pages of the same board with different source files load at the same time (two tabs side by side
  after a restart) -> one of them cannot read the neighbour files it was given (next / previous), or `rememberFile` says
  "Only a file picked or delivered as a source". The page's own document still opens, through the hosted-document rule.
- **Why it happens:** Both calls read `deliveredSources.get(key) ?? new Set()` before the first grant exists, then await
  `realpath` and `stat` for each path, and each stores its own set at the end. The later one replaces the earlier one.
- **Fix:** Put the set into the map before the first `await`, or collect the results and merge them in one step at the end.

### PLAT2-B5: Remembered files and folders do not work for a board behind a junction or a mapped drive
- **Severity:** Low   - **Status:** CONFIRMED in code; `realpath` checked on a junction   - **Origin:** older
- **Where:** `src/main/board/board-file-access.ts:158-168` (`resolve`), `:186-193`, against `:220-226` (`isRemembered`)
- **Trigger -> result:** The board folder is reached through a junction, a `subst` drive or a mapped network drive. The user
  accepts "remember this folder". After a restart the board is denied that folder, and `rememberFolder` answers `true`
  without asking, so neither the board nor the user can repair it.
- **Why it happens:** The grant is stored on the record of the board root as the user knows it. `resolve` looks it up with
  `realpath(boardRoot)`, which matches no record. `isRemembered` looks it up with the original root and finds it.
- **Fix:** Look the grants up by the root the caller passed, and use the real path only to compare files.

### PLAT2-B6: After a board service restarts, an open document from it no longer notices changes
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/module-service/module-service.ts:273-308` (`loseLease`), `:445-454` (replay)
- **Trigger -> result:** A text file from a provider such as SFTP is open and its service crashes or is restarted -> changes
  on the server are not reported in the tab until something else reads through the same board.
- **Why it happens:** `loseLease` keeps the watch intents, and the replay sends them when a lease attaches. Only a request
  takes a new lease. The Explorer is safe, because `ExplorerProviderRecovery` lists again when the status is `running`; an
  open document has no such step (`ProxyProvider.watch`, `src/renderer/content/providers/ProxyProvider.ts:192-204`).
- **Fix:** When the board's status becomes `running` and there are watch intents without a lease, call `acquire()`.

### PLAT2-B7: A raw microphone capture never ends when the device is unplugged
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/audio/dsp/PcmAudioCapture.ts:89-100`, `src/renderer/audio/CaptureSourcePool.ts:146-155`
- **Trigger -> result:** A board captures with `processing: "raw"` and the microphone is unplugged -> the channel stays open
  without an error, and the capture indicator stays on. The other modes close with "Microphone disconnected".
- **Why it happens:** The `ended` listener is added only when `cleaning` or `reopenStream` is set, and a raw source has neither.
  The device-change handler skips raw sources too, and only full sources get `watchFullMicrophoneTrack`.
- **Fix:** Watch the end of the track for every source in the pool. PLAT-4 would make this one line of a profile.

### PLAT2-B8: Dictation stops without a word when the microphone is lost
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/speech/voice-typing/VoiceTypingSession.ts:137-144` and `:263`
- **Trigger -> result:** The headset disconnects during dictation and no other microphone opens within the retries -> the
  overlay disappears, no message is shown, and with a provider that is not live the whole recording is discarded.
- **Why it happens:** `onFailed` calls `cancel("capture-failed")`, and `cancel` reports an error only for `"too-long"`.
- **Fix:** Report the failure, and prefer `stop()` when audio was already recorded, so that it is still transcribed.

### PLAT2-B9: One slow service stop holds up every other board
- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** new since 2026-12-21 (US-2509)
- **Where:** `src/main/board/board-trust-service.ts:248-262` (`recheckBoardAt`), callers `board-protocol-service.ts:296` and
  `src/main/board-host/rpc/events.ts:52-55`
- **Trigger -> result:** Disable a bundled board, or change a manifest, so that a service stops which needs its full 2 s grace ->
  for that time no other board can load a file, start a program, or pass input to a running one.
- **Why it happens:** `recheckBoardAt` waits for `queue.drain()`. The trust queue runs `publish`, which awaits the supervisor,
  which awaits every process stop. The wait is needed only until the supervisor and the registry hold the new snapshot.
- **Fix:** Let `applyBoardServiceTrustSnapshot` tell when the snapshot is applied, separately from when the stops are
  done, and let the recheck wait for the first. `setTrust` can keep waiting for both.

## Refactorings

### PLAT2-1: One place that decides whether the pty may run
- **Priority:** P1   - **Effort:** S   - **Where:** `src/terminal-host/session-output.ts`, `session.ts`, `screen-mirror.ts`
- **Problem:** The pump answers "may the pty run?" from `holding`, `consumerPaused`, `waitingForWritable`, `processGone`,
  `exitWatch`, `running` and the channel, in five methods. Each method pauses or resumes for its own reason. PLAT-B16,
  PLAT2-B1 and PLAT2-B2 are three cases that one of them forgot.
- **Refactor:** A small `PtyFlow` with a set of hold reasons (`consumer`, `channel`, `attach`, `mirror`). The pty is paused while the
  set is not empty, and never after the process ended. The pump and the mirror only add and remove their own reason.
- **Payoff:** Fixes B1 and B2, and a new reason cannot be undone by another method's `resume()`.
- **Risk / contracts:** Keep the resume of a paused pty after the process ended (node-pty drops held output). The output order
  around attach must not change: screen first, then held output, then exit.

### PLAT2-2: The page of a link handler is looked up, not remembered
- **Priority:** P1   - **Effort:** S   - **Where:** `src/renderer/api/capabilities/BoardCapabilityDispatcher.ts`
- **Problem:** "Which page shows this board" is stored in the reservation maps and also answered by
  `boardPageRouter.findPagesByBoardRoot`. The stored answer goes stale (PLAT2-B3). `cancel` also removes a route without
  settling its promise, so each timed-out open leaves a handler in the RPC server that never finishes.
- **Refactor:** `reservationsByRoot` holds only an opening in progress. A bound queue belongs to the page and is found through
  the router. A route is settled in one method that `finishRoute`, `closePage`, `failFrame` and `cancel` share.
- **Payoff:** Removes the stale state, and one of the four ways a route can end no longer forgets a step.
- **Risk / contracts:** Two links clicked quickly must still share one new page. `alwaysOpensNewPage` stays outside the lookup.

### PLAT2-3: Put the board host's composition into `board-host/` (replaces PLAT-5)
- **Priority:** P2   - **Effort:** S   - **Where:** `src/main/board/board-bridge.ts`, `src/main/board-host/BoardHostService.ts`
- **Problem:** EPIC-268 moved `board-bridge.ts` into `main/board/`, but it composes only `board-host/` classes, so the two folders
  import each other. `disposeBoardPort` still passes through four functions of the same name, and eight of the twelve
  methods of `BoardHostService` only forward.
- **Refactor:** Move the wiring and `createBoardPort` into `BoardHostService` and delete `board-bridge.ts`. `releaseHostDocument`
  becomes a method there, next to `mount`.
- **Payoff:** One file answers what happens when a board frame opens, reloads or closes.
- **Risk / contracts:** Start and disposal order in `main-services.ts`. IPC names do not change.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| PLAT-1, 2, 11 | done | All three landed in the proposed shape. |
| PLAT-3 | open, smaller | `TerminalBackend`, `AudioBackend` and the backend registry are still pure hops. The adapter with two directions is the one worth splitting. P3. |
| PLAT-4 | open, still worth it | Its three bugs are fixed, but the `quality` / `raw` conditions are still spread over the pool, and PLAT2-B7 comes from that. P2. |
| PLAT-5 | open | See PLAT2-3. |
| PLAT-6 | open | 564 lines of free functions over a struct. PLAT2-B6 would have an obvious home in a lease class. P2. |
| PLAT-7 | open | The capture options are still typed three times. Do it with PLAT-4. P3. |
| PLAT-8 | open | The method is still 118 lines, but its reactions are clearer now that the stop has one owner. P3. |
| PLAT-9 | open | Three files are still called "capability client", and "bus" is still in the name. P3, cheap. |
| PLAT-10 | open | P3. |

## Small items

- `terminal-service.ts:157-186`: `ensureHost` forks a new host before it checks `disposed`, so a late call during quit starts one.
- `board-shim/execute-api.ts:17`: the job id is still a frame counter plus the time, and `command-runner.ts` keys the jobs of all
  boards by it. Two boards that start their first job in the same millisecond collide. Use `crypto.randomUUID()`.
- `board-trust-service.ts:344`: when a manifest becomes unreadable, services and capability channels of the board end, but file
  watches and browser sessions stay, because the root is not named to the access-change listeners.
- `CaptureSourcePool.ts:113`: every failure to open a source is still reported as `permission-denied`, also a missing device.
- `rpc/errors.ts:16-22`: the `ENOENT` -> `not-found` branch is still unreachable; `readFile` answers `ENOENT`, `trashFile` `not-found`.
- `rpc/context.ts:14-19`: `ownerWindow` still falls back to any window, so a dialog of a dying host can appear elsewhere.
- Unused: `ServiceTrustDirectory.entryByKey` and `providerKeyForRoot`, `ServiceChannelWireMessage`, `ServiceChannelMainMessage`,
  `ModuleServicePortTransferMetadata`, `BoardPortTransferMetadata`, `BoardDialogXhrResult`, the re-export `isValidTreePath`, and
  `manifestChanged` / `manifestUses` on `TrustedBoardGrant`.
- `ipc/main/capability-handlers.ts:45-72`: the same "Permission denied" answer is still written five times.
- Cut-off comments: `board-protocol-service.ts:108-111` and `:197-201`, `command-runner.ts:19-22`, `module-service-channels.ts:5-6`.
- Known and still open in the backlog, not counted here: board data keyed by the folder path, a folder replaced during the
  trust dialog, capability calls aborted by a cancelled quit, nested call deadlines.
