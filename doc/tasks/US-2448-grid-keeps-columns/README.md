# US-2448: The Grid never loses columns or renamed values

Epic: [EPIC-253](../../epics/EPIC-253.md). Findings EDC-B1, EDC-B3 and refactoring EDC-1 of
[the 2026-12-21 review](../../reviews/code-review-2026-12-21/08-editors-content.md).

## Goal

Opening, switching or editing a CSV in the Grid never removes or reorders a column, and renaming columns in Edit
Columns never loses values.

## Background

All code is in `src/renderer/editors/grid/`. Both findings exist as described (code trace; the filter and the rename loop
were also re-stated in a node script: settings `[a]` against detected `a,b,c` gives `[a]`; swapping `a`/`b` on
`{a:1,b:2}` gives `{a:1}`; shifting `a->b->c` gives `{c:1}`). Nothing was run in the app; the tests below must first fail.

### EDC-B1 trace

- `GridEditor.buildColumns` maps over the **remembered settings**, so a detected column the settings do not name is
  dropped. `csvCodec.serialize` (`rowsToCsvText`) writes only the columns it is given.
- Direct open (`buildEditorById` -> `createEditorFromContentHost`): `adoptHost` + `bootstrapFromHost` on an empty host ->
  `reparseRows("")` -> `initEmptyPage` -> `setRows` stores the placeholder column `a` as a setting. `restore()` then
  loads the file, re-adopts, and `buildColumns` filters `a,b,c` to `a`.

### A second source of recorded settings (not in the review)

av-grid calls `onColumnsChange` for **programmatic** column sets too, not only for user actions.
`GridBodyView.updateDataGrid` calls `invalidatePushed()` and pushes `state.columns` on every projection; av-grid's
`setColumns` then calls `onColumnsChange` with **that same array** (its `S()` helper returns the input array when the
order does not change). So removing the record in `setRows` is not enough: `GridEditor.onColumnsChange` must ignore an
argument that is identical (`===`) to `state.columns`. Every user action (resize, drag reorder, add, delete, Edit Columns)
and every facade path passes a new array.

### A related reset (not in the review)

`adoptHost` subscribes to delimiter/header changes **before** `mirrorHostSettings` applies the saved values. For a saved
header row or non-comma delimiter, applying them fires that subscription with `resetColumns = true`, which today throws
away the remembered column settings (hidden columns, widths, order) on every switch or restart. Consequence for testing:
trigger 3 of the finding reproduces only with the header option **off** (the default) and a comma file.

### What the CSV writer keeps (no fix needed)

Hidden is a flag (`Column.hidden`), not absence. `onColumnsChange` reports `options.columns`, which includes hidden
columns, and `rowsToCsvText` writes every column it receives. Hidden columns are written. A column deleted in Edit
Columns or with Ctrl+Shift+Delete is removed from the rows, so it is not detected again.

### Column order

The CSV writer writes columns in display order (drag reorder reaches the file on the next edit; unchanged here). So a new
column must **not** simply go to the end: a column added in the middle of the file in Text would be moved to the end of the
file by the next cell edit. Rule (a deliberate change to the review's "remembered first, then new ones"): remembered
columns keep the remembered order; each unknown detected column is inserted directly after its predecessor in the file
(at the start if it is first). With no user reorder this is exactly the file order.

### Headerless CSV beyond 1000 rows (same class, include)

`detectColumns` samples only about 1000 rows. `csvCodec.parse` passes `columnOrder` only for a header CSV, so in a large
ragged headerless file a column that exists only in unsampled rows is not detected, and the writer drops it. The codec
already computes all letters; return them as `columnOrder`.

### Edit Columns: a second loss path (not in the review)

Adding a column in Edit Columns puts its key in no row, and `grid.setColumns` then throws `Unknown column` (av-grid
accepts only keys that are already columns, or that some row carries). If the same Apply renames a column, the rows are
already rewritten when it throws, and the queued serialize writes the old column set: the renamed column is written
empty. The rewrite must therefore create every new key in every row.

## Design

| Rule | Owner |
|------|-------|
| What is remembered about columns, and that it can never remove or move data | new `grid/GridColumnSettings.ts` |
| Only user actions record settings | `GridEditor.onColumnsChange` (echo check), `setDelimiter`, `toggleWithColumns` |
| Rewriting a row's keys for rename/delete/add | `rewriteRowKeys` in `grid/utils/grid-utils.ts` (the only rename logic; the facade has no rename) |
| Which columns a headerless CSV has | `grid/formats/csv-codec.ts` |

Persisted shape `editorSettings["grid-*"].columns` (`key, name?, width?, hidden?, dataType?, filterType?`) does not
change. Older stored settings load through the same `toColumnSetting` narrowing, including `resizible` descriptors from
`promoteLegacyGridSettings`. A wrongly remembered placeholder `[{key:"a",name:"a",dataType:"string",width:100}]` shows
all columns (the others are inserted around `a`). Accepted: it can keep width 100 / type "string" on a real column `a`;
it cannot be told apart from a user's own setting and it only affects display and typing, so no migration.

## Implementation plan

Write the tests first (see Tests), run them on the unfixed code, record the failures here, then:

### 1. New `src/renderer/editors/grid/GridColumnSettings.ts`

- [x] Move `GridColumnSetting` (with its doc comment) and `toColumnSetting` from `GridEditor.ts`.
- [x] Add the class:

```ts
export class GridColumnSettings {
    private settings: GridColumnSetting[] = [];

    load(saved: readonly GridColumnSetting[]): void { this.settings = saved.map(toColumnSetting); }
    snapshot(): GridColumnSetting[] { return this.settings; }
    /** Only for a user's own column action. Never call it from a parse. */
    remember(columns: readonly Column[]): void { this.settings = columns.map(toColumnSetting); }
    /** The user redefined the columns (CSV delimiter or header row). */
    forget(): void { this.settings = []; }

    /** Every detected column, never fewer. */
    apply(detected: Column[]): Column[] {
        if (!this.settings.length) return detected;
        const byKey = new Map(detected.map((c) => [String(c.key), c]));
        const placed = new Set<string>();
        const result: Column[] = [];
        // Remembered order. A setting whose key is not in the data is skipped (av-grid rejects it).
        for (const s of this.settings) {
            const column = byKey.get(s.key);
            if (!column || placed.has(s.key)) continue;
            placed.add(s.key);
            result.push(withFilterMode({ ...column, ...s } as Column, resolveFilterMode(s)));
        }
        // Unknown columns go after their neighbour in the file, so a write keeps the file's order.
        let previous: string | undefined;
        for (const column of detected) {
            const key = String(column.key);
            if (!placed.has(key)) {
                const at = previous === undefined
                    ? 0
                    : result.findIndex((c) => String(c.key) === previous) + 1;
                result.splice(at, 0, column);
                placed.add(key);
            }
            previous = key;
        }
        return result;
    }
}
```

Keep keys in `Map`/`Set` (safe for `__proto__`).

### 2. `src/renderer/editors/grid/GridEditor.ts`

- [x] Delete `buildColumns`, the moved declarations, and imports that become unused.
- [x] `_columnSettings` -> `private readonly columnSettings = new GridColumnSettings();`. In `mirrorHostSettings`:
  `this.columnSettings.load(saved.columns)` and `columns: this.columnSettings.snapshot()`.
- [x] Delimiter/header subscription: `this.reparseRows(content)`. Remove the `resetColumns` parameter of `reparseRows`
  and its doc paragraph; columns are `this.columnSettings.apply(data.columns)`.
- [x] `setRows`: delete `if (columnsChanged) this._columnSettings = columns.map(toColumnSetting);`. `initEmptyPage` is
  otherwise unchanged (the placeholder column stays on screen).
- [x] `onColumnsChange`:

```ts
onColumnsChange = (columns: Column[]): void => {
    // av-grid also reports the column set the view has just pushed to it: not a user action.
    if (columns === this.state.get().columns) return;
    this._pendingColumnKeys.clear();
    this.columnSettings.remember(columns);
    this.state.update((s) => { s.columns = columns; });
};
```

- [x] `setDelimiter`: return if the value equals `state.csvDelimiter`; else `this.columnSettings.forget()` before the
  state update. `toggleWithColumns`: `forget()` before the update. These are reached by the CSV Options popup and by the
  facade. Restoring saved options and delimiter auto-detection do not forget.

### 3. `src/renderer/editors/grid/formats/csv-codec.ts`

- [x] In the headerless branch of `parse`, after `const keys = columnLetters(...)`: `columnOrder = keys;`.

### 4. `src/renderer/editors/grid/utils/grid-utils.ts`: the one rename owner

- [x] Add:

```ts
export interface RowKeyChange {
    /** old key -> new key, only for keys that change */
    renames: ReadonlyMap<string, string>;
    /** keys of deleted columns that no remaining column takes over by keeping them */
    dropped: ReadonlySet<string>;
    /** new keys (renamed or added) every row must carry, or the grid rejects the column */
    required: readonly string[];
}

/** Built from the OLD row in one pass, so swaps and shifts cannot read each other's writes. */
export function rewriteRowKeys(row: any, change: RowKeyChange): any {
    if (!row || typeof row !== "object") return row;
    const targets = new Set(change.renames.values());
    const entries: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(row)) {
        const renamed = change.renames.get(key);
        if (renamed !== undefined) entries.push([renamed, value]);
        else if (!targets.has(key) && !change.dropped.has(key)) entries.push([key, value]);
    }
    const next: Record<string, unknown> = Object.fromEntries(entries);
    for (const key of change.required) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) next[key] = undefined;
    }
    return next;
}
```

Notes: key order is kept (JavaScript always lists integer-like keys first; CSV order comes from the columns).
`Object.fromEntries` defines `__proto__` as an ordinary property. A non-object row (`null`, a number) is returned
unchanged; today `{ ...row }` turns it into `{}`.

### 5. `src/renderer/editors/grid/components/ColumnsOptions.ts`

- [x] `updateRows`: build `renames` (live rows with `oldKey && oldKey !== newKey`), `dropped` (today's `deletedKeys`),
  `required` (`newKey` of live rows with `oldKey !== newKey`, which includes added rows). Return `rows` unchanged when
  all three and `changedTypes` are empty; else map each row through `rewriteRowKeys`, then run today's type conversion on
  `next[change.newKey]` (skip non-object rows).

Before:

```ts
for (const delKey of deletedKeys) delete newRow[delKey];
for (const change of changedKeys) {
    newRow[change.newKey] = newRow[change.oldKey];
    delete newRow[change.oldKey];
}
```

After: `const newRow = rewriteRowKeys(row, change);`

- [x] A rename onto the key of a column deleted in the same Apply replaces that column's values (`targets` in
  `rewriteRowKeys`). An added column whose key equals a key already in the data keeps showing that data (as today).
- [x] `validate`: also refuse, with the existing `"Duplicate key"` text, a **renamed** key that is not the `oldKey` of any
  popover row (live or `deleted`) but holds a value (`!== undefined`, own property) in some row of
  `this.gridModel.getRows()`. This is an unlisted key (possible in large JSON, where detection samples rows); renaming
  onto it would overwrite those values.
- [x] Widen `dropFiltersForModeChanges` to `dropStaleViewState(grid)`: drop filters of columns whose filter mode **or key**
  changed, and of deleted columns (matched on `oldKey`, before `setColumns`). If `grid.getSort()` names a renamed or
  deleted key, call `grid.setSort(undefined)` (it reports through `onSortChange`). Otherwise, after a swap, a filter or
  sort silently applies to the other column. Widths, hidden flags and formatters already follow the column (`existing` is
  found by `oldKey`).

### 6. Documentation

- [x] `assets/guides/editors/grid.md`, after "Column settings, filters, and sorting are remembered by column name.":
  remembered settings never hide data (a column they do not know is shown at its place in the file); changing the CSV
  delimiter or header row resets them; renaming in Edit Columns keeps the values and clears that column's filter and
  sort. Run `npm run guides:check`.
- [x] `doc/architecture/key-files.md`: add `GridColumnSettings.ts` to the "Grid editor model" row.

## Tests

New module `integration-test/tests/editors/grid/columns-kept.test.mjs`, close pages with `closePage` from `../helpers.mjs`.

`open` in `tests/helpers/pilot-helpers.mjs` opens a plain name (Monaco) and then calls `switchTo`, so the Grid always gets
a loaded host and never runs `initEmptyPage`. Tests 1 and 4-6 use a local `openDirect(ctx, file, content, editorId)`:
write the file, `ctx.app.pages.openFile(path)` with a `*.grid.csv` / `*.grid.json` name (the file matcher targets the Grid,
the same route as "Open with"), wait for `editor.id` and `rowCount > 0`. **No `switchTo`.**

Editing is done with real keys and no target: click the cell, `screen.pressKey('F2')`, `pressKey('Control+a')`,
`pressKey('z')`, `pressKey('Enter')`; save with `pressKey('Control+s')`, wait for `modified === false`, read the file with
`ctx.callText('fs.read', [path])`, compare all lines. "Text edit" below: `switchTo('monaco')`, set
`app.pages.findPage(id).content` with `ctx.script`, `switchTo('grid-csv')`.

| # | The user does | Expected | Why it fails today |
|---|---------------|----------|--------------------|
| 1 | Opens `data.grid.csv` (`name,city,age` + 2 rows) directly, edits one cell, saves | 3 columns; file has every column and row, same order, one cell changed | only column `a` |
| 2 | New Grid (CSV) page (`addEditorPage('grid-csv','csv','untitled.grid.csv')`), sees column `a`; Text edit with 3 columns; edits a cell | placeholder shown first; then `a,b,c`; page content keeps all three | only `a` after the return |
| 3 | `open` (text first) a comma CSV, hides column `b` in Edit Columns; Text edit appends a column; edits a cell, saves | the new column is shown; `b` still hidden and in the file | new column missing |
| 3b | `people.csv`, header `name,city`: CSV Options header on, hides `city`; Text edit inserts `age` between them; edits a `name`, saves | `city` still hidden after the return; file `name,age,city` in that order with all values | saved settings are reset on return, so `city` is visible again |
| 4 | `swap.grid.json` `[{"a":"1","b":"2","c":"3"}]`: Edit Columns, key `a`->`b`, `b`->`a`, Apply, save | `{"b":"1","a":"2","c":"3"}` (key order and values) | values of `b` lost |
| 5 | Header CSV `a,b,c`: shift `c`->`d`, `b`->`c`, `a`->`b` in one Apply, save | header `b,c,d`, data rows unchanged | values lost |
| 6 | Header CSV: in one Apply renames `a`->`x` and adds a column (`Control+Insert` in the popover, type its key), save | popover closes; `x` holds the old `a` values; new column empty | Apply throws and `x` is written empty |

Run: `npm run test:ui -- --area editors/grid/columns-kept` (lock wrapper), then the whole `editors/grid` area at completion.

## Concerns (decided)

- New columns are inserted by file position, not appended (file order, see above).
- A headerless CSV names columns by position, so hidden/width settings stay with the position when a column is inserted
  in Text. No data is affected.
- A large JSON can still show fewer columns than it has (row sampling); JSON writes whole rows, so nothing is lost.
- Left for others: duplicate headers and extra fields (EDC-B5 / EDC-3), rows lost after Compare (EDC-B4), writes while
  `state.error` is set (B11), `null` rows breaking a switch (B2; `detectColumns` unchanged), delimiter re-detection.
- Noticed, not fixed: in a CSV grid, deleting **all** rows makes `rowsToCsvText` return `undefined`, which is written to
  the host. Belongs to EDC-3.

## User-visible changes, messages, guides

- All columns of a file are always shown; hidden columns, widths and order now survive switches and restarts for header
  and non-comma CSV too. Edit Columns swaps/shifts keep values; adding a column there works; filter and sort of a renamed
  column are cleared.
- No new or changed message keys. Guide page: `assets/guides/editors/grid.md`.

## Acceptance criteria

- [x] All three EDC-B1 triggers: every column shown and saved, file order kept.
- [x] Swap, shift and rename+add in one Apply keep every value.
- [x] A new empty Grid page still shows column `a`; parsing records no settings.
- [x] Persisted settings shape unchanged; `editors/grid` UI tests, typecheck and lint pass.

## Implementation record

**Before the fix** (`npm run test:ui -- --area editors/grid`; `columns-kept.test.mjs` belongs to module `editors/grid`,
so `--area editors/grid/columns-kept` matches nothing): 23 passed, 7 failed, all new tests.

| Test | Failure on the unfixed code |
|------|-----------------------------|
| 1 direct CSV | columns `a`, expected `a,b,c` |
| 2 new Grid page | columns `a` after the return |
| 3 hidden column, column added in Text | `d` missing |
| 3b header CSV | `city` no longer hidden |
| 4 swap | popover lists only the placeholder column `a` |
| 5 shift | file `b,c,d` / `,,1` / `,,4`: values lost |
| 6 rename + add | Apply throws, the popover stays open |

The resize guard test passes before and after.

**After the fix:** `editors/grid` 30 passed, 0 failed.

**Proven while implementing**
- av-grid 2.14.1 reports user actions with a new array: resize maps the columns, reorder copies (`[...r]`), add copies and
  splices, delete filters. A pushed column set comes back as the same array. The resize test drags a column edge and finds
  the width again after Text and back.
- `GridColumnSettings.apply` returns the detected array itself when nothing is remembered, as `buildColumns` did.

**Test notes:** test 6 focuses the second popover row before `Control+Insert` (a click on the already focused cell opens
its editor, which keeps the key), so the file is `x,n,b`. After Apply the tests click a data cell and press Escape before
`Control+s`, because an open cell editor keeps `Control+s` to itself.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/grid/GridColumnSettings.ts` | new |
| `src/renderer/editors/grid/GridEditor.ts` | use it; echo check; forget on CSV option change |
| `src/renderer/editors/grid/formats/csv-codec.ts` | `columnOrder` for headerless |
| `src/renderer/editors/grid/utils/grid-utils.ts` | `rewriteRowKeys` |
| `src/renderer/editors/grid/components/ColumnsOptions.ts` | use it; validate; drop stale filter/sort |
| `integration-test/tests/editors/grid/columns-kept.test.mjs` | new |
| `assets/guides/editors/grid.md`, `doc/architecture/key-files.md` | text |

No changes: `GridBodyView.ts`, `GridEditorView.ts`, `CsvOptions.ts`, `json-codec.ts`, `jsonl-codec.ts`,
`GridEditorFacade.ts` (its `addColumns`/`deleteColumns` pass new arrays), `uikit/DataGrid/*`, `descriptor-migrations.ts`,
`log-view/items/GridOutputView.ts`. Undo (Monaco), session restore and page move rebuild the Grid from the host and its
settings, so they go through `apply`; Compare does not build a new Grid model.
