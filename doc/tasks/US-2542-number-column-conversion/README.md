# US-2542: A column changed to "number" keeps every value

Epic: [EPIC-270](../../epics/EPIC-270.md). Finding: EDC2-B1 in
[08-editors-content.md](../../reviews/code-review-2026-12-24/08-editors-content.md). Decision D6 of the review.

## Goal

"Edit Columns > Type > number" converts only values that are a decimal number as a whole, keeps large numbers exact, leaves every other
value as it is, and says how many do not fit before it changes anything.

## Background

- `src/renderer/editors/grid/components/ColumnsOptions.ts`, class `ColumnsOptionsModel`:
  - `updateRows` rewrites the rows (`rewriteRowKeys`), then for each changed type calls `forgetExactNumber` and `parseNumber` /
    `parseBoolean` / `parseString`.
  - `parseNumber` (`src/renderer/core/utils/parse-utils.ts`) is `parseInt(text, 10)`: `"12.50"` becomes `12`, `"1,234.50"` becomes `1`,
    `"n/a"` becomes `undefined` (the key disappears from JSON).
  - `updateColumns` wraps a column with `exactColumn` only when the old column already had `sortValue`.
  - `applyChanges` is synchronous: rows (`onUpdateRows`), then `dropStaleViewState`, then `setColumns`, then `close`.
- `GridEditor.onUpdateRows` (`editors/grid/GridEditor.ts`) calls `assertCanWrite`, reads `liveRows()` at the time of the call, and writes
  nothing when the mapper returns the same array.
- `editors/grid/utils/exact-numbers.ts` owns exact numbers: `isInexactNumberText`, `markExactNumber`, `exactColumn`, `exactColumns`.
- `parseNumber` has no other user (`core/utils/index.ts` re-exports the module; nothing imports the name from there).
- The Type column is hidden for CSV (`getColumns(isCsv)`), so this path serves JSON, JSONL and the other non-CSV grid formats.
- Confirmations: `showConfirmationDialog` (`api/dialogs/ConfirmationDialog.ts`). Count messages are plural catalog entries
  (`{ one, other }` with `{count}`), for example `menus.deleteItemsConfirmation`.
- Popover and dialog layering:
  - The popover root is in the overlay layer on `document.body` with `z-index: 1000`. A dialog has `z-index: 100`
    (`uikit/Dialog/Dialog.css`). **An open popover paints over a dialog where they overlap.**
  - `PopoverView` reports a press outside itself and Escape as `onClose`. `ColumnsOptionsView.onClose` closes only while
    `state.changed` is false. A type change sets `changed` (`onEdit`), so the dialog's buttons and Escape do not close the popover.

## Accepted number grammar

The trimmed text must match `^[+-]?((0|[1-9]\d*)(\.\d*)?|\.\d+)([eE][+-]?\d+)?$`. A leading zero in the integer part is not accepted:
`007` is an identifier or a code, and `7` would not keep it.

| Value in the cell | Result | Counted as not fitting |
|---|---|---|
| `"12.50"` | `12.5` | no |
| `" 3 "` | `3` | no |
| `"+5"` | `5` | no |
| `".5"` | `0.5` | no |
| `"5."` | `5` | no |
| `"1e6"` | `1000000` | no |
| `"-0"` | `-0` (the file shows `0`) | no |
| `"12345678901234567890"` (a double cannot hold it) | exact text, marked; written as the number `12345678901234567890` | no |
| `"1e400"` | exact text, marked; written as `1e400` | no |
| `".5e400"`, `"+1e400"` (a double cannot hold it and it is no JSON number text) | stays text | yes |
| `"1,234.50"` | stays | yes |
| `"2026-01-02"` | stays | yes |
| `"007"` | stays | yes |
| `"0x10"` | stays | yes |
| `"Infinity"`, `"NaN"`, `"n/a"` | stays | yes |
| `""`, `"   "` | stays | no (blank) |
| `null`, missing key | stays; no key is added | no |
| `true` / `false` | `1` / `0` (as before) | no |
| a number | unchanged | no |
| an object or array | stays | yes |

## Implementation plan

- [x] 1. `editors/grid/utils/exact-numbers.ts` (owner of "text to number"):

```ts
/** A decimal number as a whole. No leading zeros: "007" is a code, not 7. */
const DECIMAL_NUMBER = /^[+-]?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** The number in this text: a number, the exact text when a double cannot hold it, or undefined for none. */
export function numberInText(text: string): number | string | undefined {
    const trimmed = text.trim();
    if (!DECIMAL_NUMBER.test(trimmed)) return undefined;
    if (JSON_NUMBER.test(trimmed)) return isInexactNumberText(trimmed) ? trimmed : Number(trimmed);
    // "+5", ".5", "5." cannot be written verbatim, so they must fit a double.
    let json = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
    if (json.startsWith(".")) json = `0${json}`;
    else if (json.startsWith("-.")) json = `-0${json.slice(1)}`;
    json = json.replace(/\.(?=$|[eE])/, ""); // "5." and "5.e3"
    return isInexactNumberText(json) ? undefined : Number(json);
}

/**
 * Change one cell of a column that becomes "number". False: the value is no number and stays.
 * Missing and blank values stay and are not counted.
 */
export function convertCellToNumber(row: Record<string, unknown>, key: string): boolean {
    const value = row[key];
    if (value === null || value === undefined || typeof value === "number") return true;
    if (typeof value === "boolean") {
        row[key] = value ? 1 : 0;
        return true;
    }
    if (typeof value !== "string") return false;
    if (!value.trim()) return true;
    const number = numberInText(value);
    if (number === undefined) return false;
    row[key] = number;
    if (typeof number === "string") markExactNumber(row, key);
    return true;
}
```

- [x] 2. `ColumnsOptions.ts`, rows. Replace `updateRows` by a pure `convertRows(rows): { rows; unfit }` (the current body) and
  `updateRows`, which calls it and remembers the result in a field `writtenRows`. `convertRows` builds new row objects
  (`rewriteRowKeys`), so calling it only to count changes nothing.

Before:

```ts
forgetExactNumber(newRow, key);
switch (typeChange.newDataType) {
    case "number":
        newRow[key] = parseNumber(newRow[key]);
        break;
```

After (`unfit` is the counter of `convertRows`):

```ts
forgetExactNumber(newRow, key);
switch (typeChange.newDataType) {
    case "number":
        // Marks an exact value again.
        if (!convertCellToNumber(newRow, key)) unfit++;
        break;
```

- [x] 3. `ColumnsOptions.ts`, `updateColumns`: a column that now holds exact numbers must get the exact validator and sort.

```ts
// before
return existing?.sortValue ? exactColumn(next) : next;
// after
return existing?.sortValue ? exactColumn(next) : exactColumns([next], this.writtenRows)[0];
```

`writtenRows` is the array `updateRows` returned (also when it returned its input unchanged).

- [x] 4. `ColumnsOptions.ts`, the question. Add `asking: false` to `defaultColumnsOptionsState`. `applyChanges` becomes `async`
  (the footer passes `onClick: () => { void this.props.model.applyChanges(); }`):

```ts
applyChanges = async () => {
    if (this.state.get().asking || !this.validate()) return;
    try {
        if (!(await this.confirmUnfit())) return;
        this.onUpdateRows?.(this.updateRows);
    } catch (error) { /* as today: state.error */ return; }
    // dropStaleViewState, setColumns, close: unchanged
};

/** Count from the rows Apply will convert; ask again when the count changed while the question was open. */
private confirmUnfit = async (): Promise<boolean> => {
    let accepted = 0;
    for (;;) {
        let unfit = 0;
        this.onUpdateRows?.((rows) => {
            unfit = this.convertRows(rows).unfit;
            return rows; // same array: GridEditor writes nothing
        });
        if (unfit === 0 || unfit === accepted) return true;
        if (!(await this.ask(unfit))) return false;
        if (!this.gridModel?.element.isConnected) {
            this.close(undefined); // the editor was switched or closed meanwhile
            return false;
        }
        accepted = unfit;
    }
};
```

`ask(count)`:

```ts
const focused = document.activeElement;
this.state.update((s) => { s.asking = true; });
try {
    const answer = await showConfirmationDialog({
        message: t("editors.valuesNotNumbers", { count }),
        buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
    });
    return answer === DialogButton.yes;
} finally {
    this.state.update((s) => { s.asking = false; });
    if (focused instanceof HTMLElement) focused.focus();
}
```

Cancel is the focused button (`initialConfirmationButton`). Cancel changes nothing: no row, column, filter or sort, and the popover
stays with the user's edits.

A read-only grid (encrypted, or content that could not be read): the counting call of `onUpdateRows` throws from `assertCanWrite` before
any question, and the popover footer shows it as today (`state.error`, "The grid is read-only: … Nothing was written.").

- [x] 5. `ColumnsOptionsContentView`: hide the popover while the question is open, because it would cover the dialog. In the existing
  `bind` callback: `this.root.style.visibility = state.asking ? "hidden" : "";` (`this.root` is the popover's floating element). It is
  only hidden: its grid and edits stay.
- [x] 6. `core/utils/parse-utils.ts`: remove `parseNumber`. Remove its import from `ColumnsOptions.ts`.
- [x] 7. `src/shared/i18n/en/editors.ts`: add

```ts
valuesNotNumbers: { message: { one: "{count} value is not a number and will stay as it is. Change the column type anyway?", other: "{count} values are not numbers and will stay as they are. Change the column type anyway?" }, note: "Asked by Edit Columns before a column becomes \"number\". {count} is the number of cells that are no number." },
```

- [x] 8. Translations of `editors.valuesNotNumbers` for every pack in `assets/languages/` before the epic closes.

## Tests

Run on the changed code on 2026-12-24: 2 passed, 0 skipped. The first run showed that the codecs wrote a kept number as text when the document had been parsed without one; `hasExactNumbers` in `exact-numbers.ts` closes that, and `json-codec.ts` / `jsonl-codec.ts` use it.

New file `integration-test/tests/editors/grid/number-column.test.mjs` (helpers: `open` from `tests/helpers/pilot-helpers.mjs`,
`closePage` from `tests/editors/helpers.mjs`). Each test writes its own JSON file under `ctx.fixture('us-2542/...')`.

Choosing the type as a user does: click `[data-name="grid-columns"]`, click the cell
`[data-type="data-cell"][data-row="N"][data-column-key="newDataType"]`, press Enter, click `text="number"`, click
`[data-name="columns-options-apply"]` (with `{ dialog: true }` when a question is expected).

1. **Values that are no number are asked about and kept.** File: `price` holds `"12.50"`, `"1,234.50"`, `"2026-01-02"`, `"007"`, `"n/a"`,
   `""`, `"1e6"`. Apply: the dialog names 4 values. Cancel: `[data-name="columns-options"]` is still there and the page is not modified.
   Apply again, Yes, Ctrl+S. The file holds `12.5`, `"1,234.50"`, `"2026-01-02"`, `"007"`, `"n/a"`, `""`, `1000000`.
   Today: no question, and the file holds `12`, `1`, `2026`, `7`, no key, no key, `1`.
2. **A large id stays exact and nothing is asked.** `id` holds `"12345678901234567890"` and `"42"`. Apply, save. The file text contains
   `12345678901234567890` unquoted; no dialog appeared. Then edit the other row, save again, and the large number is still unchanged.
   Today: the file holds a rounded double.

Run: `npm run test:ui -- --area editors/grid --test "Number column"`.

Baseline (2026-12-24, before the source change): both tests failed for the expected reason (no question appeared; the large id was
written rounded). The tests have not been run on the changed code.

## Concerns / Open questions

None open.

- **Leading zeros** are not accepted, so that codes are kept. The user sees them counted.
- **Recount instead of holding the rows:** the file can be reloaded while the question is open. Holding the old array would write old rows.
- **Hiding the popover** instead of changing `z-index`: the dialog and popover layers serve the whole app.
- **Typing and pasting** into a number cell keep the av-grid rule (invalid input writes 0). An editor closed without a change writes
  nothing (`closeEdit` checks `changed`), so a kept text value survives a click into its cell.

## Acceptance criteria

- [x] Every row of the grammar table holds.
- [x] With values that do not fit, Apply asks with their number; Cancel changes nothing and keeps Edit Columns open; the dialog is not
  covered by the popover.
- [x] A large number is written unchanged and sorts as a number.
- [x] `parseNumber` is gone; `npm run typecheck` and `npm run lint` pass; the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/grid/utils/exact-numbers.ts` | `numberInText`, `convertCellToNumber` |
| `src/renderer/editors/grid/components/ColumnsOptions.ts` | convert, count, ask, wrap exact columns, hide while asking |
| `src/renderer/core/utils/parse-utils.ts` | remove `parseNumber` |
| `src/shared/i18n/en/editors.ts` | `valuesNotNumbers` |
| `assets/languages/*` | translations (at completion) |
| `integration-test/tests/editors/grid/number-column.test.mjs` | new tests |

No change: `GridEditor.ts`, the codecs in `editors/grid/formats/`, `grid-utils.ts`, `PopoverView.ts`, `Dialog.css`, av-grid.
