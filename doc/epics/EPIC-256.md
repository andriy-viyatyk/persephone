# EPIC-256: Grid write-back and editor switch that never lose data

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

Roadmap item 1.3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). An editor switch takes the document
from the old editor before the new one accepted it, and the Grid writes back only what its rows and columns happen to hold:
duplicate headers, extra fields, the root shape, large numbers and rows added before Compare mode are lost. This epic makes
the host transfer one transaction with one attach (EDC-2), and lets each grid format describe how to write its document back
(EDC-3). Findings: [08-editors-content.md](../reviews/code-review-2026-12-21/08-editors-content.md), EDC-B2, B4, B5, B11, B12.

## Goals

- A failed editor switch leaves the old editor with its document, its unsaved edits and a working Ctrl+S.
- A cell edit in the Grid changes that cell only: every other value, header cell, number and the root shape stay.
- The Grid never writes over text it could not read, and never writes rows that are older than the text.
- Rows added or deleted in the Grid survive Compare mode.
- One editor switch parses the document once.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2462](../tasks/US-2462-host-transfer/README.md) | A failed editor switch gives the document back | EDC-2, EDC-B2 | Done |
| [US-2463](../tasks/US-2463-grid-document/README.md) | Each grid format describes how to write back | EDC-3, EDC-B5, B11, B12 | Done |
| [US-2464](../tasks/US-2464-grid-live-rows/README.md) | Grid rows survive Compare mode; a late write never replaces newer text | EDC-B4, EPIC-255 follow-up | Done |

All tests are written and run on the unfixed code first. Then US-2462 and US-2464 (no common files), then US-2463.

## Design (binding for the task plans)

### US-2462: `transferHostInto` (`src/renderer/editors/base/host-transfer.ts`)

- `transferHostInto(page, oldEditor, next, prepare?)` owns the sequence `next.switchFrom(old)` -> `prepare?.()` ->
  `next.restore()` -> `page.setMainEditor(next)`. The two switch strategies and `transitionPageToBoardInfo` (a third copy of
  the sequence) call it; `prepare` is where they set `sourceLink`, `boardRoot` and `title`.
- **Rollback:** any throw before `setMainEditor` gives the host back to `oldEditor` through its own `adoptHost` (exposed on
  `IContentHostTrait`), disposes `next`, and rethrows. The error toast of `PageToolbarView.onSwitch` stays.
- **The failed editor writes nothing.** Giving back must not run `next`'s `onHostExtracted` or `flushPendingEdits`:
  `LinkEditor.onHostExtracted` serializes its (half-loaded) state into the host. `ContentHostSlot` gets a separate member for
  it. The old editor's own pending edits are written *before* its host is extracted.
- When the failed step never took the host (two switches at the same time), nothing is given back and the host stays where
  it is.
- **Restore must not replace a transferred host.** `TextHostEditorModel.restore` turns an error into a new empty host. That is
  allowed only on the open-file path; after a transfer it throws, so the rollback runs.
- **One attach:** `ContentHostSlot` records whether its host is attached. `restore()` returns early for a host that is
  attached and restored. `BoardInfoEditorModel`'s own "only if there is no host" check goes if that rule covers it.
- **No bootstrap on a host that will be loaded:** the file-open path (`buildEditorById`) does not run the load hook; the
  `restore()` that always follows does. Callers that never call `editor.restore()` (`addEmptyPage`, `addEditorPage`,
  `openLinks`, standalone pages, the "file not found" page) keep the hook, also for an empty document.

### US-2463: `GridDocument`

- `codec.parse(content, options)` returns `GridDocument { rows, columns, error?, serialize(rows, columns) }`. The write-back
  facts of the format live in its closure; `serialize` takes no options. `parse("")` gives an empty document that can write.
  Codecs are typed with their own options; only CSV has any.
- **CSV** is always parsed to `string[][]`. Column key: the header text. A repeated header gets `a (2)`, `a (3)`, never a key
  that is a real header elsewhere. An empty header cell and a field past the header get the spreadsheet letter of their
  position (made unique the same way). `Column.name` is the original header text (`""` for the last two). The header line
  is written from `Column.name`. Trailing columns past the header write no header cell, and no field for a row where they
  are empty, so `a,b / 1,2,3` comes back unchanged. The line break of the first record (outside quotes) and the final line
  break are kept. `csvToRecords(csv, true)` and `firstCsvRecord`'s second parse are no longer used by the Grid.
- With a header row the header text belongs to the file: `GridColumnSettings.apply` must not put a remembered name over it,
  and a caption changed in Edit Columns is written like any edit. Edit Columns keeps an empty caption empty.
- **JSON** keeps the root shape: a single object is written as an object while the Grid holds exactly that one row, else as
  an array. A root that is a plain value (`5`, `"text"`, `null`) is an error with its own message, not an empty table.
- **Plain values as rows** (JSON array and JSONL, one rule): shown as `{ value }`, written back as the plain value while the
  row has no other property with a value. The fact follows the row through its row key (`getRowKey`), because Edit Columns
  replaces row objects.
- **Numbers that a double cannot hold** (JSON and JSONL, at any depth: integers past 2^53, decimals of more than 17 digits,
  `1e400`): the cell
  holds the source text, and it is written back as that number. Owner: `grid/utils/exact-numbers.ts`, with the facts in a
  `WeakMap` beside the holder object (as `rowKeys` does), `JSON.parse` with source text access and `JSON.rawJSON`. A cell
  edited to other text that is a JSON number is written as a number, else as a string. `rewriteRowKeys` carries the fact, a
  type change in Edit Columns drops it. The reviver runs only when the text can hold such a number (a cheap pattern test),
  so normal files pay nothing.
- JSON and JSONL keep CRLF line breaks and the final line break. JSON indentation stays 4 spaces, as today.
- **One `canWrite` gate** in `GridEditor`: false while there is an error or the document is locked. `onDataChanged` writes
  nothing then, every mutator (`editRow`, `addRows`, `deleteRows`, `addColumns`, `deleteColumns`, `onUpdateRows`) throws an
  error that says why and that nothing was written, and the view's `editable` and `can…` options follow it.

### US-2464: live rows and late writes

- `setGrid(null)` takes the live rows back into `_rows` before it clears the port.
- `reparseRows` drops a waiting write: the rows now come from the text, so the write belongs to a document that is gone.
- Changing the CSV delimiter or header row first writes a waiting edit; it is lost by the re-parse today.
- **Boards that debounce `host.setContent`** (EPIC-255 follow-up): not here. The frame has already received the new text when
  the late call arrives, so neither side can see that the board's text is older. It needs a version in the bridge contract:
  backlog.

## Changes to the design during planning

- **US-2462:** the switch waits while the page is still loading (the old editor's own restore would take the document back);
  a page closed during the switch disposes the new editor with the document. The failed editor gets a new id before it is
  disposed, because it carries the old editor's id. `extract` writes the old editor's waiting edit first: a change in Env Vars
  or the Log view younger than 300 ms was lost on every switch. `LinkEditor` writes nothing before its first load.
- **US-2463:** av-grid rounds typed text before Persephone sees it, so columns that hold large numbers get a `validate` and a
  `sortValue`. A decimal of up to 17 digits counts as held: .NET and C++ print ordinary doubles that way. Invalid or emptied
  input in such a cell writes 0, as in every number column. A CSV with mixed line breaks is read line by line; a header CSV
  whose rows are all shorter than the header no longer fails to show.

## Decisions

- Large numbers: the review offers "read-only with a message" or "keep the source text". The second is used: such files are
  common (64-bit ids) and are editable today.
- The key of an empty header cell changes from `""` to a letter. An empty key cannot be used: Edit Columns drops such a column.
- None of D1 to D8 applies.

## Notes

### 2026-12-22

- Epic created. The code paths of all five bugs were read at commit `163ead7c8`; all are present.
- Tests first: on the unfixed code 19 of 21 new tests failed. The one guard of US-2464 passed; "rows shorter than the header"
  passed too, so that failure (expected from reading av-grid) does not exist.
- The test "unlocked encrypted pages, a file and a ZIP entry, survive Duplicate and a move" of EPIC-255 ran for the first time
  and passed.
- Review: no architecture findings. It found that an empty field of a one-column CSV was written as a blank line, which the
  next read skips, so the row was lost; it is written as `""` now, with a test.
- Final checks: the 22 new tests passed (5 "Failed switch", 6 "Live rows", 11 "Write-back"), `typecheck`, `lint`,
  `guides:check`, `i18n:check` (17 packs complete) and `build-prod` passed. Live smoke test in the running app: an irregular
  CSV, a JSON object with a large number, a failed switch, Compare mode with an added row, sorting of large numbers. No other
  existing test was run; the pre-release run must cover `editors/*`, `core/documents`, `core/session` and `boards`.
