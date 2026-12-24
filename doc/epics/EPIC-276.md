# EPIC-276: Grid keeps the text nobody touched (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.3 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[08-editors-content.md](../reviews/code-review-2026-12-24/08-editors-content.md)). The Grid writes a file back from parsed values, so one cell edit
changes text all over the file. This epic makes the source text the base of every write: only the cells, rows and columns that the user changed get
new text. Three small findings of the same report without a line in the roadmap are done last.

## Goals

- A file changes only where the user changed something, checked with bytes: spacing, line breaks, final line break, BOM, key order, duplicate keys,
  number and escape spelling, CSV quoting, empty lines, short and long rows.
- A piece of source text is written only after reading it gives exactly the values that the Grid holds. Else the row is written as today.
- The CSV delimiter is seen on the toolbar, and a choice of the user is never guessed again.
- Every JSON/JSONL column is shown, also one that a single row has (up to 1,000 columns; the status bar counts the rest).
- A new row in a list of plain values or arrays is a plain value or an array.
- Opening, the first edit and saving of a 50 MB file do not get slower and do not need clearly more memory.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2571](../tasks/US-2571-json-source-text/README.md) | JSON and JSONL rows are written from their source text | EDC2-1, B6, B5 | Done |
| [US-2572](../tasks/US-2572-csv-source-text/README.md) | CSV rows are written from their source text; one decision about the delimiter | EDC2-1, B6, B2 | Done |
| [US-2573](../tasks/US-2573-all-columns-fast-numbers/README.md) | Columns of every row; a fast test for exact numbers | EDC2-B3, B7 | Done |
| [US-2574](../tasks/US-2574-install-loaded-editor/README.md) | One owner for "install the new editor after a wait" | EDC2-2, B8 | Done |
| [US-2575](../tasks/US-2575-remote-image-restart/README.md) | A remote image page uses its cached copy after a restart | EDC2-B4 | Done |
| [US-2576](../tasks/US-2576-markdown-current-match/README.md) | Markdown search keeps the current match | EDC2-B9 | Done |

## Design (binding for the tasks)

### Shared: `grid/formats/source-text.ts` (US-2571 makes it, US-2572 uses it)

- **No list of touched rows.** The review proposes to collect the keys of touched rows from callbacks. A forgotten callback, or a script that changes
  a row object, would then write a stale piece of text. Instead `serialize(rows, columns)` keeps its signature and **compares**: the piece of a row is
  read again and used only when it gives the same keys and values as the live row (`undefined` counts as "no key"; exact numbers must be exact on both
  sides). So a mapping mistake can never write wrong data, and no caller has to report anything.
- **Lazy.** `parse` keeps only the text (the same string that the host holds). The pieces are found at the first write, so a file that is only viewed
  pays nothing. When the number of pieces is not the number of parsed rows, there are no pieces and the whole text is written as today.
- **A `SourceList`** is a text, its head (before the first item), its items (start, end, key) and its tail. The text between two items is the *gap
  before* the second one. Writing a list of items: head, then each item, with the gap that the item had in the source; an item that is new, or was first
  and no longer is, gets the *default gap*; then the tail. A deleted item goes with the gap before it (when it was the first one, the head stays and the
  gap of the new first item goes). So an insert adds text and a delete removes text, and no other byte moves. The same class serves rows in a file,
  members in a JSON object, elements in an array and fields in a CSV record.
- **After a write the written text is the new source**, with the item positions collected while writing. The old text is released.
- Rows are found by their row key (`getRowKey`), because Edit Columns replaces row objects.

### US-2571: JSON and JSONL

- A scanner finds the top-level items of an array, the members of an object (key text, value text) and the lines of a JSONL text. It only finds
  borders; `JSON.parse` stays the judge.
- **A changed row keeps the text of its other members**: a changed value replaces the value text, a new member goes after the member that precedes it in
  the row, a removed member goes with its gap. A renamed key (Edit Columns) replaces the key text only. Of duplicate keys the last one is the shown one
  and is changed; removing the column removes all of them.
- **New text follows the file.** Indentation, the space after `:` and `,` and one line or several come from the first object of the file that has a
  member. Without one the format is today's (4 spaces for JSON, compact for JSONL).
- A single root object stays one while the Grid holds exactly that row. When a row is added it becomes an array: its text is kept, each line one level
  deeper.
- **`GridDocument.newRow()`** (EDC2-B5): when every item of the document was a plain value, a new row is `{ value: undefined }` and written plain; when every
  item was an array, a new row is `[]`. `GridEditor.newRow` uses it and keeps the row keys.

### US-2572: CSV

- **Fields:** a record without a quote is split at the delimiter. With quotes, a quoted field ends at a closing quote directly before a delimiter or
  the end; a quote inside an unquoted field is text. Anything else (`"a"b`) is *irregular*: such a record is read with `csvToRecords` for the comparison,
  and an edit in it writes the record as today.
- A changed field that was quoted stays quoted. A field written new is quoted when the format needs it, by the rule of today's writer.
- **Short rows stay short:** a field that the record does not have and that has no value is not written, unless a later field is written or the column
  itself was added by the user. This closes the backlog line "The Grid drops empty lines and pads short CSV rows".
- The header line is a record like the others; its values are the captions.
- The order of columns goes into the file with the next write, as today; the fields keep their text.
- **Delimiter.** One function decides, when a document is attached: a delimiter chosen by the user or a script (`csvDelimiterChosen`, kept with the
  other Grid settings of the document) is always used; a remembered one stays while it still splits the text; else it is detected. Detection counts
  outside quotes, per record of a sample, prefers a delimiter with an equal count in every record, then the higher count. Settings stored by released
  versions have no flag and follow the same rule. The toolbar button shows the delimiter in use instead of `?`.

### US-2573: columns and numbers

- `detectColumns` collects the keys from every row. The sample stays for types and widths; for a key that the sample does not have, the rows that carry
  it decide. A file with very many different keys must not freeze the app.
- `MAY_BE_INEXACT` matches only what `isInexactNumberText` can keep: it must never miss one, and may match too much only rarely.

### US-2574 to US-2576

- `installLoadedEditor` in `host-transfer.ts` is used by all switch strategies: a closed page or a page that moved on disposes the new editor. When the
  old document changed during the load, the new editor is disposed, the question comes, and the load runs again, so the new editor never shows an
  older text. A reused folder editor is never disposed.
- The image page tries its cached copy when a web address does not load. The larger EDC2-3 stays "not now".
- The current match is marked after every render that has a highlight; the view scrolls only when the search moved, not when the file or the theme
  changed.

## Order

US-2573 and US-2571 (different files, `GridCodec.ts` only in US-2571), then US-2572, then US-2574 to US-2576 together.

## Notes

### 2026-12-24

- No decision D1-D6 of the review applies here.
- av-grid is out of scope: `C:\projects\av-grid` is not changed.
- Not in scope, still in the backlog: Ctrl+S in an open cell editor, columns added from the grid menu, Edit Columns on array rows, undo.

### Changes to the design during planning

- **Short rows:** the rule holds for records that the file has. A new CSV row gets a field for every column, as before.
- **CSV fields are not a `SourceList`:** they have no gaps, only the delimiter between them. An irregular record is read by `readCsvRecord`, because
  `csvToRecords` trims and guesses the line break again when it gets one record alone.
- **Row keys:** `newRow(rowKey)` gets the key, because "this row is a plain value" follows it.
- **Renames** are inferred: `serialize` is not told about them. When every value is still at its place, only the keys changed.
- **Speed:** a piece that is exactly what `JSON.stringify` writes is accepted without reading it again.
- **1,000 columns:** more of them make search and filtering take many seconds (50,000 rows: 9 s for 2,000 columns, 30 s for 5,000). Keys of the sampled
  rows and all CSV columns are never left out.
- **Editor switch:** when the old document changed during the load, the question comes and the load runs again (`replaceMainEditor`).

### Result

- All bugs still existed and were reproduced by the new tests on the unfixed code, for the expected reason; the tests pass now, also against a
  production build (12 of the Grid tests).
- **Beyond the tests:** a fuzz with random texts and random edits (JSON and JSONL: 5 seeds of 20,000 texts; CSV: 11 seeds of 40,000) compares every write
  with the source bytes and with the meaning of the old writer. Eleven more files were edited and compared byte by byte in the dev app. The scripts were
  throwaway and are described in the task documents.
- **Speed in the app window** (43 MB, 380,000 rows, one cell edited; before / after):

  | File | Open | First edit | Second edit |
  |---|---|---|---|
  | JSON on one line per row | 1.4-2.5 s / 1.3-1.6 s | 620-640 ms / 515-790 ms | 575-720 ms / 350-410 ms |
  | CSV, most fields quoted | 3.9-4.4 s / 3.8-4.5 s | 246-265 ms / 254-270 ms | 242-250 ms / 190-198 ms |

  Slower than before (measured in node, about 50 MB): the first write of a pretty-printed JSON file (median 1.25 times) and each write of a JSONL file that
  `JSON.stringify` did not write (about 0.3 s more). Memory after a write of pretty-printed JSON is a third of what it was.
- **Found and fixed on the way:** a plain JSONL value cleared by a script lost its line; the default `,` of an empty CSV page was saved like a decision;
  JSON with 16- and 17-digit decimals opens 2 to 7 times faster.
- **Decisions made in the owner's place:** a changed quoted CSV field stays quoted; a deleted row takes the empty lines before it; moving columns
  writes the new order with the next change, as before; after all rows of a JSON file are deleted, new rows get four spaces.
- **Not checked:** the notice line in Log View for more than 1,000 columns; Linux.
- Known limits are in the [backlog](../tasks/backlog.md#follow-ups-from-epic-276-grid-source-text).
