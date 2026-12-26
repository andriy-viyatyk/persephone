# EPIC-257: Durable files

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

Roadmap item 1.2 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Persephone's own data files (open tabs,
settings, board storage, window list, trust lists) are partly written in place, and a file that cannot be read counts as empty,
so the next save makes the loss permanent. This epic gives them one atomic writer (MAIN-7) and one rule for unreadable files
(CORE-5), and closes two gaps in the host transfer that EPIC-256 found. Findings:
[01-main-services.md](../reviews/code-review-2026-12-21/01-main-services.md) MAIN-B8, B9, B10;
[02-board-platform.md](../reviews/code-review-2026-12-21/02-board-platform.md) PLAT-B1;
[04-renderer-core.md](../reviews/code-review-2026-12-21/04-renderer-core.md) CORE-B14, B15, B19.

## Goals

- A crash, a kill or a power loss during a write leaves the old data file complete.
- Missing gives defaults. Unreadable is never overwritten: the file is kept aside and the user is told once.
- A change of a setting or of the side menu is not lost when the file reloads first, or when another window saves.
- Saving a user's own document stays an in-place write, but the text is on the disk in a second place while it runs.
- A document always has an owner during an editor switch, and a failed load never hides it.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2465](../tasks/US-2465-atomic-files-main/README.md) | One atomic writer, and main's stores keep what they cannot read | MAIN-7, MAIN-B8 (main half), B9, B10, PLAT-B1 | Done |
| [US-2466](../tasks/US-2466-renderer-data-files/README.md) | One durable store for the renderer's data files | CORE-5, CORE-B14, B15, B19 | Done |
| [US-2467](../tasks/US-2467-host-transfer-gaps/README.md) | The document keeps an owner while an editor loads | EPIC-256 follow-ups | Done |

Tests are written and run on the unfixed code first. US-2465 comes before US-2466 (it brings the shared module). US-2467 is
independent.

## Design (binding for the task plans)

### Shared: `src/shared/node/durable-file.ts`

- Pure Node code for main and renderer. Owns: a unique temporary name beside the target; write, `fsync`, rename over with a
  short retry on `EPERM` / `EACCES` / `EBUSY`; cleanup of the temporary file. Async, and a synchronous form for the callers in main
  that are synchronous today (a synchronous wait is not possible in a window). `fsync` is best effort: a file system that
  refuses it does not fail the save.
- `replaceFile` / `moveFileOver` (`src/main/replace-file.ts`), the private copies in `JsonFileStore`, the clipboard store,
  `EditorDraftStore`, `custom-theme-storage` and `languages` use it. No copy stays.
- **Reading** has four results: ok, missing, invalid (parse or validation), locked (still refused after the short retry).
- **Keeping aside:** an invalid file is renamed to `<name>.<time>.bad` beside the original when it is read. The rename is the
  claim: only the window or process whose rename succeeded reports it, so the user is told once. The newest 3 copies of each
  file stay. A locked file cannot be moved; it is remembered as "not read", and the first save keeps it aside before it writes,
  or fails.
- Temporary files left by a crash are removed at the next start.

### US-2465: main

- `JsonFileStore` applies the rule for all its users; callers do not need `status` for safety. Board trust imports the old
  `trustedBoards.txt` only on "missing". A store that is only a cache (`refresh.json`) is kept aside without a message.
- Messages are collected and shown by the first ready normal window.
- `windowStates.getState` tells unreadable from missing; `windowOnClose` and `changeIndex` never delete an unreadable file.
- MAIN-B10: the window list is saved with "warn", and `close()` destroys the window whatever happens before.
- Board storage: atomic; an invalid `store.json` is kept aside and reported, then the board starts empty; a locked file is an
  error for that call only. The quit gate waits for the storage queues within its present time limit.

### US-2466: renderer

- `fs.saveDataFile` is atomic, runs in order per file, and works without blocking the window. Shutdown waits for writes that are
  still running.
- `WatchedDataFile<T>` owns parse, keep aside and report, echo guard, debounce and merge. A change is a function
  `(value) => value`; changes that are not saved yet are applied again on every reload, and a save reads the file first,
  applies them and writes. Settings and menu folders use it. The comments in the settings file and the `emitChanges` rules stay.
- Settings with a syntax error: at start the file is kept aside, and the message names the line and the copy. While the app
  runs, the values in memory stay, the message names the line, and the file is kept aside only when a setting changes.
- The session file and the other data files use the durable part only.
- User documents: see Decisions.

### US-2467: host transfer

- While `transferHostInto` waits for the new editor, the page still knows its document: Ctrl+S saves it, closing asks,
  the session file and the shutdown save include it. One fact, one place; `host-transfer.ts` and `ContentHostSlot` stay the
  owners.
- A load hook that fails on direct open hands the loaded document to the Text editor with a message, through the same owner. The
  empty fallback document goes for this case.

## Decisions

- None of D1 to D8 applies.
- **User documents during a write:** the unsaved text is already in the draft file, and the session says "modified" until the
  write succeeded, so a restart brings the text back. The gap is text typed less than a second before the save, and data that the
  system had not put on the disk when the draft was deleted. Smallest answer: write the waiting draft before the file, and
  `fsync` the file before the draft goes. No second recovery mechanism.
- **No previous copy of the session file** (the review suggests one): with an atomic write there is no cut-off file to fall
  back from, and the unreadable one is kept.

## Notes

### 2026-12-22

- Epic created. The code of all findings was read at commit `64253a782`; all are present.
- Tests first: on the unfixed code all 18 new tests failed, each for the expected reason.
- Final checks: the 18 new tests and the 5 "Failed switch" tests passed; `typecheck`, `lint`, `guides:check`, `i18n:check` (17
  packs complete) and `build-prod` passed. Live in the running app: a save right after an edit, a file whose editor cannot load
  it, a setting changed and restored, and a restart with all pages, trusted boards and settings unchanged. No other existing
  test was run; the pre-release run must cover `core`, `editors`, `boards`, `tools`, `browser` and `shell`.

## Changes to the design during planning and review

- **US-2465:** `keepAside` gets the bytes that were read and renames only a file that still holds them, so a good file that
  another window wrote meanwhile is never moved. After an invalid `trustedBoards.json` an empty list is saved at once:
  otherwise the next start finds "missing" and imports the old `.txt`, with trust the user removed. The clipboard history
  index is reset without a copy, because the history is short-lived and sensitive. A symbolic link stays a link.
- **Locked trust lists** (found by the test run): a rejected start-up read left the board and editor registries of the
  window half started. `LockedList` starts with an empty list, reads again by itself, and refuses every change until the
  list was read. Board trust and site-extension trust use it.
- **US-2466:** the draft and the session state are written before a save only when the draft is not on disk yet. The
  session file is read for about 4 seconds before it counts as locked. Copies over an existing file (paste with
  Overwrite, a saved window recording) use the shared writer too; a copy to a new name is written directly as before.
- **US-2467:** the old editor keeps the host it lent (`ContentHostSlot.document`), and edits made in it during the wait
  reach the document. A switch that was overtaken by a navigation is discarded. `TextFileModel` holds one pending-edit hook
  per editor instead of one in all.

## Known limits

- A list of another main store (window list, site permissions, recent downloads) that is locked at start for longer than
  the retry is kept aside at the first save, with a message, although the file may be good by then.
- Two windows that save settings within the same few milliseconds can lose one change.
- An unmodified document that is saved again has no draft; a power loss during that write can cut the file. A crash while
  writing a ZIP can damage its other entries: [backlog](../tasks/backlog.md).
- A window that starts while the settings file is broken keeps the file aside; its own first setting change then reaches
  the other windows with defaults for the rest. The user's values are in the kept copy.
