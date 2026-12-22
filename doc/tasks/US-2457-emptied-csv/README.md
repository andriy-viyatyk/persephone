# US-2457: An emptied CSV stays a valid file

Epic: [EPIC-254](../../epics/EPIC-254.md). Source: the backlog line "Deleting all rows of a CSV in the Grid writes
`undefined` as the file text" (found during [US-2448](../US-2448-grid-keeps-columns/README.md)). EDC-3 stays out of scope.

## Goal

Deleting every row of a CSV in the Grid leaves a valid file: the header line when the CSV has a header row, else an
empty file. The columns stay, and the next edit keeps the header.

## Background

All checks below are code traces (nothing was run in the app). The tests must first fail on the unfixed code.

### The bug

- `csvCodec.serialize` (`src/renderer/editors/grid/formats/csv-codec.ts`) returns `rowsToCsvText(...)`.
- `rowsToCsvText` is av-grid's (2.14.1, re-exported by `src/renderer/uikit/DataGrid/index.ts`). It returns `undefined`
  when there are no rows **or** no columns. Its own type says `string | undefined`.
- `editors/grid` is not a strict folder, so the declared `: string` of `serialize` is not enforced.

The backlog wording is not exact. The **JavaScript value** `undefined` becomes the host content. Then:

1. `ContentHostSlot` arms its echo guard with `undefined`, but the subscription passes `content ?? ""`. The guard does
   not match, so the Grid re-parses `""` and runs `initEmptyPage`: one blank row and one column `a`. The header is gone
   from the screen. **The next edit writes a file with header `a`: the real header is destroyed.**
2. Ctrl+S on a UTF-8 file fails with a warning (`Buffer.from(undefined)` throws). The disk keeps the old rows. The
   literal text `undefined` does not reach a UTF-8 file.
3. The hot-exit cache write throws too, and `doSaveModifications` (`TextFileIOModel.ts`) then leaves
   `isSavingModifications` true, so later edits of that page are not cached.

The fix at point 1 removes all three.

### What is written, per format

| Grid format, all rows removed | Today (host content) | After the fix |
|---|---|---|
| CSV with header row, any delimiter | `undefined` | header line + `\n` |
| CSV without header row, any delimiter | `undefined` | empty text |
| CSV, all **columns** removed (Ctrl+A, Ctrl+Shift+Delete) | `undefined` | empty text |
| JSON (also a single-object file) | `[]` | unchanged |
| JSONL | empty text | unchanged |

Ways to remove rows: `Ctrl+Delete` on a selection, the context menu, and the facade `deleteRows`. All reach
`scheduleSerialize`, so all are fixed at the codec.

- **Cut and the plain Delete key** only clear cells (`deleteRange`). Rows stay (`name,city\n,\n`). Not this bug.
- **Filtered, then deleted:** only visible rows go. Hidden rows are written as usual. The empty case happens only when
  the filter matches every row.

### What happens after the fix

- **Right after deleting:** the content is a string, so the echo guard consumes it. No re-parse. Columns stay.
- **Grid -> Text -> Grid, or session restore, header CSV:** `csvCodec.parse` gives zero records and `columnOrder` from
  the header line. `detectColumns([], columnOrder)` builds the columns. `GridColumnSettings.apply` adds remembered order,
  widths and hidden flags. av-grid accepts columns with no rows (its unknown-column check needs at least one row).
- **Adding a row:** the `+ add row` button (`.avg-add-row`) or Ctrl+Insert. The file becomes `name,city\n,\n` and the
  header is kept. **No second fix and no EDC-3 is needed.**
- **Reopening the file later:** the header option is off by default, so the header line shows as one data row. Nothing is
  lost. Turning the option on gives zero rows with the right columns. Same as for any header CSV.
- **Headerless CSV:** after a switch or reopen an empty file shows the blank page with column `a`. An empty file holds no
  column information, so nothing is lost.
- **Remembered columns:** parsing never records or forgets settings (US-2448). Settings for keys that are not detected
  are skipped, not deleted.
- **Undo:** the Grid has no undo, and the Text editor built on a later switch starts a new undo history. Unchanged. The
  user can still close without saving.

### Other callers

`csv-codec.ts` is the only caller of `rowsToCsvText` in `src/`. av-grid's copy path does not call it, and with zero rows
there is no selection to copy. There is no Grid export.

## Implementation plan

Write the tests first (see Tests), run them on the unfixed code, record the failures here, then:

- [x] `src/renderer/editors/grid/formats/csv-codec.ts`: the codec owns the text of an empty table. Import `recordsToCsv`
  with `rowsToCsvText` from `../../../uikit/DataGrid` (**not** the one in `core/utils/csv-utils`, which is
  `csv-stringify`). It is the writer `rowsToCsvText` uses inside, so quoting, delimiter, `\n` and the final newline
  are the same by construction.

Before:

```ts
serialize(rows: readonly unknown[], columns: readonly Column[], options): string {
    return rowsToCsvText(rows, [...columns], options.csvWithColumns, options.csvDelimiter);
},
```

After:

```ts
serialize(rows: readonly unknown[], columns: readonly Column[], options): string {
    if (!columns.length) return "";
    if (!rows.length) {
        // rowsToCsvText has no text for an empty table; a header row must survive it.
        if (!options.csvWithColumns) return "";
        return recordsToCsv([], columns.map((_, index) => String(index)), {
            headerNames: columns.map((column) => column.name ?? String(column.key)),
            delimiter: options.csvDelimiter,
        });
    }
    return rowsToCsvText(rows, [...columns], options.csvWithColumns, options.csvDelimiter) ?? "";
},
```

- [x] `scripts/typecheck-strict.mjs`: add `"src/renderer/editors/grid/formats"` to `strictDirectories`, so that
  TypeScript rejects a `string | undefined` returned from a codec. Run `npm run typecheck`. Fix declared types only if
  it reports errors (none expected from reading the four files).
- [x] `assets/guides/editors/grid.md`, after the paragraph about inserting and deleting rows: "Deleting every row of a
  CSV with a header row keeps the header line; without a header row the file becomes empty." Run `npm run guides:check`.
- [x] `doc/tasks/backlog.md`: remove the whole "Deleting all rows of a CSV in the Grid ..." entry. Nothing of it is left
  for EDC-3; the rest of EDC-3 is already tracked in the review.

## Tests

New file `integration-test/tests/editors/grid/emptied-csv.test.mjs` (area `editors/grid`). Reuse `open` from
`tests/helpers/pilot-helpers.mjs` and `closePage` from `../helpers.mjs`. Copy the small local helpers of
`columns-kept.test.mjs` (`switchTo`, `editCell`, `save`, `headerOn`, `cell`). Do not use its `textEdit`, which waits for
rows. Read files with `ctx.callText('fs.read', [path])` and compare the **exact** text.

"Delete all" = click a data cell, `pressKey('Escape')`, `pressKey('Control+a')`, `pressKey('Control+Delete')`, then wait
for `rowCount === 0`. "Add a row" = click `[data-name="grid-editor-grid-csv"] .avg-add-row`.

| Test | The user does | Expected |
|---|---|---|
| `Deleting every row of a header CSV keeps the header in the file` | Opens `people.csv` (`name,city` + 2 rows) in the Grid, header on, delete all, Ctrl+S | rowCount 0; columns `name,city`; file is exactly `name,city\n` |
| same test, continued | switches to Monaco and back, adds a row, types `z` in `name`, Ctrl+S | columns `name,city` after the return; file is exactly `name,city\nz,\n` |
| `An emptied semicolon CSV keeps its quoted header` | `"last;first";city` + 1 row, header on, delete all, Ctrl+S | file is exactly `"last;first";city\n` |
| `Deleting every row of a headerless CSV empties the file` | `a1,b1\na2,b2\n`, header off, delete all, Ctrl+S, then adds a row, Ctrl+S | file is `''`, columns stay `a,b`; then `,\n` |
| `A script that deletes every row leaves the header` | header CSV, header on, `editor.deleteRows(<all rowKeys>)` through `ctx.app.pages[id].editor`, then saves | file is exactly `name,city\n` |

Expected failure on the unfixed code, in every test: `rowCount` returns to 1 with the single column `a`, so the wait for
0 rows times out (the script test: the same). If Ctrl+S is reached, the save fails and the file keeps the old rows.

If focus leaves the Grid after the delete and Ctrl+S does nothing, click a column header first; record that here.

Run: `npm run test:ui -- --area editors/grid`.

Run on the unfixed code (`--area editors/grid`, the runner does not accept a single module): 30 passed, 4 failed,
all four new tests at the wait for 0 rows:

```
FAILED — Deleting every row of a header CSV keeps the header in the file — ... wait for callback — Timed out after 10000 ms waiting for callback; last value: 1
FAILED — An emptied semicolon CSV keeps its quoted header — ... last value: 1
FAILED — Deleting every row of a headerless CSV empties the file — ... last value: 1
FAILED — A script that deletes every row leaves the header — ... last value: 1
```

After the fix: 34 passed, 0 failed, in two runs. The script test clicks a column header before Ctrl+S, because a script delete leaves
the keyboard outside the Grid.

## Concerns (decided)

- **Fix in the codec, not in the model.** The codec turns rows into text. A check in `GridEditor` or a change in av-grid
  is not needed.
- **`ContentHostSlot` is not changed.** Its `?? ""` only matters for a non-string content, which the types now forbid
  for the CSV codec.
- **`isSavingModifications` without `try/finally`** is a real weakness, but it needs a failing write to show. Not part of
  this task; recorded as a backlog line.
- **JSON `[]` and empty JSONL** carry no column names, so columns are gone after a switch. That is the format, not data
  loss.
- **A single-column CSV** with one blank added row writes an empty line, which the parser skips. Existing behavior, not
  part of this task.
- No `window.persephone` change, so no bridge bump. No new messages.

## Acceptance criteria

- [x] An emptied header CSV saves as the header line only, with `,`, `;` and quoted names.
- [x] An emptied headerless CSV saves as an empty file.
- [x] Columns stay on screen and survive Grid -> Text -> Grid for a header CSV; an added row keeps the header.
- [x] No save warning; the text `undefined` never appears.
- [x] `editors/grid` UI tests, typecheck, lint and `guides:check` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/grid/formats/csv-codec.ts` | text for an empty table |
| `scripts/typecheck-strict.mjs` | `editors/grid/formats` becomes strict |
| `integration-test/tests/editors/grid/emptied-csv.test.mjs` | new |
| `assets/guides/editors/grid.md` | one sentence |
| `doc/tasks/backlog.md` | remove the fixed entry; add the failed-cache-write line |

No change: `GridEditor.ts`, `GridColumnSettings.ts`, `json-codec.ts`, `jsonl-codec.ts`, `GridCodec.ts`, `grid-utils.ts`,
`GridBodyView.ts`, `GridEditorFacade.ts`, `content-host-slot.ts`, `uikit/DataGrid/*`, the developer docs.
