# EPIC-264: Services and board platform

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Second half of roadmap item 2.5 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). The end of a board service process and
the guard around a capability call each get one owner (PLAT-1, PLAT-2). The open board-platform and main-service bugs are fixed in the owner
they belong to. The first half was [EPIC-263](EPIC-263.md). Findings: [01-main-services.md](../reviews/code-review-2026-12-21/01-main-services.md),
[02-board-platform.md](../reviews/code-review-2026-12-21/02-board-platform.md), [04-renderer-core.md](../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goals

- A service process ends in one place, once, whatever ended it, and never outlives the app.
- Every capability call passes the same guard, and no check gets weaker.
- A reload of a window ends its old board frames and keeps what belongs to the page.
- No grant is lost, kept or widened without the user knowing.
- One bad file, entry, stream or late answer does not break the rest.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2501](../tasks/US-2501-service-process-end/README.md) | One owner for the end of a service process | PLAT-1, PLAT-B8 | Done |
| [US-2502](../tasks/US-2502-capability-invocation/README.md) | `CapabilityInvocation`: one guard for every capability call | PLAT-2, PLAT-B6 | Done |
| [US-2503](../tasks/US-2503-board-frames-on-reload/README.md) | A window reload ends its old board frames | PLAT-B3, B15 | Done |
| [US-2504](../tasks/US-2504-board-data-and-output/README.md) | Board files, storage, log, terminal output and provider calls | PLAT-B5, B7, B16, B17, B18, B19 | Done |
| [US-2505](../tasks/US-2505-board-permission-change/README.md) | A permission change keeps what the user accepted | PLAT-B10, B11 | Done |
| [US-2506](../tasks/US-2506-clipboard-history-privacy/README.md) | Clipboard history stores only what it was told about | MAIN-B16, B17 | Done |
| [US-2507](../tasks/US-2507-video-server-and-cut-streams/README.md) | Video server lifetime and cut-off responses | MAIN-B12, B14, B15, CORE-B12 | Done |
| [US-2508](../tasks/US-2508-search-watch-tor/README.md) | Search over unreadable files, `.asar` changes, Tor port | MAIN-B5, B24, B6 | Done |
| [US-2510](../tasks/US-2510-board-vars-reserved-names/README.md) | Board variables with names that every object has | found in US-2504 | Done |

Order: US-2501, US-2502, then US-2503. The others are independent, except that US-2504 and US-2503 both read `board-host/`.

PLAT-B4, B12 and B13 were fixed in commit `19e84ece`; only their status in the review is corrected here.

## Design (binding for the task plans)

### End of a service process (US-2501)

- The generic part of `BoardScope` becomes `ResourceScope` (`src/main/resource-scope.ts`). `BoardScope` keeps its table and extends it.
- `ModuleServiceProcess` owns one scope. Whoever creates something for a process registers its end there when it is created or first used: board
  settings requests and subscription, private MCP endpoints, storage requests, service requests, capability calls in both directions, channels,
  leases. The end gets a reason, from which the wire code and the lease reason are derived (`STOP_REASON_CODE`, `STOP_REASON_LEASE_REASON`).
- One method ends a process. `stopRecord`, `handleUnexpectedExit`, `forceKillAllSync` **and the failed start** (today it cleans nothing) call it and
  keep only what differs: graceful wait, restart budget, kill now. It runs once per process; a second end is a no-op.
- What waits for a start and has no process yet (callers of `start()`, queued capability calls) belongs to the record, not to the process, and still
  gets today's codes.
- Boards see the same codes as today (`untrusted`, `service-exited`, `quit` and the mapped capability codes). Channels are told before the record lets
  go of a live process.
- **Exited is a fact, not a guess from `pid`.** The pid is undefined before the spawn as well as after the exit. The process tracks its exit itself. A
  process that must end before it has spawned is killed as soon as it can be. Every process that has not exited stays known to the supervisor, also
  while it stops, so the kill at quit reaches it. Quit uses the existing `mainDisposers()` row and `forceKillAllSync()`; no new quit path.
- The terminal host has the same pid assumption (PLAT-B8): the host process in `this.process` is used until its `exit`. The other users of
  `utilityProcess.fork` are checked for it.

### Capability invocation (US-2502)

- `src/main/capability-invocation.ts`, class `CapabilityInvocation`: the one `AbortController`, deadline, handler slot, owner watch, re-authorization
  on a registry change, tracking for nested calls, `race(promise)` and `dispose()`. The router keeps resolution, authorization and three short
  dispatch methods.
- **Nothing gets weaker.** The task document has a table with every branch of `createInvocationContext`, `invoke`, `invokeOpen` and `invokeChannel`
  before and after: check, order, error code, cleanup. Differences between the three paths that exist today (slots, `deadlineMs`, payload size of
  platform-to-platform opens, error mapping) stay and become named options. A branch is deleted only with the proof that it is dead.
- PLAT-B6: the list of method kinds is exported once from `capability-contract.ts`, and the service host checks against it.

### Board frames on reload (US-2503)

- `BoardBridgeConnections` ends the connections of a host at `did-navigate` and does not release the owners. A crash and a closed window release both,
  as today. A busy board keeps its jobs; a board that is not busy loses them, as when its frame closes. A board that is being moved keeps its owner.
- Browser sessions that belong to a frame end with the frame through its scope. Each other owner watch without `did-navigate` is checked and named.
- PLAT-B15: the lifetime of a board page's call belongs to its connection, which detaches a resumable channel. The router watches no window for it.

### Data and output (US-2504)

- `listFolder`: a child that cannot be resolved or is gone is left out; an error of the asked folder itself stays an error. The permission check of
  each child stays.
- `storage`: only own keys are read. Existing files stay readable, and a stored key such as `constructor` or `__proto__` is not lost.
- `board-log`: a missing file is an empty log; a failed write forgets the cached size.
- Terminal output: a flush that runs is waited for, so the exit message always comes after the output. A consumer that never reads must not keep a
  dead session for ever.
- Provider subscriptions: a subscribe message is sent by one path per lease. A status subscription still never starts a service.
- Translation keeps the provider's error code.

### Permission change (US-2505)

- Remembered files and folders were accepted one by one for this board. They stay when the user accepts a permission change of a board that is trusted
  at that moment, and the change dialog says so (one line, only when there are some). They end when trust ends, as today. Nothing is carried over from
  a board that was not trusted, and no permission is added.
- Two permission sets are the same when every flag, the service switch and the browser sessions are the same, whatever the order of the keys. A
  missing flag in a stored grant counts as "not granted".

### Clipboard history (US-2506)

- Content is stored only when the clipboard still holds what the event described: compared by the clipboard sequence number after the read. In
  doubt nothing is stored; the newer change has its own event.
- The comparison must not lose ordinary copies of programs that render the clipboard late. This is checked by experiment before the plan is final.
- "No answer" is measured from the last answer, not from the last question. A pause of the whole computer is not a missing answer.

### Video and streams (US-2507)

- One start of the server at a time; the port, server and timer are set only when it listens. A failed start leaves nothing behind.
- A session ends with its page, or with the window document that made it. No idle timer.
- When the player drops a request, the request to the source ends too, also before it has answered and during a redirect.
- `node-fetch`: when the source of a decompressed body ends too early, the body fails; when the reader cancels, the source is closed.

### Search, watching, Tor (US-2508)

- A file that cannot be read is skipped and counted, and the search result says how many (one message).
- `path-watch-service`: checking a target and computing a key are two functions. The refusal of `.asar` targets stays.
- Tor: the port of the setting must be the port Tor listens on, also with a drop-in replacement of `tor.exe` that reads only the `torrc` given with
  `-f`. So a command-line argument alone (the review's proposal) is not enough: the SOCKS line of `torrc` follows the setting, and everything else
  the user wrote in that file stays. A Tor that already runs keeps its port, and pages use that port until it stops.

## Decisions

- D8: Opus and Sonnet agents. No other decision of the review touches this epic.

## Left out

- PLAT-3 to PLAT-11, MAIN-3 to MAIN-5 and MAIN-8 to MAIN-11 (backlog or later phases), MAIN-B2 to B4 (item 2.6), automation sessions (2.7), US-2494.

## Changes to the design during planning and review

- **Process end.** An own exit and a failed start use a fourth end reason, `exited`. The scope holds only what belongs to the process; callers and
  channels that wait for a start belong to the record and keep waiting over a failed attempt. `kill()` before the spawn does nothing on Electron,
  so `killWhenSpawned` (`utility-process-kill.ts`) kills on `spawn`; it also fixes `executeNode(...).kill()` right after the start.
- **Capability invocation.** One controller for `open` too: abort links run from parent to child only. The guard table is in the task document,
  before and after, row by row.
- **Reload.** The window had to forget less: the restore asks main whether a board is busy (`isBoardOwnerBusy`), which also replaces the special
  case for a page move. Frame registrations, `board://` reference counts and pipe owners of the old document end with it.
- **Terminal output.** Waiting for the flush was not enough: node-pty drops what a paused terminal still holds when the shell has ended. The output
  pump notices the end of the shell and resumes it. A consumer that takes nothing for 10 seconds after the end loses the rest.
- **Permission change.** A trust record is keyed by its path only. Main therefore keeps exactly the remembered paths that the accepted dialog
  showed; the window can select stored paths but never add one.
- **Clipboard.** Content is stored only when the watcher confirms, after the read, that the clipboard still has the number of the event. Late
  rendering does not change that number on Windows 11 (measured). Copied file lists come with the event and are still stored.
- **Search.** Folders that cannot be listed are counted too; a searched folder that cannot be read fails the search.
- **Path watching** reads disk facts through `original-fs`: Electron's `fs` treats an `.asar` file as a folder and keeps it open.

## Behavior changes for the user

- A reload of the window (for example a language change) ends commands and watches of boards that are not busy. A busy board stays busy.
- Accepting a permission change keeps the remembered files and folders of the board; the dialog says how many, its tooltip lists them.
- A search says how many files or folders it could not read, and no longer stops at the first one.
- The Tor port setting is written to the `SocksPort` line of `tor/torrc` when Tor starts. A running Tor keeps its port.
- A video that is paused for more than 30 minutes can be continued. The address given to an external player ends with the page or the window.
- A copy that is replaced before Persephone has read it is not in the clipboard history.

## Notes

### 2026-12-23

- Epic created. The code of the findings was read at commit `219736740`; all were present.
- Tests: the user's rule for this review run (2026-12-22) replaces "agents never run the UI suite": an agent runs only the tests that a task
  created or rewrote, once before and once after the fix, never an area.
- All plans and the whole code diff were reviewed against the source. MAIN-B16 (plausible in the review) was reproduced: a copy marked "do not
  store" reached the history on the old code.
- PLAT-B15 is a race: its test passes on the old code too and is a guard.
- Last run: 49 of the 51 new and rewritten tests passed on the production build in one run. The two that write the clipboard passed on the dev
  build and were not repeated, to leave the user's clipboard alone.
- `/review` found one Low point (a `torrc` with two `SocksPort` lines failed the start); fixed.

## Known limits

- A busy board on a page that does not come back after a reload (a private page, a board window) keeps its commands until the window closes.
- A capability call into a service gets the time limit of its own method; it is not cut to the time its parent call has left.
- A zstd response whose transfer is complete but whose data is short ends without an error.
- Tor pages wait on the configured port before Tor is up. Another program on that port gets their requests ([backlog](../tasks/backlog.md)).
- Not tested: a service stopped between its fork and its spawn, the kill at quit of a service that is still stopping, a window reload in the middle
  of a page move, sleep and resume with the clipboard panel open, the terminal fix on Linux, a real Tor.
