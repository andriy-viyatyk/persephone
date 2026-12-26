# EPIC-253: Stop file loss in everyday actions, and make dialogs work from the keyboard

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

The [2026-12-21 code review](../reviews/code-review-2026-12-21.md) lists everyday actions that delete or empty files
without a question (roadmap item 0.1) and confirmation dialogs that never get the keyboard (item 0.3). This epic fixes
them. Each rule gets one named owner, so that a new caller cannot forget it.

## Goals

- The `..` row of a folder page can be opened, and nothing else. No action can delete a path outside the tree root.
- New File, New Folder and Rename never replace an existing item; the dialog stays open and says why.
- Deleting local files in Explorer moves them to the Recycle Bin. A permanent delete always has its own question.
- Opening, switching or editing a CSV in the Grid never removes a column, and renaming columns never loses values.
- A failed save of a download leaves the old file and the finished download intact.
- Dialogs take keyboard focus, and a quick Enter never confirms something that cannot be undone.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| US-2444 | Dialogs: keyboard focus, one Enter rule, titles, no shortcuts behind a modal | UI-B1, UI-B2, UI-B3, UI-B4 | Done |
| US-2445 | The parent row of a folder page is never an item | EDT-B1 | Done |
| US-2446 | One owner for a new name in a folder | EDT-B2, EDT-B3 (EDT-1) | Done |
| US-2447 | Explorer deletes go to the Recycle Bin | D3 | Done |
| US-2448 | The Grid never loses columns or renamed values | EDC-B1, EDC-B3 (EDC-1) | Done |
| US-2449 | A failed download save keeps both files | BRW-B12 | Done |

Order: US-2444, US-2445, US-2448 and US-2449 touch different files. US-2446 needs US-2444 and US-2445; US-2447 comes last.

## Decisions

- **D2** (confirmed by the user): a name that exists is refused; the dialog stays open with a message; no overwrite.
- **D3** (confirmed by the user): local files go to the Recycle Bin; where that is not possible, a separate question comes
  before a permanent delete.
- **Initial focus of a confirmation dialog:** the button that changes nothing (Cancel, No) has the focus, unless the
  caller names another button in `defaultButton`. A caller may name an affirmative button only when what it does can be
  undone or loses nothing. A caller that forgets gets the safe behavior. With two or more unknown button labels and no
  `defaultButton`, no button has the focus. The rule is `initialConfirmationButton` (`api/dialogs/ConfirmationDialog.ts`);
  the US-2444 document lists every caller. Only "Unsaved changes" names an affirmative button: Save.
- EDT-2, EDC-2, EDC-3, UI-1 and UI-2 stay in their later roadmap items.

Decisions made during the work, most conservative option each:

- **US-2444:** while a dialog is open every app shortcut is swallowed, F1 included; F12 and zoom stay. A second close or
  quit request joins the question already asked for a page. Page editors do not take the focus while a dialog is open.
- **US-2445:** a click then Ctrl+A or Delete in a folder page did nothing, because each selection change dropped the
  keyboard focus. That is fixed too. `FileTreeProvider` refuses to delete or rename the tree root or anything outside it.
- **US-2446:** Rename with a path separator is refused; it used to move the item. Moves inside one board or Mneme tree also
  refuse a taken target. `app.fs.rename` for scripts keeps replacing, as documented.
- **US-2447:** `app.fs.delete`, `app.fs.removeDir`, provider `deleteItem` and the second half of a move stay direct
  deletes: their documents promise that. Windows deletes a file that is too large for the bin although it reports success,
  and moves `x` when asked for `x.`, so `src/main/file-trash.ts` checks first and never passes such an item on. A bin
  that could not be checked counts as "no bin". When the system does not answer within 60 s, no permanent delete is
  offered. Board `trashFile` uses the same owner and now refuses such files; the bridge is unchanged.
- **US-2448:** a column the settings do not know is placed at its position in the file, not at the end, because the Grid
  writes columns in display order. The plan also fixed two related losses: adding a column in Edit Columns failed, and a
  wide row after the first 1,000 rows of a headerless CSV lost its extra columns.
- **US-2449:** a failed save stays "failed", with a Save again button. Clear keeps such entries; their own Dismiss deletes
  the file. Read-only and open files are no longer replaced (read-only ones were deleted silently before).

## Notes

### 2026-12-22

- Epic created.
- Checks: see [completed.md](completed.md). Not verified by a test: Linux wording and trash, a bin that is turned off,
  removable and mapped drives, the 60 s "no answer" path, saving a download to another drive (checked once with a forced
  error), the real Save dialog of Save again, and the discard of a private page's kept download.
- Measuring `shell.trashItem` put 8 small `persephone-ui-test-*` items in the real Recycle Bin. Each test run adds one
  (`persephone-ui-test-bin-small.txt`); all other deletes of a test instance go to its own profile folder.
