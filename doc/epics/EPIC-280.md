# EPIC-280: Terminal, capture, file watching (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.7 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): PLAT2-1 with PLAT2-B1, B2 and B4 to B9
([02-board-platform.md](../reviews/code-review-2026-12-24/02-board-platform.md)), MAIN2-1 and MAIN2-2 with MAIN2-B1, B2 and B7 to B10
([01-main-services.md](../reviews/code-review-2026-12-24/01-main-services.md)), and BRD-B16 to B20
([13-bundled-boards.md](../reviews/code-review-2026-12-24/13-bundled-boards.md)).

**The rule of this epic:** something that runs for a long time (a shell, a watch, a capture, a lease) has one owner that knows why it is paused or
interrupted, brings it back by itself, and says so when it cannot.

## Goals

- A terminal survives any amount of output, also while its page is away or attaching, and never takes the other terminals down.
- Shell integration is invisible to the user: prompt, profile, `$?`, `$LASTEXITCODE`, `$Error`, history and key bindings are as without it.
- A damaged or locked file of window sizes and check times never stops Persephone from starting, and nothing in it is lost.
- A watched file, folder or repository is watched again when it comes back, for every consumer, without a check on a window's or main's thread.
- A lost microphone is always reported, and what was dictated until then is kept.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2601](../tasks/US-2601-pty-flow/README.md) | One place that decides whether the pty may run | PLAT2-1, PLAT2-B1, B2 | Done |
| US-2602 | [Shell integration leaves the user's shell alone](../tasks/US-2602-shell-integration/README.md) | BRD-B16, B17 | Done |
| [US-2603](../tasks/US-2603-terminal-board/README.md) | Terminal board: links, order of the exit message, `run` after a resume | BRD-B18, B19, B20 | Done |
| US-2604 | [Window sizes and check times move to the durable store](../tasks/US-2604-app-state-store/README.md) | MAIN2-1, MAIN2-B2 | Done |
| US-2605 | [The path-watch service owns recovery](../tasks/US-2605-path-watch-recovery/README.md) | MAIN2-2, MAIN2-B1, B7 | Done |
| [US-2606](../tasks/US-2606-main-small-fixes/README.md) | Crashed windows, browser registration, sidecar input; small items of main | MAIN2-B8, B9, B10 | Done |
| [US-2607](../tasks/US-2607-lost-microphone/README.md) | A lost microphone is reported | PLAT2-B7, B8 | Done |
| [US-2608](../tasks/US-2608-board-access-leases/README.md) | Board access and service leases; small items of the board platform | PLAT2-B4, B5, B6, B9 | Done |

## Whose terminal host is it

The terminal host is a utility process that each running Persephone forks for itself (`TerminalService.ensureHost`, `utilityProcess.fork`). It has no pipe
name, port or shared folder: main talks to it over the parent port, and each session over a transferred `MessagePort`. It ends with its own app
(`shutdown`, then a kill of that child). So the installed app, the dev app (`--profile=dev`) and the test app each have their own host and their own shells,
and nothing in this epic can reach the user's terminals. Checks stop only processes that they started, by process id.

## Design (binding for the tasks)

### US-2601: `PtyFlow`

- `src/terminal-host/pty-flow.ts`: a set of hold reasons (`consumer`, `channel`, `attach`, `mirror`). The pty is paused while the set is not empty, and never after
  the process ended (the exit watch moves here; node-pty drops held output). The pump and the mirror only add and remove their own reason; nobody else
  calls `pause()` or `resume()` on the pty.
- `ScreenMirror` counts the characters that are not parsed yet through the `write` callback, with a high and a low limit as named constants, and holds `mirror`.
  This works detached and attached. The newest output is what the mirror keeps.
- The attach holds from the moment the new channel is bound until the screen was sent. Order stays: screen, held output, exit.
- A session that still fails ends alone: an exception in one session's data handler must not end the host.

### US-2602: shell integration

- PowerShell: no script file on the command line and no change of the execution policy. The shell loads its profiles itself (no `-NoProfile`), then runs the integration text
  through `-NoExit -Command` (readable, not `-EncodedCommand`, which security tools warn about). Under a restricted policy the shell is as it is without Persephone, plus the markers.
- `$?`, `$LASTEXITCODE` and `$Error` are the user's when the previous prompt runs and at the next command. The status of `D` stays right: a native command's own code, else 0
  or 1; an old `$LASTEXITCODE` is not reported for a later cmdlet that failed.
- The marker `C` must not replace the user's own handler of Enter.
- Bash: the user's `PROMPT_COMMAND` (string or array) sees `$?` of the command.

### US-2603: the Terminal board

- Every text of the board goes through one queue, so nothing overtakes output.
- The screen mirror knows the last shell-integration marker and appends it to the replayed screen, so the board's own marker handler sets it at the cursor. `run` keeps its rule.
- OSC 8 links go through `activateLink`, with the real target as hover text.
- Small items: Restart keeps the place in the list and the start folder; the unused messages and the unused serialize addon go; a theme accent that is no
  six-digit color.

### US-2604: `AppStateStore`

- `src/main/storage/app-state-store.ts`: one `JsonFileStore` (`appState.json` in the data folder), values in memory, asynchronous saves with `onSaveError: "warn"`, the same
  `get` / `set`. A failed save never throws into a timer or an event.
- The old `config.json` is imported once, when the new file is missing, with **every** value, known or not. It is never changed, moved or deleted, so an older
  version still starts with the values it had.
- Damaged old file: it stays where it is, the run starts with defaults, the user is told once. Locked old file: defaults for the run, and nothing is saved over the pending import;
  it is tried again before a save, and values set in this run win.
- The package `electron-store` goes.

### US-2605: `PathWatchRecovery`

- `src/main/os/path-watch-recovery.ts`. A subscription whose target is gone stays. The service checks the target asynchronously with a growing delay, opens the watcher again
  and sends one `rescan`. Checks are serial per volume, so an unreachable share holds at most one thread of the pool; a check starts only after the last one ended.
  Nothing runs when no subscription is interrupted.
- What the consumer sees: a target that was deleted (its volume answers) sends a `deleted` change at once, also when it is the first batch. A target that cannot be reached (share or
  drive away, any other error) sends nothing until it is back, so an open document is not marked as deleted. `rescan` when it is back.
- `ended` is left for "revoked" and for a target that did not exist at the start. The board boundary keeps its promise: a board's watch ends with `ended: "removed"` or
  `"error"` (an option of `subscribe`, used only there).
- `recoverRemoved`, `probeFolder`, `scheduleRetry` in the renderer and the five `isEnded` / `hasReceivedBatch` guards go.
- The flush of one subscription never overlaps with itself, and an empty batch is not sent (MAIN-9, the part that this task touches).
- The summary shows how many subscriptions wait, so that the number of watchers and checks can be measured.

### US-2606, US-2607, US-2608

- As in the reports. US-2606: every way that shows a window loads it again when its renderer is gone. The shell is told through `koffi`; **no check calls it or writes the registry**.
- US-2607: the end of the track is watched for every source in the pool. Dictation stops as if the user had stopped, transcribes what was recorded, and says that the microphone was lost.
  A failure to open says what failed: a missing device is not "permission denied" (bridge 1.90.0, the one bump of this epic).
- US-2608: grants are looked up by the root the caller passed, real paths only compare files. The recheck waits until consumers hold the new snapshot, not until every process stopped.
  A provider's watch takes a new lease when its service runs again.

## Order

Planning at the same time. Then the tests of all tasks are written and run on the unfixed code, one run at a time. Then the implementations: US-2601 before US-2603 (both change
`session.ts`), the others beside them. Then the tests again.

## Notes

### 2026-12-24

- No decision of section 6 (D1-D6) touches this epic.
- PLAT2-3 and MAIN2-3 are not part of it (backlog): neither removes a bug, and both only move wiring.

### Changes to the design during planning

- **US-2601:** a pause of the pty is exact (measured), so the limit of 1 MiB on waiting output could only kill a shell. It is gone.
- **US-2602:** `-NoExit -Command` with readable text, not `-EncodedCommand`: security tools warn about an encoded command. The bash fix of the review (`(exit $status)`) ends a shell with
  `set -e`; a function in an `&&` list does not.
- **US-2603:** the last marker comes at the end of the replayed screen, not in `opened`, which is sent before the screen.
- **US-2604:** also a wrong shape of the window bounds in a readable file falls back to the default size.
- **US-2605:** a subscribe on a drive or share that is away is accepted and waits (not for boards). A subscription under an ancestor's watcher needs no recovery.
- **US-2606:** the `focus` event of a window (taskbar, Alt+Tab) also loads a crashed window again.
- **US-2607:** no new error code: `no-handler` for a missing device, `handler-closed` for other failures.
- **US-2608:** grants belong to the root that the caller passed. The trust queue ends when all consumers hold the snapshot; a start waits for a stop of the same board.

### Result

- **All bugs existed.** Reproduced by a test on the unfixed code, except PLAT2-B2 (xterm's limit was reached in a script; Windows consoles are at least five times slower than the parser, so no
  flood reaches it here), PLAT2-B4 (a script; a race that no user test can time), MAIN2-B9 (the same command shape with a harmless program) and MAIN2-B10 (a script).
  BRD-B17 and MAIN2-B7 were only plausible in the review: both are confirmed, the second one with a stand-in for the share.
- **Found and fixed on the way:** a board behind a junction got the remembered files of another record on the real folder; pressing stop while the microphone changed threw the dictation
  away; Transcript ended without a word on a lost microphone; opening a file on an unreachable share blocked main while it started Git (21 s); PowerShell integration replaced the user's Enter
  handler, and bash integration ended a shell with `set -eu`; a command line wrapper added later would have called itself for ever (found by the review of the code).
- **Test instances:** the terminal host now runs with the test home (`applyBoardProcessSandbox`). Before that, tests that type into a PowerShell wrote their commands into the command history of
  the person who runs them; 11 lines of the first runs of US-2603 (`us2603`) went there.
- **Decisions made in the owner's place:** a click still opens a link in the terminal; a damaged old `config.json` is left in place and reported once; after a downgrade an older version starts with
  its untouched `config.json`, with the values of the day of the upgrade; an unreadable board manifest ends the watches of the board at once.
- **Not checked:** PowerShell 7 with the final script text (a portable copy ran the same text in another form), Linux, a real network share, a real microphone, and the registration as a browser.
- **Bridge 1.90.0.** Follow-ups are in the [backlog](../tasks/backlog.md#follow-ups-from-epic-280-terminal-capture-file-watching), among them the copies of `bash.sh` in the
  `persephone-boards` repository.
