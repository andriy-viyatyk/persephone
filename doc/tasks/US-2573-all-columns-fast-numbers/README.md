# US-2573: Columns of every row; a fast test for exact numbers

**Status:** Done (2026-12-24)
**Epic:** [EPIC-276](../../epics/EPIC-276.md)
**Findings:** EDC2-B3, EDC2-B7 ([report](../../reviews/code-review-2026-12-24/08-editors-content.md))

## Goal

The Grid and the log view grid get the columns of every row, not only of the sampled rows. A file with very many
different keys does not freeze the app. The test that decides whether a JSON text needs the exact-number reviver
no longer matches ordinary 16- and 17-digit decimals.

## Background

### Columns (`src/renderer/editors/grid/utils/grid-utils.ts`)

- `detectColumns(data, columnOrder)` samples rows: index < 200, index >= length - 200, and every
  `middleStep = |trunc((length - 400) / 600)|`th row (all rows when `middleStep` is 0). Keys, types and widths come
  from the sample, so a key that only unsampled rows have is not shown.
- Callers: `getGridDataWithColumns` in `formats/json-codec.ts`, `formats/jsonl-codec.ts`, `formats/csv-codec.ts`
  (CSV passes every header key as `columnOrder`) and `log-view/items/GridOutputView.ts`.
- `detectColumnWidth(rows, key, name)` (av-grid) reads only the first 100 rows that it is given.

### av-grid 2.16.1 and late keys (checked in `C:\projects\av-grid\src\validate.ts`, not changed)

- It does **not** reject a column that only a late row carries. `validateColumns` checks the first 50 rows
  (`INFERENCE_SAMPLE`) and then scans the rest (`anyRowHasKey`) before it fails. No Persephone fix is needed.
- That scan costs (index of the first row with the key) per column, only at grid creation or for new columns
  (current columns are exempt).

### Cost of many columns (measured: node + happy-dom, bundled av-grid)

| Rows | Late keys | Grid create | Search with no match |
|------|-----------|-------------|----------------------|
| 50,000 | 500 | 0.1 s | 0.2 s |
| 50,000 | 1,000 | 0.4 s | 0.7 s |
| 50,000 | 2,000 | 0.7 s | 9 s |
| 50,000 | 5,000 | 2 s | 30 s |
| 50,000 | 10,000 | 3 s | not finished |

So "all columns, no limit" freezes the app: 50,000 rows with one unique key each would give 50,001 columns. Today
such a file shows only the keys of about 1,000 sampled rows, silently. `exactColumns` (`exact-numbers.ts`) is also
rows × columns when nothing is exact.

**Bound:** `MAX_COLUMNS = 1000`. A key of a sampled row or of `columnOrder` is always a column (as today, so nothing
that is shown today disappears, and no CSV column is ever dropped). A key that only unsampled rows have is added, in
file order, while the column count is below 1,000. The other keys are counted and the footer says so. The data is
not touched: JSON and JSONL write whole row objects.

This is a limit on the epic's goal "every JSON/JSONL column is shown": it holds up to 1,000 columns.

### Exact numbers (`utils/exact-numbers.ts`)

`parseExactJson` runs the reviver when `MAY_BE_INEXACT` matches the whole text. Today `/\d(?:\.?\d){15}|…/`
matches any 16 digits, so `137.00000000000003` turns the reviver on. `isInexactNumberText` can keep only:
integers of 16+ digits, texts with 18+ significant digits, and texts that become `Infinity` or `0` (3-digit
exponent, or hundreds of digits).

## Design

### Owner of each rule

| Rule | Owner |
|------|-------|
| Which keys are columns, their type and width, the bound | `detectColumns` (`grid-utils.ts`) |
| Number of keys that are not shown | `unlistedColumnCount(rows)` (`grid-utils.ts`), a `WeakMap` keyed by the data array |
| Which texts may hold an inexact number | `MAY_BE_INEXACT` (`exact-numbers.ts`) |

The `WeakMap` keeps both codecs unchanged (they belong to US-2571): `parsed.rows` is the array that they gave to
`getGridDataWithColumns`.

### `detectColumns` (tested draft)

```ts
const WIDTH_ROWS = 100;
/** About what the sample alone could give. More columns make search and filtering take many seconds. */
const MAX_COLUMNS = 1000;
const unlisted = new WeakMap<object, number>();

export function unlistedColumnCount(rows: unknown): number {
    return (rows && typeof rows === "object" && unlisted.get(rows)) || 0;
}

interface ColumnInfo {
    column: Column;
    listed: boolean;                                 // in `columnOrder` or in a sampled row
    typed: boolean;                                  // the sample has a value
    sample: ReturnType<typeof newColumnTypes>;
    rest?: ReturnType<typeof newColumnTypes>;        // unsampled rows, only while the sample has no value
    carriers: any[];                                 // up to WIDTH_ROWS of those rows
}
```

- One loop over **all** rows (skip non-objects as today). Push sampled rows to `sampledRows`. For each
  `Object.keys(row)` key: get or create its info (the `Map` keeps first-appearance order); set `listed` when the
  row is sampled; when the row is not sampled and `typed` is true, continue; skip `null`/`undefined` values; count
  into `sample` (and set `typed`) or into `rest` (and push the row to `carriers` while shorter than `WIDTH_ROWS`).
- `count(types, row, key, value)` holds today's type rule (`number` or `isExactNumber`, `string`, `boolean`, else
  string). Ask `isExactNumber` only for a string value.
- After the loop:

```ts
const all = [...infos.values()];
let room = MAX_COLUMNS - all.filter((info) => info.listed).length;
const shown = all.filter((info) => info.listed || room-- > 0);
if (shown.length < all.length) unlisted.set(data, all.length - shown.length);
```

- Type and width of a shown column: when `typed || !rest`, from `sample` and `sampledRows` (today's result, so
  ordinary files do not change); else from `rest` and `carriers`. This also covers a key that the sample has only
  as `null`.

**Column order:** first appearance in the file (`columnOrder` first). Today it is the order of discovery in the
sample, which is the same whenever every row is sampled. It matches the rule of `GridColumnSettings.apply` ("right
after its predecessor in the file").

Array rows give the keys `"0"`, `"1"`, …; `null` and primitive rows are skipped. Plain values of JSON/JSONL are
already `{ value }` rows (`wrapPlainRows`), so a late plain value in a list of objects now gets its `value` column.

### `exactColumns`

One pass over the rows instead of one per column; same signature.

```ts
export function exactColumns(columns: Column[], rows: readonly unknown[]): Column[] {
    const kept = new Set<string>();
    for (const row of rows) {
        if (row && typeof row === "object") exactKeys.get(row)?.forEach((key) => kept.add(key));
    }
    if (!kept.size) return columns;
    return columns.map((column) => (kept.has(String(column.key)) ? exactColumn(column) : column));
}
```

`ColumnsOptions.updateColumns` calls it once per column. Change it to build the whole list first (`existing?.sortValue
? exactColumn(next) : next`) and call `exactColumns(list, this.writtenRows)` once.

### `MAY_BE_INEXACT`

```ts
// before
const MAY_BE_INEXACT = /\d(?:\.?\d){15}|\d[eE][+-]?\d{3}/;
// after
/**
 * Cheap test: only such a text can hold a number that a double cannot. A number starts the text or follows
 * "[", ",", ":" or white space, so digits inside most strings are not looked at. In order: 16+ integer digits or
 * 18+ digits from a first non-zero one; "0." with 200+ zeros or 18+ significant digits; a 3-digit exponent.
 * Every repeat is bounded: an unbounded one overflows the RegExp stack on a long run of digits.
 */
const MAY_BE_INEXACT = /(?:^|[[,:\s])-?(?:[1-9](?:\d{15}|(?:\.?\d){17})|0\.(?:0{200}|0{0,199}[1-9]\d{17})|\d{1,16}(?:\.\d{1,250})?[eE][+-]?\d{3})/;
```

Proof (throwaway script):

- 6,000,000 random number texts, 3,055,050 of them inexact by `isInexactNumberText`, each inside a small JSON
  text (root, array, object, spaces, line breaks, nested): **0 misses**.
- 2,000,000 doubles below 1e15, printed as JavaScript, with exponent below 1e-4, and with 17 significant digits
  (`G17`): 0 matches (today about every one with 16 digits matches).
- No match: `137.00000000000003`, `0.30000000000000004`, `1.2345678901234567e-7`, `0.0000012345678901234567`,
  `"12345678901234567890"`, `"3e4567ab"`. Match: `1234567890123456789`, `5e-324`.
- Accepted false matches (they only cost speed): 16+ digit integers that a double holds, 3-digit exponents
  (`1e+300`), and such digits after a space or comma inside a string.
- 10 MB inputs (digit run, base64 string, zeros, "1." repeated, commas, spaces): at most 130 ms each, no stack
  overflow. The first draft with unbounded `\d+` did overflow.

### Performance (node 24, bundled codecs, median of 5, about 50 MB)

| File | Rows | Parse today | Parse with the draft | `detectColumns` today / draft |
|------|------|-------------|----------------------|-------------------------------|
| short numbers, JSON | 461,687 | 0.80 s | 0.76 s | 7 / 33 ms |
| short numbers, JSONL | 461,687 | 0.96 s | 1.01 s | 8 / 36 ms |
| 16/17-digit decimals, JSON | 384,991 | 3.71 s | 1.80 s | 21 / 84 ms |
| 16/17-digit decimals, JSONL | 384,991 | 3.19 s | 0.81 s | 6 / 32 ms |

Collecting keys from every row costs about 30-60 ms on 400,000 rows, inside the noise of the parse time. On the
whole long-decimal JSON text the new test itself takes 0.3 s (it reads to the end; today's stops at the first
value and then pays the reviver).

### Telling the user

- `GridEditorState`: new view field `unlistedColumnCount: number` (default 0, not in the persisted list).
- `reparseRows`: set it from `unlistedColumnCount(parsed.rows)`; set 0 in the encrypted branch. Do not set it in
  `setRows` (Edit Columns passes a new array there).
- `GridEditorView.selectGridFooter` includes it; `getVisibleRowsLabel` (`GridBodyView.ts`) appends
  ` · ` + `t("editors.gridColumnsNotShown", { count })` when it is above 0.
- `src/shared/i18n/en/editors.ts`: `gridColumnsNotShown: { message: { one: "{count} column not shown", other:
  "{count} columns not shown" }, note: "Grid status bar, after the row count. The data has more columns than the
  Grid shows." }`.
- `GridOutputView`: when the entry gives no `columns` and the count is above 0, show the same text in a small line
  under the grid (`createTextElement`, `data-name="log-grid-unlisted"`).

### `wouldOverwriteUnlisted` (`ColumnsOptions.ts`)

**Not dead, keep it.** Keys can still be missing from the popover: keys above the bound, and keys that an outside
change of the file added while the popover was open. Only change its comment: replace "column detection samples
large data" with "keys above the column limit, or added by an outside change".

## Implementation plan

- [x] Write the UI tests below first; run them and see tests 1 and 2 fail.
- [x] `grid-utils.ts`: the new `detectColumns`, `unlistedColumnCount`.
- [x] `exact-numbers.ts`: `MAY_BE_INEXACT` and its comment; `exactColumns`.
- [x] `ColumnsOptions.ts`: one `exactColumns` call in `updateColumns`; the comment of `wouldOverwriteUnlisted`.
- [x] `GridEditor.ts`, `GridEditorView.ts`, `GridBodyView.ts`, `GridOutputView.ts`, `en/editors.ts`: the count.
- [x] `assets/guides/editors/grid.md`: see below.
- [x] `npm run typecheck`, `npm run lint`, run the three new tests.
- [x] At completion: translate `gridColumnsNotShown` into every pack in `assets/languages/`.

US-2571 also edits `GridEditor.ts` (`newRow`); the changes are in different places.

## UI tests

New file `integration-test/tests/editors/grid/all-columns.test.mjs` (open a fixture file directly in the Grid, as
`openDirect` in `columns-kept.test.mjs` does). Sample rule for 3,000 rows: indexes < 200, >= 2800, and indexes
divisible by 4. Indexes **1501** and **2207** (file lines 1502 and 2208) are skipped.

**1. `A column that only rows outside the sample have is shown and keeps its type`**
- File `late.jsonl`: 3,000 lines `{"t":<i>,"msg":"m<i>"}`; lines at index 1501 and 2207 also have
  `"error_code":500` and `"error_code":503`.
- Wait for `editor.rowCount` 3000. Expect `editor.columns` keys `["t","msg","error_code"]`.
- `editor.setSearch("503")`; wait for `visibleRowCount` 1. Before the fix this finds nothing.
- (Implemented with 7001 and 7003 instead of 500 and 503, and the edit writes 7004: a search for "503" also
  matches `t` 503, 1503 and 2503. The files are `*.grid.jsonl` / `*.grid.json`, so they open in the Grid; tests 2
  and 3 click a cell before Ctrl+S, because `editor.editCell` does not give the page focus.)
- Edit the `error_code` cell of the displayed row with the keyboard (click, F2, Ctrl+A, `504`, Enter). The cell
  editor is used because `editor.editCell` does not apply the column type.
- Save with Ctrl+S. Expect line 2208 to be exactly `{"t":2207,"msg":"m2207","error_code":504}` (no quotes around
  504) and line 1502 to be exactly `{"t":1501,"msg":"m1501","error_code":500}`.

**2. `Columns above the limit are counted in the status bar and stay in the file`**
- File `many.jsonl`: 3,000 lines `{"t":<i>}`; the first 1,200 skipped indexes (200 <= i < 2800, i % 4 != 0) also
  have `"u<n>":<n>`, n = 0..1199.
- Expect `editor.columns` length 1000, first `t`, second `u0`, last `u998`.
- Expect the text of `.records-count` to be `3000 rows · 201 columns not shown`.
- `editor.editCell("t", <first row key>, 9999)`, save. Expect the file to still contain `"u1199":1199` and the
  first line to be `{"t":9999}`.

**3. `Long numbers stay exact`** (a guard; it also passes today)
- A UI test cannot show the speed change, only that nothing is lost. File
  `[{"a":1.000000000000000001,"b":1e400,"c":9007199254740993,"d":0.30000000000000004,"n":"x"}]`.
- Edit `n` to `y` with `editor.editCell`, save. Expect the file text to contain `1.000000000000000001`, `1e400`,
  `9007199254740993`, `0.30000000000000004` and `"y"`.

### Existing tests

No existing test needs a change: files with every row sampled give the same columns, types, widths and footer.

## Results

- Before the fix: test 1 failed (columns were `t`, `msg`), test 2 failed (1 column instead of 1,000), test 3 passed.
- After the fix: all three passed, each run alone.
- Regex proof on the real file: 3,000,000 number texts, 1,527,521 inexact, 0 misses; 4,000,000 printed doubles
  (|v| < 1e15 and 1e-6..1e6), 0 matches; 10 MB inputs at most 190 ms, no overflow.
- 50 MB bench, real codecs in node, committed version → new, parse (median of 5; the machine was busy): short JSON
  0.95-1.35 s → 0.74-1.43 s, short JSONL 0.91-0.95 s → 0.93 s (one run 1.9 s), long JSON 8.4 s → 1.2 s, long JSONL
  4.8 s → 1.7 s. Column detection with row registration: 75-150 ms → 100-250 ms.
- Not checked: the log view notice (`log-grid-unlisted`), and timings in the app window.

## Guide changes

`assets/guides/editors/grid.md`:
- "Data and editing": add "The columns are the keys of all rows, in the order in which they first appear. A file
  with more than 1,000 different keys shows the first 1,000 or so; the status bar says how many columns are not
  shown. Their values stay in the file."
- Replace the last paragraph ("JSON objects must have consistent enough properties …") with "Rows do not need the
  same properties; a missing property is an empty cell."

## Concerns

- **Limit against the epic goal.** 1,000 is chosen because the sample alone could already give about that many.
- **Search on wide files stays slow** when the sample itself has many keys (unchanged): 400,000 sparse rows with
  1,000 columns took 10-60 s for a search with no match. A search fix belongs to av-grid, which is out of scope.
- **Many late keys that first appear near the end** make the grid creation slower (av-grid's scan): 6.7 s for
  1,000 keys that start at row 388,000 of 400,000; 0.6 s for 20 keys. Accepted: today those columns are hidden.
- Measurements are from node, not from the app window.

## Acceptance criteria

- A key that any row has is a column (up to 1,000 columns); its type and width come from the rows that have it.
- With more keys, the status bar says how many are not shown, and saving keeps them.
- No CSV column is ever left out.
- `MAY_BE_INEXACT` does not match ordinary doubles below 1e15; large integers and long decimals stay exact.
- Opening a 50 MB file is not slower.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/grid/utils/grid-utils.ts` | all keys, late types and widths, bound, count |
| `src/renderer/editors/grid/utils/exact-numbers.ts` | new test; one-pass `exactColumns` |
| `src/renderer/editors/grid/components/ColumnsOptions.ts` | one `exactColumns` call; comment |
| `src/renderer/editors/grid/GridEditor.ts` | `unlistedColumnCount` state |
| `src/renderer/editors/grid/GridEditorView.ts`, `GridBodyView.ts` | footer text |
| `src/renderer/editors/log-view/items/GridOutputView.ts` | notice line |
| `src/shared/i18n/en/editors.ts` | `gridColumnsNotShown` |
| `assets/guides/editors/grid.md` | two passages |
| `integration-test/tests/editors/grid/all-columns.test.mjs` | new, three tests |

No change: `grid/formats/*` (US-2571, US-2572), `GridColumnSettings.ts`, `uikit/DataGrid`, av-grid.
