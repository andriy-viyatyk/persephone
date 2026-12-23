# EPIC-263: App lifecycle and page moves

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

First half of roadmap item 2.5 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Startup and quit get one owner in main
(MAIN-1), the wait for a window gets an end, and the move of a page between windows becomes a hand-over that either finishes or leaves the page
where it was (CORE-8, PLAT-B2). Findings: [01-main-services.md](../reviews/code-review-2026-12-21/01-main-services.md),
[02-board-platform.md](../reviews/code-review-2026-12-21/02-board-platform.md), [04-renderer-core.md](../reviews/code-review-2026-12-21/04-renderer-core.md).

## Goals

- No launch, quit or failing service can write an empty or partial window list or page list over a good one.
- Quit saves everything, runs each disposer once, isolates failures and always ends. A cancelled quit leaves a working app.
- A page is owned by exactly one window at every moment, also when a window closes, crashes or never starts during the move.
- Nothing waits forever for a window that is gone.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2495](../tasks/US-2495-app-lifecycle/README.md) | `AppLifecycle`: startup gate, quit state, one disposal | MAIN-1, MAIN-B1, B11 | Done |
| [US-2496](../tasks/US-2496-window-ready-and-close/README.md) | Waiting for a window, and closing one that still saves | MAIN-B18 (MAIN-6, PLAT-B14), MAIN-B7, CORE-B16 | Done |
| [US-2497](../tasks/US-2497-page-transfer/README.md) | `PageTransfer`: a page move that finishes or changes nothing | CORE-8, PLAT-B2, MAIN-B19, CORE-B17 | Done |
| [US-2498](../tasks/US-2498-page-navigation-order/README.md) | The newest navigation of a page wins | CORE-B9 | Done |
| [US-2499](../tasks/US-2499-reload-launch-update/README.md) | Reload, named-profile launch and update check | MAIN-B23, B21, B25 | Done |
| [US-2500](../tasks/US-2500-small-core-and-dialog-faults/README.md) | File errors, library folder, and three dialog faults | CORE-B20, B21, US-2494 items 1, 3, 4 | Done |

Order: US-2495, then US-2496, then US-2497. US-2499 comes after US-2495. US-2498 and US-2500 are independent.

## Design (binding for the task plans)

### App lifecycle (US-2495)

- Owner: `src/main/app-lifecycle.ts`, class `AppLifecycle`, states `starting`, `running`, `quitting`, and a disposal that runs once.
  `main-setup.ts` only connects Electron events to it. The order of the setup phases, the synchronous scheme registration before `ready` and the
  GPU crash-limit switch stay.
- **Launch gate.** Every launch that comes from outside (second instance, pipe) goes through `lifecycle.launch(run)`. In `starting` it is queued and
  runs, in order, after the window list was read and the startup launch was dispatched. In `quitting` it is queued too: a cancelled quit runs it, a
  finished quit drops it with a log line.
- **Second guard.** `OpenWindows` knows whether its list was read. Before that, creating a window throws and `saveState()` writes nothing. The
  list counts as read as soon as `loadState()` returned, before the first window is constructed; a failure after that point must leave an app that
  the next launch can open a window in.
- **Start rows.** Each row runs in its own `try` with its name in the log. A row that the app cannot run without is marked in the table and
  still stops the startup, as today. Security and privacy rows (permission policy, privileged schemes, browser composition with its session hooks,
  protocol handlers) are such rows.
- **Quit state.** `doQuit` goes away. `quitting` starts in `before-quit` or by Tray -> Quit and ends with `cancelQuit()`. A window that main asked
  to close because of the quit remembers that; after a cancel its later answer keeps the window open. After a cancel at least one normal window is
  on screen, so the tray works. The close of the last window with close-to-tray off is not a quit state: it is a decision about that window.
- **Disposal.** One run at the first `will-quit`: the before-gate rows, then the module services, board storage and the quit rows start in the
  same order as today, each in its own `try`, and are awaited together. After them the pending `JsonFileStore.save()` calls are awaited. All of it is
  limited by the existing `SERVICE_QUIT_GATE_TIMEOUT_MS`; every disposer has been started before that limit can pass. Then the services are killed
  and the app quits. The second `will-quit` disposes nothing.

### Waiting and closing (US-2496)

- `openWindows.waitUntilReady(index, { signal, timeoutMs })` is the only way to wait. It rejects with `window-unavailable` when the window closes
  or its renderer is gone, and with `timeout` or the signal's reason. `whenReady` and `ready` leave the record. A window that reloads is not
  ready until its new document says so. `requestRenderer` counts the wait into its own timeout and signal, and a request sent to a document that
  was replaced fails instead of waiting. MCP error codes stay.
- **Close handshake.** The renderer answers `"saving"` at once; main then waits for a long, but limited, time and the answer can be repeated.
  `"prompting"` means the user is asked: no limit. Silence for 2 seconds still means hung. Nothing slow (recording, drafts, data files) runs before
  the first answer. Every path after an answer still ends: a renderer that hangs while saving cannot block quit forever.
- **CORE-B16.** Hiding to the tray, a cancelled close and a failed language reload leave the restore of the tabs and the startup queue working. The
  preferred solution is that a close request no longer closes the restore gate at all.

### Page transfer (US-2497)

Main (`page-move.ts`) runs the move, `PageTransfer` (`renderer/api/pages/`, next to `PageRecovery`) owns both ends and Duplicate.

1. **The target is ready first.** Main creates or finds the target window and waits for it with a limit (30 s). Until then the source is not asked, so
   a window that fails or closes changes nothing. If the source then refuses, a window that was created for the move is closed again.
2. **`giveUp`**: the source saves the page. If a draft cannot be written, the page stays. Otherwise the page leaves the tab strip, its models are
   disposed with their ids protected, and the source remembers `{ descriptor, position }` as *departing*. A departing page is still written into the
   source's state file, marked with the target's window index. A source window without pages does not close yet.
3. **`accept`**: the target restores the page, inserts it, writes its state file and answers with the board owners it restored. A restore failure
   gives a recovery placeholder with Retry in the target, as today; that counts as accepted, and the answer must say so.
4. **`settle`**: main tells the source the outcome. Moved: forget the page, write the state, release the protection, close the window if it is still
   empty. Failed: restore the page from the descriptor at its old position; when even that fails, a recovery placeholder. Never nothing.
- **No deadline after the source gave the page up.** An answer that arrives after a deadline would leave two owners. The wait for the target ends
  with its answer or with the loss of its window, so there is no such moment. The 30 s timer in `BoardOwnerTransfer` goes; every path of the move
  ends in `confirm` or `fail`. A roll-back is a `confirm` for the source window, so busy boards keep their jobs.
- **When the source is gone** at a failure: if its state file still lists the page, nothing is done. Otherwise the page goes into another live
  normal window.
- **When the target is lost** after it accepted: if its state file lists the page, the target owns it.
- **Crash between two writes:** at restore, a departing page is dropped when the target's state file lists it, and kept otherwise.
- `releaseMovedOut()` and the comments that spread the rule go into this owner. Which `dispose()` deletes something the target needs is checked per
  editor (cached images, unsaved recordings, profile caches).

### Navigation (US-2498)

One navigation counter per page. A newer navigation makes the older one drop its editor and pipe. After the build, when the page's main editor is
not the one that was confirmed, or got edits since, the question is asked again. A page that closed or moved away meanwhile gets nothing attached.

### Reload, launch, update (US-2499)

- The four owners of MAIN-B23 also end at `did-navigate` of their window. Jobs of other windows, of boards that outlive a document by contract, and of
  the new document are not touched.
- The launcher passes `--name=value` forms only. A command line that cannot be parsed still reveals the running app and never throws.
- The time of an update check is stored after a successful answer only, and the check repeats while the app runs.

### Small faults (US-2500)

- `app.fs.delete()` and `mkdir()` throw when the item is still there or was not created; a missing file stays a no-op. Every internal caller is
  checked: one that relied on silence says so.
- The library service checks after each wait that its folder is still the setting.
- US-2494: the progress overlay must not cover a dialog that waits for the user; Link Script Library reports a folder it could not create;
  Ctrl+Enter saves from the title field of Edit Link; `data-type` of an updated menu, if it reproduces. Item 2 (header icons) is the user's choice.

## Decisions

- D8: Opus and Sonnet agents. No other decision of the review touches this epic.

## Left out

- PLAT-1, PLAT-2 and all other PLAT and MAIN bugs (second half of 2.5), MAIN-B2 to B4 (Git), MAIN-3 and CORE-10 (folder moves).

## Changes to the design during planning and review

- **App lifecycle.** The window list counts as read when `this.windows` holds it, and a renumbered list is saved at once; `changeIndex` also
  survives a kill between the rename and that save. The last normal window keeps its name on every exit. Both MCP servers close their open
  connections, so the awaited disposers do not make a quit slow (measured: 0.3 s with a client connected). A failed required row shows the error and
  ends the app; before, an app without a window stayed and held the instance lock.
- **Waiting and closing.** `WindowReadiness` and `WindowClose` belong to the window, not to its record. A starting window is asked to close only when
  it is ready (30 s). Limits: 2 s of silence, 40 s per saving step, none while the user is asked. A launch loads a crashed window again.
  `startupRestore.close()` is gone: the state file cannot lose a page without it.
- **Page transfer.** A roll-back of board owners is its own operation, because `confirm` would apply what the target's discarded copy asked for. A
  target that cannot write its state file has not accepted. A target entry that is itself marked as moving never proves ownership: a duplicate
  is preferred over a loss. The target first finishes restoring its own tabs (30 s limit), then the source is asked. A hanging `dispose()` holds the
  move for 5 s at most; the ids stay protected until it ends.
- **Navigation.** One owner, `PageLeave`, for the order and for the "save changes?" question. The order is taken when the navigation is
  requested. A dropped load is aborted and silent.
- **Second launch.** `--name=value` in the launcher does not help a typed command line: Chromium moves every switch ahead of every value. The second
  instance sends its own arguments with the instance lock instead.

## Behavior changes for the user

- A tab that is moved to a new window leaves its window only when the new one is ready. When the move fails, the tab stays or comes back, with a
  message. The window of an only tab stays open, empty, until the target has the page.
- A link clicked while a slower file loads wins; text typed meanwhile is asked about.
- A launch during a quit is held: a cancelled quit opens it, a finished quit drops it.
- A reload of the window ends the commands, searches and recordings of its old document.
- A context menu keeps its own style while it is open; a dialog can be used while a progress overlay is up.

## Notes

### 2026-12-23

- Epic created. The code of all findings was read at commit `30ed4b598`; all are present except MAIN-B22, which EPIC-261 fixed. The draft
  overwrite of CORE-B17 was already closed by EPIC-255; the leak was left.
- Tests: the user's rule for this review run (2026-12-22) replaces "agents never run the UI suite": an agent runs only the tests that a task
  created or rewrote, once before and once after the fix, never an area.
- All plans and the whole code diff were reviewed against the source. New tests were run on the unfixed code first and failed for the expected
  reason, except the two tests of a window lost or reloaded in the middle of a move (new behavior) and two guards.
- `/review` found nothing above Low.

## Known limits

- A launch in the last moment of a quit (disposal, usually well below a second, 5 s at most) is dropped.
- A target window that hangs, but lives, keeps the moved page under way until it answers or is closed; the page stays in the source's file.
- A private browser page is lost when its source window reloads in the middle of a move, as on any reload.
- When the target's state file cannot be read at the wrong moment, the page can end up in both windows.
- A job of a board that is not busy still survives a reload (PLAT-B3).
- Not tested: a second launch before the window list is read (checked by hand), a failing start row, a throwing window construction, a failed state
  write in the source, a failed Duplicate, the Tor lease and the search worker on reload, the hourly repeat of the update check, a move with a real
  mouse.
- User decision 2026-12-23: a quit keeps only the last window and the windows with modified or pinned pages, as before.
