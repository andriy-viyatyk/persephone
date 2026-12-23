# US-2509: Two gaps in board trust

Found while planning US-2505 ([EPIC-264](../../epics/EPIC-264.md)). Read in the code, not reproduced. Not investigated further.

## Goal

A board never gets a permission that the user did not accept, also after a rename or when its folder was replaced.

## Background

1. **A rename accepts a pending permission change without asking.** `BoardLifecycle.rename` (`src/renderer/api/boards/board-lifecycle.ts`)
   calls `untrust(old)` and then `trust(new)` without the reviewed permissions. `setTrust` then stores what the manifest asks for at that
   moment. A board whose manifest was widened by an update, and whose change dialog the user closed, gets the wider permissions with its next
   rename. The remembered files and folders of the board are dropped without a message.
2. **A trust record outlives its folder.** When a trusted board's folder is deleted outside Persephone, the record stays. Another board that is
   later put at the same path, and asks for nothing more, runs with the old permissions and the old remembered paths, without a dialog.

## Direction

- Rename: move the existing record to the new path as it is (permissions, uses, remembered paths). A pending change stays pending.
- Stale record: decide what identifies "the same board" at a path (nothing is stored for it today), and ask again when it differs.

## Acceptance criteria

- Renaming a board with a pending wider manifest grants nothing new, and its remembered paths stay.
- A different board at a path that was trusted before is asked about like a new board.
