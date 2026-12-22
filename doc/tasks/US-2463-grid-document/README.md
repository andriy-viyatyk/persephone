# US-2463: Each grid format describes how to write back

Epic: [EPIC-256](../../epics/EPIC-256.md). Findings EDC-B5, EDC-B11, EDC-B12 and refactoring EDC-3 of
[the 2026-12-21 review](../../reviews/code-review-2026-12-21/08-editors-content.md).

## Goal

A cell edit in the Grid changes that cell only: header cells, extra fields, line breaks, the JSON root shape and large
numbers stay as they are. The Grid never writes over text it could not read.

## Background

Paths are under `src/renderer/editors/grid/` unless they start with another folder.

### Today

- `formats/*.ts` return rows only. `GridEditor.getContentToSave` passes the live rows and columns back to the codec, which
  knows nothing about the text it read.
- A header CSV whose rows are all shorter than the header (`a,b,c` / `1,2`) has rows without the key `c`; av-grid rejects
  such a column (`Unknown column "c"`). Code trace only: the test run showed that such a file does draw today.
- CSV with a header is parsed by `csv-parse` with `columns: true`: the last duplicate header wins, extra fields are
  ignored, and the header line is parsed a second time only to get the order (`firstCsvRecord`). The writer is av-grid's
  `rowsToCsvText`, always with `\n`.
- JSON is `JSON.parse` + `JSON.stringify(rows, null, 4)`: the root becomes an array, numbers become doubles.
- `GridEditor.reparseRows` turns a plain root (`5`, `"text"`, `null`) into an empty table. `detectColumns`
  (`utils/grid-utils.ts`) calls `Object.keys` on every row, so a `null` row throws and `"abc"` makes columns `0,1,2`.
- `onDataChanged` writes without looking at `state.error`. `ContentHostSlot.write` already refuses a **locked** host
  (`this._host.encrypted`, EPIC-255), so B11 damages the file only for a parse error. For a locked document the
  mutators still report success and change rows that are never written.

### av-grid facts (2.16.0, `node_modules/av-grid/dist/av-grid.module.js`; the package is not changed)

- **Empty name, odd keys:** a column key must be a non-empty string; `a (2)` is fine. `name: ""` is kept (`name ?? key`
  everywhere), so the header and its tooltip are blank. A column is accepted when any row carries its key (all rows are
  searched), so an extra field that only one late row has is fine.
- **Enter without a change is not an edit.** `openEdit` starts with `changed: false`; only typing sets it, and
  `closeEdit` writes only then. Nothing is rounded by looking at a cell.
- **Any typed or pasted value in a `number` column is converted with `Number()`** (`writeCell` -> `_e`), also when the
  cell holds a digit string. Retyping `12345678901234567890` writes `12345678901234567000`. The only hook before the
  conversion is `column.validate(column, row, value)`, which replaces it. Persephone sets it on the columns that hold
  such numbers (`exactColumnKeys` below). `validate` is a function: `toColumnSetting` does not persist it, and every
  parse sets it again. A column with `validate` also loses av-grid's "typed paste" (a paste from the grid is parsed from
  its text), which is what we want here.
- **CSV writer:** `recordsToCsv(records, keys, { header, headerNames, delimiter, rowDelimiter })` writes `record[key]`
  and always ends with `rowDelimiter`. `rowsToCsvText` is the same writer with `\n` fixed, so values keep exactly
  today's text: string as is; `null`/`undefined` empty; boolean `true`/`false`; finite number `String(n)`, else empty;
  `Date` ISO; object `JSON.stringify`. A field is quoted when it holds a quote, the delimiter, `\r` or `\n`. Records can
  be arrays addressed by `"0"`, `"1"`, ..., which is cheaper than the object per row that `rowsToCsvText` builds.

### How a caption reaches the file today

`Edit Columns` has **no caption column** (`visible`, type, filter, `Key*`). The caption changes only through a key
rename (`ColumnsOptionsModel.onEdit` carries the key into the caption while the caption equals the old name). A rename
rewrites the rows, so `onUpdateRows` queues a write; the write runs in a microtask, after `setColumns` has reached
`onColumnsChange`, and takes the header from the new `column.name`. Two cases need work:

1. `updateColumns` does `name: row.newName || row.newKey`, so **any** Apply (hiding a column is enough) puts the key
   letter into an empty header cell.
2. Renaming a key and renaming it back in the same popover leaves caption = the first new key with no row change: the
   grid header shows it, nothing is written. `onColumnsChange` must compare names per key and queue the write.

### JSON number facts (checked with Node 24)

`JSON.parse(text, reviver)` passes `{ source }` as the third argument for primitive values; `JSON.rawJSON(text)` is
written verbatim by `JSON.stringify`, also with an indent; a `__proto__` key survives. TypeScript 6.0.3 has no typing for
`JSON.rawJSON` or for the third reviver argument: declare `rawJSON` in a `declare global` block and give the reviver an
**optional** third parameter (which stays assignable to the lib signature). Electron 44 ships a V8 with both.

## Design

| Rule | Owner |
|---|---|
| What the text looked like and how to write it back | each codec, in the closure of its `GridDocument` |
| Plain values as rows (JSON and JSONL) | `formats/GridCodec.ts` (`wrapPlainRows`) |
| Line break and final line break of JSON/JSONL | `formats/GridCodec.ts` (`textLayout`) |
| Numbers a double cannot hold | new `utils/exact-numbers.ts` |
| Whether the Grid may write | `GridEditor.canWrite` / `assertCanWrite` |
| With a header row, names come from the file | `GridColumnSettings.apply(columns, { namesFromFile })` |

Exact-number rule: a number is an ordinary number when the decimal value of its source equals the decimal value of
`String(Number(source))` (both reduced to sign, digits without outer zeros, exponent). Otherwise it is kept as text:

- an integer (no fraction, no exponent): always;
- a number with a fraction or exponent: only when it has more than 17 significant digits, or its double is infinite, or
  its double is 0 while the text is not.

The reason for the second line: .NET and C++ writers print 17 digits (`0.10000000000000001`), which is the same double
as `0.1`. Keeping it as text would turn ordinary decimal columns into strings for scripts. Such a number stays a number
and a write prints its shortest form. So `100.0`, `1e5`, `0.10000000000000001` and `9007199254740992` are ordinary;
`9007199254740993`, `0.1000000000000000000001`, `1e400` and `1e-400` are kept.
The reviver runs only when the text has 16 digits in a row (a point allowed between them) or a three-digit exponent.
The fact is stored per holder object and key, so `"id": 12345678901234567890, "id_str": "12345678901234567890"` keeps
`id_str` a string. In the grid such a column still counts as `number` (alignment, filter); its `validate` keeps the text
and its `sortValue` sorts by value.

Error texts (`assertCanWrite`, English literals like the other facade errors):

- locked: `The grid is read-only: the content is encrypted. Unlock the file first. Nothing was written.`
- error: `The grid is read-only: the content could not be read (<first line of the error>). Correct the text first. Nothing was written.`

New visible message, `src/shared/i18n/en/editors.ts`, next to `gridEncryptedContent`:

```ts
gridPlainJsonRoot: { message: "This JSON is a single value, not a table. The grid needs an array or an object." },
```

### The error state

| Caller | Today | After |
|---|---|---|
| `editRow`, `addRows`, `deleteRows`, `addColumns`, `deleteColumns`, `onUpdateRows` (all work with no view) | change rows, write | throw |
| Facade `editCell`, `deleteRows` | fail with "invalid rowKey" (no rows) | `assertCanWrite()` first, so the reason is shown |
| Grid keyboard, context menu, paste | grid hidden | grid hidden and `editable`/`can*` false |
| Toolbar: Edit Columns | enabled | disabled |
| Toolbar: CSV Options, search, editor switch | work | unchanged (a delimiter change can cure a CSV parse error) |
| `onDataChanged` / a queued write | writes | writes nothing |

## Implementation plan

Order: US-2464 goes first (`setGrid(null)`, `reparseRows` dropping a waiting write, `setDelimiter`/`toggleWithColumns`).
Keep its lines; the `reparseRows` code below shows where the dropped write stays. A delimiter change that first writes a
waiting edit uses the old `GridDocument`, so it writes with the old delimiter, which is correct.

Write the tests first, run them on the unfixed code and record the failures here; after the fix run them again.

### 1. New `utils/exact-numbers.ts`

```ts
import { defaultValidate, type Column } from "../../../uikit/DataGrid";

declare global {
    interface JSON {
        /** A value that JSON.stringify writes verbatim. Not yet in the TypeScript lib. */
        rawJSON(text: string): unknown;
    }
}

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
/** Cheap test: only such a text can hold a number that a double cannot. */
const MAY_BE_INEXACT = /\d(?:\.?\d){15}|\d[eE][+-]?\d{3}/;

/** Keys whose value is a number kept as its source text, per holder object. */
const exactKeys = new WeakMap<object, Set<string>>();

/** Sign, digits without outer zeros, exponent: equal strings mean equal decimal values. */
function decimalForm(text: string): string | undefined {
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (!match) return undefined; // "Infinity"
    const [, sign, integer, fraction = "", exponent = "0"] = match;
    const all = (integer + fraction).replace(/^0+/, "");
    if (!all) return "0";
    const digits = all.replace(/0+$/, "");
    return `${sign}${digits}e${Number(exponent) - fraction.length + all.length - digits.length}`;
}

/**
 * True for a number that must be kept as text. A fraction or exponent form is kept only past 17
 * significant digits, or when the double is infinite or 0: 17 digits is how .NET and C++ writers
 * print an ordinary double.
 */
export function isInexactNumberText(text: string): boolean {
    if (!JSON_NUMBER.test(text)) return false;
    const number = Number(text);
    const form = decimalForm(text) ?? "";
    if (form === decimalForm(String(number))) return false;
    if (!/[.eE]/.test(text)) return true;
    if (!Number.isFinite(number) || number === 0) return true;
    return form.replace(/^-/, "").indexOf("e") > 17; // the count of significant digits
}

export function isExactNumber(holder: unknown, key: string): boolean {
    return !!holder && typeof holder === "object" && !!exactKeys.get(holder)?.has(key);
}

export function markExactNumber(holder: unknown, key: string): void {
    if (!holder || typeof holder !== "object") return;
    let keys = exactKeys.get(holder);
    if (!keys) exactKeys.set(holder, (keys = new Set()));
    keys.add(key);
}

export function forgetExactNumber(holder: object, key: string): void {
    exactKeys.get(holder)?.delete(key);
}

/** JSON.parse that keeps the source text of numbers a double cannot hold. */
export function parseExactJson(text: string): { value: unknown; exact: boolean } {
    if (!MAY_BE_INEXACT.test(text)) return { value: JSON.parse(text), exact: false };
    let exact = false;
    const value: unknown = JSON.parse(
        text,
        function (this: object, key: string, parsed: unknown, context?: { source?: string }) {
            if (typeof parsed !== "number" || !context?.source) return parsed;
            if (!isInexactNumberText(context.source)) return parsed;
            markExactNumber(this, key);
            exact = true;
            return context.source;
        },
    );
    return { value, exact };
}

/** JSON.stringify replacer: a kept number is written as that number. */
export function exactNumberReplacer(this: unknown, key: string, value: unknown): unknown {
    return typeof value === "string" && isExactNumber(this, key) && JSON_NUMBER.test(value)
        ? JSON.rawJSON(value)
        : value;
}

/** A kept number that is the row value itself (a plain value row), ready for JSON.stringify. */
export function exactNumberValue(holder: unknown, key: string, value: unknown): unknown {
    return exactNumberReplacer.call(holder, key, value);
}

/** av-grid would turn typed text into a double before we see it; this keeps what a double cannot hold. */
function validateExactCell(column: Column, row: any, value: unknown): unknown {
    const key = String(column.key);
    const kept = isExactNumber(row, key);
    if (typeof value === "string" && (kept || column.dataType === "number")) {
        const text = value.trim();
        if (isInexactNumberText(text)) {
            markExactNumber(row, key);
            return text;
        }
        if (kept && JSON_NUMBER.test(text)) return Number(text);
    }
    // The grid's own rule: in a number column invalid or emptied input writes 0, Delete gives null.
    return defaultValidate(column, row, value);
}

/** The validator and the sort of a column that holds kept numbers. Built again after a key rename. */
export function exactColumn(column: Column): Column {
    const key = String(column.key);
    return {
        ...column,
        validate: validateExactCell,
        sortValue: (row: any) => {
            const value = row[key];
            return typeof value === "string" && isExactNumber(row, key) && JSON_NUMBER.test(value)
                ? Number(value)
                : value;
        },
    };
}

/** Apply `exactColumn` to the columns that hold a kept number. Looks at every row, not a sample. */
export function exactColumns(columns: Column[], rows: readonly unknown[]): Column[] {
    return columns.map((column) =>
        rows.some((row) => isExactNumber(row, String(column.key))) ? exactColumn(column) : column,
    );
}
```

`validateExactCell` for a kept cell of a `number` column: a JSON number text returns `Number(text)` (or the text when a
double cannot hold it); anything else goes to `defaultValidate`, so `abc` and an emptied input write `0`. Delete passes
`undefined`, which `defaultValidate` turns into `null` in a number column (av-grid: `value == null` gives `null`,
`Number("")` gives `0`). Columns of another type keep the typed text.

### 2. `formats/GridCodec.ts` (whole file)

```ts
import type { Column } from "../../../uikit/DataGrid";
import { errMessage } from "../../../../shared/utils";
import { getRowKey, registerRows } from "../utils/grid-utils";
import { exactNumberValue, isExactNumber, markExactNumber } from "../utils/exact-numbers";

/** One parsed text, with everything needed to write it back. */
export interface GridDocument {
    readonly rows: any[];
    readonly columns: Column[];
    /** Set when the text could not be read. Such a document is never written. */
    readonly error?: string;
    serialize(rows: readonly unknown[], columns: readonly Column[]): string;
}

export interface CsvCodecOptions {
    csvDelimiter: string;
    csvWithColumns: boolean;
}

export interface GridCodec<Options = unknown> {
    /** `parse("")` gives an empty document that can write. */
    parse(content: string, options: Options): GridDocument;
    detectOptions?(content: string): Partial<Options>;
}

export function codecErrorText(error: unknown): string {
    return error instanceof Error ? `${error.message}\n${error.stack}` : errMessage(error);
}

export function failedDocument(error: string): GridDocument {
    return { rows: [], columns: [], error, serialize: () => "" };
}

/** The line break of a JSON/JSONL text and whether it ends with one. */
export function textLayout(content: string): { eol: string; finalBreak: boolean } {
    const first = content.indexOf("\n");
    return {
        eol: first > 0 && content[first - 1] === "\r" ? "\r\n" : "\n",
        finalBreak: content.endsWith("\n"),
    };
}

/**
 * Plain array items and JSONL lines (`5`, `"a"`, `true`, `null`) are shown as `{ value }` rows and
 * written back as the plain value while the row has no other property with a value. The fact follows
 * the row key, because Edit Columns replaces row objects. Arrays are not plain values.
 */
export function wrapPlainRows(items: readonly unknown[], isExact: (index: number) => boolean) {
    const plain = new Set<string>();
    const rows: any[] = items.map((item, index) => {
        if (item !== null && typeof item === "object") return item;
        const row = { value: item };
        plain.add(String(index));
        if (isExact(index)) markExactNumber(row, "value");
        return row;
    });
    registerRows(rows);

    const unwrap = (row: any): unknown => {
        if (!plain.has(getRowKey(row))) return row;
        if (!Object.prototype.hasOwnProperty.call(row, "value")) return row;
        if (Object.keys(row).some((key) => key !== "value" && row[key] !== undefined)) return row;
        // A cleared cell stays a line: null.
        return isExactNumber(row, "value") ? exactNumberValue(row, "value", row.value) : row.value ?? null;
    };

    return { rows, unwrap };
}
```

`toGridCodecError` and `GridParseResult` go away.

### 3. `formats/csv-codec.ts` (whole file)

```ts
import type { Column } from "../../../uikit/DataGrid";
import { recordsToCsv } from "../../../uikit/DataGrid";
import { csvToRecords } from "../../../core/utils/csv-utils";
import { columnLetters, getGridDataWithColumns } from "../utils/grid-utils";
import { codecErrorText, failedDocument, type CsvCodecOptions, type GridCodec } from "./GridCodec";

export type { CsvCodecOptions } from "./GridCodec";

/**
 * The line break that ends the first record (a break inside quotes does not count). As in
 * `csvToRecords`, a lone "\r" counts only in a text with no "\n". The delimiter may be several
 * characters.
 */
function firstRecordBreak(content: string, delimiter: string): string {
    const hasLineFeed = content.includes("\n");
    let quoted = false;
    let fieldStart = true;
    for (let index = 0; index < content.length; index++) {
        const char = content[index];
        if (quoted) {
            if (char === "\"") {
                if (content[index + 1] === "\"") index++;
                else quoted = false;
            }
            continue;
        }
        if (char === "\"" && fieldStart) {
            quoted = true;
            fieldStart = false;
            continue;
        }
        if (char === "\r" && !hasLineFeed) return "\r";
        if (char === "\n") return content[index - 1] === "\r" ? "\r\n" : "\n";
        fieldStart = !!delimiter && content.startsWith(delimiter, index);
        if (fieldStart) index += delimiter.length - 1;
    }
    return "\n";
}

/**
 * Column keys and names for `width` columns. The key is the header text; a repeated one gets
 * `a (2)`, an empty header cell or a column past the header gets the letter of its position. A made
 * key is never a text that is a real header elsewhere. The name is the header text ("" if none).
 */
function headerColumns(header: readonly string[], width: number) {
    const real = new Set(header.filter(Boolean));
    const used = new Set<string>();
    const letters = columnLetters(width);
    const names = letters.map((_, index) => header[index] ?? "");
    const keys = names.map((name, index) => {
        const base = name || letters[index];
        let key = base;
        if (used.has(key) || (!name && real.has(key))) {
            let n = 2;
            do key = `${base} (${n++})`;
            while (used.has(key) || real.has(key));
        }
        used.add(key);
        return key;
    });
    return { keys, names };
}

export const csvCodec: GridCodec<CsvCodecOptions> = {
    parse(content, { csvDelimiter, csvWithColumns }) {
        let error: string | undefined;
        const records = csvToRecords(content, false, csvDelimiter, (caught) => {
            error = codecErrorText(caught);
        });
        if (error) return failedDocument(error);

        const rowDelimiter = firstRecordBreak(content, csvDelimiter);
        const finalBreak = !content || /[\r\n]$/.test(content);
        const header = csvWithColumns ? records.shift() : undefined;
        const width = records.reduce((max, row) => Math.max(max, row.length), header?.length ?? 0);
        const letters = columnLetters(width);
        const { keys, names } = header ? headerColumns(header, width) : { keys: letters, names: letters };
        const extraKeys = new Set(header ? keys.slice(header.length) : []);
        // fromEntries defines own properties, so a header such as "__proto__" stays a column.
        // Every row gets every header key: av-grid rejects a column that no row carries, which a
        // file whose rows are all shorter than the header would hit. Extra fields only where present.
        const headerKeys = header ? keys.slice(0, header.length) : [];
        const rows = records.map((record) =>
            Object.fromEntries([
                ...headerKeys.map((key) => [key, undefined]),
                ...record.map((value, index) => [keys[index], value]),
            ]),
        );
        const columns = getGridDataWithColumns(rows, undefined, keys).columns.map(
            (column, index) => ({ ...column, name: names[index] }),
        );

        const serialize = (liveRows: readonly unknown[], liveColumns: readonly Column[]): string => {
            if (!liveColumns.length) return "";
            if (!liveRows.length && !csvWithColumns) return "";
            // Trailing columns that came from extra fields have no header cell.
            let headerCount = liveColumns.length;
            while (headerCount > 0) {
                const column = liveColumns[headerCount - 1];
                if (column.name || !extraKeys.has(String(column.key))) break;
                headerCount--;
            }
            const fields = liveColumns.map((column) => String(column.key));
            const indexes = liveColumns.map((_, index) => String(index));
            const headerNames = liveColumns.slice(0, headerCount).map((c) => c.name ?? String(c.key));
            const options = { delimiter: csvDelimiter, rowDelimiter };
            const values = liveRows.map((row: any) => fields.map((field) => row[field]));

            let text: string;
            if (headerCount === liveColumns.length) {
                text = recordsToCsv(values, indexes, { ...options, header: csvWithColumns, headerNames });
            } else {
                // Ragged: a row has no field past the header where it has no value there.
                const lines = [
                    recordsToCsv([], indexes.slice(0, headerCount), { ...options, headerNames }),
                ];
                for (const record of values) {
                    let end = record.length;
                    while (end > headerCount && record[end - 1] == null) end--;
                    lines.push(recordsToCsv([record], indexes.slice(0, end), { ...options, header: false }));
                }
                text = lines.join("");
            }
            return finalBreak ? text : text.slice(0, -rowDelimiter.length);
        };

        return { rows, columns, serialize };
    },
    detectOptions(content) {
        // unchanged
    },
};
```

`detectOptions` keeps its current body. If `recordsToCsv`'s declared record type rejects arrays, fix the type at the call
(`values as any[]`), not the data.

`src/renderer/core/utils/csv-utils.ts`, in `csvToRecords`:

```ts
// before
            relax_quotes: true,
            delimiter,
// after
            relax_quotes: true,
            delimiter,
            // csv-parse would take the first break as the only one and keep "\r" in cells of a mixed
            // LF/CRLF file. A lone "\r" breaks a record only in a text with no "\n".
            record_delimiter: csv.includes("\n") ? ["\r\n", "\n"] : ["\r"],
```

### 4. `formats/json-codec.ts` (whole file)

```ts
import { t } from "../../../../shared/i18n/t";
import { getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, isExactNumber, parseExactJson } from "../utils/exact-numbers";
import {
    codecErrorText, failedDocument, textLayout, wrapPlainRows, type GridCodec,
} from "./GridCodec";

export const jsonCodec: GridCodec = {
    parse(content) {
        let parsed: unknown = [];
        let exact = false;
        if (content) {
            try {
                ({ value: parsed, exact } = parseExactJson(content));
            } catch (error) {
                return failedDocument(codecErrorText(error));
            }
        }
        const objectRoot = !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
        if (!objectRoot && !Array.isArray(parsed)) return failedDocument(t("editors.gridPlainJsonRoot"));

        const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        const { rows, unwrap } = wrapPlainRows(items, (i) => isExactNumber(items, String(i)));
        const { eol, finalBreak } = textLayout(content);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            serialize(liveRows) {
                const values = liveRows.map(unwrap);
                // A single object stays one while the grid holds exactly that row.
                const single = objectRoot && liveRows.length === 1 && getRowKey(liveRows[0]) === "0";
                const text = JSON.stringify(
                    single ? values[0] : values, exact ? exactNumberReplacer : undefined, 4,
                );
                return text.replace(/\n/g, eol) + (finalBreak ? eol : "");
            },
        };
    },
};
```

`JSON.stringify` output has `\n` only between tokens (strings escape it), so the replace is safe.

### 5. `formats/jsonl-codec.ts` (whole file)

```ts
import { errMessage } from "../../../../shared/utils";
import { getGridDataWithColumns } from "../utils/grid-utils";
import { exactColumns, exactNumberReplacer, parseExactJson } from "../utils/exact-numbers";
import { failedDocument, textLayout, wrapPlainRows, type GridCodec } from "./GridCodec";

export const jsonlCodec: GridCodec = {
    parse(content) {
        const items: unknown[] = [];
        /** Lines that are one number a double cannot hold. */
        const exactLines = new Set<number>();
        let exact = false;
        const lines = content.split("\n");
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            try {
                const parsed = parseExactJson(line);
                exact ||= parsed.exact;
                if (typeof parsed.value === "string" && !line.startsWith("\"")) exactLines.add(items.length);
                items.push(parsed.value);
            } catch (error) {
                // No partial rows: an edit would drop everything after the bad line.
                return failedDocument(`Line ${i + 1}: ${errMessage(error)}`);
            }
        }

        const { rows, unwrap } = wrapPlainRows(items, (i) => exactLines.has(i));
        const { eol, finalBreak } = textLayout(content);

        return {
            rows,
            columns: exactColumns(getGridDataWithColumns(rows).columns, rows),
            serialize(liveRows) {
                const text = liveRows
                    .map((row) => JSON.stringify(unwrap(row), exact ? exactNumberReplacer : undefined))
                    .join(eol);
                return text && finalBreak ? text + eol : text;
            },
        };
    },
};
```

### 6. `utils/grid-utils.ts`

- [x] Import `isExactNumber`, `markExactNumber` from `./exact-numbers`.
- [x] `detectColumns`: skip rows that are not objects, and count a kept number as a number.

```ts
// before
    data.forEach((row, idx) => {
        if (idx < 200 || idx >= lastCheck || middleStep === 0 || idx % middleStep === 0) {
// after
    data.forEach((row, idx) => {
        if (!row || typeof row !== "object") return;
        if (idx < 200 || idx >= lastCheck || middleStep === 0 || idx % middleStep === 0) {
```

```ts
// before
                    if (typeof value === 'string') {
                        colTypes.stringCount++;
                    } else if (typeof value === 'number') {
// after
                    if (typeof value === 'number' || isExactNumber(row, key)) {
                        colTypes.numberCount++;
                    } else if (typeof value === 'string') {
                        colTypes.stringCount++;
                    } else if (typeof value === 'boolean') {
```

(the old `number` branch goes away).

- [x] `rewriteRowKeys` carries the fact:

```ts
    const entries: Array<[string, unknown]> = [];
    const exact: string[] = [];
    const keep = (from: string, to: string, value: unknown) => {
        entries.push([to, value]);
        if (isExactNumber(row, from)) exact.push(to);
    };
    for (const [key, value] of Object.entries(row)) {
        const renamed = change.renames.get(key);
        if (renamed !== undefined) keep(key, renamed, value);
        else if (!targets.has(key) && !change.dropped.has(key)) keep(key, key, value);
    }
    const next: Record<string, unknown> = Object.fromEntries(entries);
    for (const key of exact) markExactNumber(next, key);
```

### 7. `GridColumnSettings.ts`

```ts
// before
    apply(detected: Column[]): Column[] {
...
            result.push(withFilterMode({ ...column, ...s } as Column, resolveFilterMode(s)));
// after
    /** `namesFromFile`: with a CSV header row the caption is file text; a remembered one never covers it. */
    apply(detected: Column[], { namesFromFile = false } = {}): Column[] {
...
            const merged = { ...column, ...s } as Column;
            if (namesFromFile) merged.name = column.name;
            result.push(withFilterMode(merged, resolveFilterMode(s)));
```

### 8. `GridEditor.ts`

- [x] Imports: drop `GridParseResult`, `getGridDataWithColumns`; take `GridDocument` from `./formats/GridCodec`.
- [x] Fields: `private readonly codec: GridCodec<CsvCodecOptions>;` stays; add `private gridDocument: GridDocument | undefined;`.
- [x] Delete `parseContent`. `reparseRows`:

```ts
reparseRows(content: string): void {
    // (US-2464 drops a waiting write here.)
    if (this._host?.state.get().encrypted) {
        this.gridDocument = undefined;
        // ...unchanged: setRows([], columns), error = t("editors.gridEncryptedContent")
        return;
    }
    const parsed = this.codec.parse(content, this.codecOptions());
    this.gridDocument = parsed;
    if (!content) {
        this.initEmptyPage();
        return;
    }
    this.state.update((s) => {
        s.error = parsed.error;
    });
    if (parsed.error) {
        this.setRows([], this.state.get().columns);
        return;
    }
    this._maxRowId = parsed.rows.length;
    const namesFromFile = this.format === "csv" && this.state.get().csvWithColumns;
    this.setRows(parsed.rows, this.columnSettings.apply(parsed.columns, { namesFromFile }));
}
```

- [x] The gate:

```ts
/** False while the text could not be read or the document is locked: nothing is written then. */
get canWrite(): boolean {
    return !this.state.get().error && !this._host?.encrypted;
}

assertCanWrite(): void {
    if (this.canWrite) return;
    const reason = this._host?.encrypted
        ? "the content is encrypted. Unlock the file first."
        : `the content could not be read (${this.state.get().error?.split("\n")[0]}). Correct the text first.`;
    throw new Error(`The grid is read-only: ${reason} Nothing was written.`);
}
```

- [x] `this.assertCanWrite();` as the first line of `editRow`, `addRows`, `deleteRows`, `addColumns`, `deleteColumns`,
  `onUpdateRows`.
- [x] Writing:

```ts
private getContentToSave(): string {
    this.gridDocument ??= this.codec.parse("", this.codecOptions());
    return this.gridDocument.serialize(this.liveRows(), this.state.get().columns);
}

onDataChanged = (): void => {
    if (!this.canWrite) return;
    this.writeToHost(this.getContentToSave(), true);
};
```

- [x] `onColumnsChange`: a changed caption in a header CSV is an edit (resize and reorder keep the names, so they write
  nothing).

```ts
onColumnsChange = (columns: Column[]): void => {
    const previous = this.state.get().columns;
    if (columns === previous) return;
    const names = new Map(previous.map((c) => [String(c.key), c.name]));
    const captionChanged = this.format === "csv" && this.state.get().csvWithColumns
        && columns.some((c) => names.has(String(c.key)) && names.get(String(c.key)) !== c.name);
    this._pendingColumnKeys.clear();
    this.columnSettings.remember(columns);
    this.state.update((s) => {
        s.columns = columns;
    });
    if (captionChanged) this.scheduleSerialize();
};
```

### 9. View and popover

- [x] `GridBodyView.gridProps`: `const canWrite = model.canWrite;` and use it for `editable`, `canAddRows`,
  `canDeleteRows`, `canAddColumns`, `canDeleteColumns` (the projection already holds `error`).
- [x] `GridEditorView.GridToolbarView`: `disabled: !this.model.gridAvailable.get() || !this.model.canWrite`; in
  `bindGridAvailability` also subscribe `this.model.state` with selector `(s) => s.error` and call `syncColumnsButton`
  (dispose both together, also when the model changes).
- [x] `components/ColumnsOptions.ts`:

```ts
// updateColumns, before
                        name: row.newName || row.newKey,
// after: an empty header cell stays empty
                        name: row.newName || (row.oldName === "" ? "" : row.newKey),
```

`sortValue` closes over the key, so a renamed column is built again:

```ts
// updateColumns, after: wrap the result of withFilterMode
const next = withFilterMode({ /* as above */ } as Column, row.newFilterType ?? "options");
return existing?.sortValue ? exactColumn(next) : next;
```

Import `exactColumn` and `forgetExactNumber` from `../utils/exact-numbers`. In the `changedTypes` loop add `forgetExactNumber(newRow, key);` (a type change drops the fact). In `applyChanges`, a
popover opened before the file was locked must not end in an unhandled error:

```ts
        try {
            this.onUpdateRows?.(this.updateRows);
        } catch (error) {
            this.state.update((s) => {
                s.error = errMessage(error);
            });
            return;
        }
```

### 10. Facade, log view, message

- [x] `src/renderer/scripting/api-wrapper/GridEditorFacade.ts`: `this.editor.assertCanWrite();` as the first line of
  `editCell`, `deleteRows` and `addRows`.
- [x] `src/renderer/editors/log-view/items/GridOutputView.ts`, `gridProps`: `detectColumns` now skips non-object rows,
  and av-grid cannot draw a `null` row, so pass only object rows, keeping the same array when all are objects:

```ts
const rows = data.rows.every((row) => !!row && typeof row === "object")
    ? data.rows
    : data.rows.filter((row) => !!row && typeof row === "object");
```

- [x] `src/shared/i18n/en/editors.ts`: add `gridPlainJsonRoot` (language packs at completion).

### 11. Texts for the completion step (list only)

- `assets/guides/editors/grid.md`, "Data and editing": duplicate, empty and extra CSV columns (keys `a (2)`, letters;
  blank captions); line breaks and the final line break stay; a single JSON object stays an object while it is the only
  row; plain values as `value` rows; large numbers are kept and edited as typed. "Errors and limits": read-only while the
  text cannot be read or is locked, script calls throw; a plain JSON root is not a table.
- `assets/guides/agents/pages.md`: one sentence at the grid editors: writes are refused while the grid shows an error.
- `GridEditorFacade.ts` `GRID_EDITOR_HELP` and member summaries (`rows`: large numbers are strings; `columns`: `name`
  may be `""`; the mutators throw when the grid is read-only).
- `src/renderer/api/types/grid-editor.d.ts` and `assets/editor-types/grid-editor.d.ts` (identical today): the same facts
  on `rows`, `columns` and the mutators.

## Tests

New file `integration-test/tests/editors/grid/write-back.test.mjs`. Style of `emptied-csv.test.mjs`: copy `switchTo`,
`editCell`, `save`, `headerOn`, `cell`, and `applyColumns` from `columns-kept.test.mjs`; one page per test, closed with
`closePage` from `../helpers.mjs`. Texts are compared exactly, read with `fs.read`. All data is made up. "Edit (r, k, v)"
means `editCell(ctx, cell(r, k), v)`. Extra helpers:

```js
/** For pages that show no rows: `open` of pilot-helpers waits for rows. */
async function openByName(ctx, file, content, editorId) { /* fs.write, pages.openFile, wait editor.id */ }
async function refusal(action) {
    try { await action(); } catch (error) { return String(error.message); }
    return 'not refused';
}
```

**1. `A header CSV keeps duplicate and empty headers, extra fields and its line breaks`**
File `dup/sheet.csv`:
`'tag,tag,,,note\r\nred,blue,1,2,"line one\r\nline two",x1\r\nsea,sky,3,4,plain\r\n'`.
Steps: open in `grid-csv`, header on, expect column keys `['tag','tag (2)','c','d','note','f']` and names
`['tag','tag','','','note','']`. Edit Columns, click `cell(2,'visible')`, Apply. Edit (1, `note`, `z`), save.
Expected: `'tag,tag,,,note\r\nred,blue,1,2,"line one\r\nline two",x1\r\nsea,sky,3,4,z\r\n'`.
Then switch to Monaco, set the content (script) to the saved text with header `tag,tag,c,,note`, switch back, expect
names `['tag','tag','c','','note','']`, Edit (1, `note`, `y`), save: the same text with header `tag,tag,c,,note` and `y`.
Unfixed: the key assertion fails (`tag`, `''`, `note`).

**2. `A renamed-back key is written and rows shorter than the header show`**
File `caption/people.csv`: `'name;city\nAda;Kyiv'` (no final break). Steps: header on; Edit Columns, edit (0, `newKey`,
`x`), edit (0, `newKey`, `name`), Apply; wait modified; save.
Expected: `'x;city\nAda;Kyiv'` (the grid header shows `x`). Unfixed: the page never becomes modified.
Second page `caption/short.csv`: `'a,b,c\n1,2\n'`, header on, expect column keys `['a','b','c']`, Edit (0, `a`, `9`), save:
`'a,b,c\n9,2,\n'`. Unfixed: passes (the grid draws such a file today).

**3. `A single JSON object stays an object with its line breaks`**
File `object/one.json`: `'{\r\n    "name": "Ada",\r\n    "age": 36\r\n}\r\n'`. Edit (0, `name`, `Bo`), save:
`'{\r\n    "name": "Bo",\r\n    "age": 36\r\n}\r\n'`. Then `editor.addRows(1)`, click the `name` header, save:
`'[\r\n    {\r\n        "name": "Bo",\r\n        "age": 36\r\n    },\r\n    {}\r\n]\r\n'`.
Unfixed: the first save is an array with `\n`.

**4. `Large numbers survive edits and a column rename`**
File `ids/ids.json`, written with `\n`, 4 spaces, final break:

```json
[
    {
        "id": 12345678901234567890,
        "id_str": "12345678901234567890",
        "meta": {
            "ref": 9223372036854775807,
            "rate": 0.1000000000000000000001
        },
        "name": "alpha"
    },
    {
        "id": 5,
        "id_str": "5",
        "meta": {
            "ref": 1e400,
            "rate": 1
        },
        "name": "beta"
    }
]
```

Each save is compared with this text plus the changes made so far:
(a) Edit (0, `name`, `z`): only `"alpha"` -> `"z"`. Unfixed fails here (`12345678901234567000`, `null` for `1e400`).
(b) Edit (1, `id`, `98765432109876543210`): `"id": 98765432109876543210`.
(c) Edit Columns, edit (0, `newKey`, `key`), Apply: both `"id":` lines become `"key":`, numbers unchanged.
(d) Edit (0, `key`, `7`): `"key": 7`. (e) Edit (0, `key`, `abc`): `"key": 0`. (f) Click the cell (1, `key`) (still a kept number), press Escape,
press Delete, save: `"key": null`.

**5. `Plain JSONL lines stay plain`**
File `plain/values.jsonl`: `'5\r\n"five"\r\nnull\r\n12345678901234567890\r\n{"value":1,"tag":"a"}\r\ntrue\r\n'`.
Edit (0, `value`, `6`), save: the same text with first line `6`. Edit (0, `tag`, `x`), save: first line
`{"value":6,"tag":"x"}`. Unfixed: every plain line is `{"value":...}`.

**6. `A null item and arrays of arrays are written as they were`**
File `plain/mixed.json`: `'[\n    {\n        "a": 1\n    },\n    null\n]\n'`. Edit (0, `a`, `2`), save: same text with
`2`. Edit (1, `value`, `x`), save: `null` -> `"x"`. Unfixed: the page fails to build rows (`Object.keys(null)`), so
opening times out. Second page `plain/matrix.json` (`JSON.stringify([[1,2],[3,4]], null, 4) + '\n'`): Edit (0, `1`, `9`),
save: `JSON.stringify([[1,9],[3,4]], null, 4) + '\n'`. This half guards today's behavior and passes before the fix.

**7. `A grid that could not read its text refuses every change`**
Two pages opened with `openByName` in `grid-json`: `broken.grid.json` = `'{ broken\n'`, and `secret.grid.json` = the
result of `shell.encryption.encrypt` of `'[{"a":"x"}]'` with a made-up password. For each, with `editor` of the page:
`addRows(1)`, `addColumns(1)`, `editCell('a','0','y')`, `deleteRows(['0'])`, `deleteColumns(['a'])` each give a `refusal`
containing `The grid is read-only`; then `content` equals the file text and `modified` is `false`.
Unfixed: `addRows` is `not refused` (the broken page's text also becomes `[{}]`).

**8. `A plain JSON value is not an empty table`**
`number.grid.json` = `'5\n'`: `rowCount` 0; the text of `[data-name="grid-editor-root"]` contains
`This JSON is a single value`; `addRows(1)` is refused; content and `modified` unchanged.
Unfixed: an empty grid, and `addRows` writes `[{}]`.

Every test name starts with `Write-back: `, so the run is `npm run test:ui -- --test "Write-back:"` (only the new file):
once on the unfixed code, once after the fix. No full or area run.

### Results (2026-12-22)

Run as `npm run test:ui -- --area editors/grid --test "Write-back:"`.

| Test (`Write-back: ...`) | Unfixed code | Unfixed failure | After the fix |
|---|---|---|---|
| 1 header CSV | fails, as expected | column keys are `tag`, `''`, `note` | passes |
| 2 a renamed-back key is written | fails, as expected | the page never becomes modified | passes |
| 2 rows shorter than the header show | passes | none (today's grid draws the file) | passes |
| 2 an empty field of a one-column CSV (added by the review) | not run | the row is written as a blank line and lost on the next read (seen with the codec alone) | passes |
| 3 single JSON object | fails, as expected | saved as an array with `\n` | passes |
| 4 large numbers | fails, as expected | `12345678901234567000`, rounded values | passes |
| 5 plain JSONL lines | fails, as expected | plain lines saved as `{"value":...}` | passes |
| 6 a null item | fails, as expected | `Cannot convert undefined or null to object` on the switch to the Grid | passes |
| 6 arrays of arrays (guard) | **fails**, expected to pass | today's save has no final line break | passes |
| 7 refuses every change | fails, as expected | `addRows`, `addColumns` not refused | passes |
| 8 a plain JSON value | fails, as expected | an empty grid instead of the message | passes |

After the fix: `npm run test:ui -- --area editors/grid --test "Write-back:"`, 10 passed, 0 failed. `npm run typecheck` and `npm run lint` pass.

Changes to the specified steps: the second pages of tests 2 and 6 are separate tests.

## Concerns (decided)

- **A column `validate` is needed.** The design's rule "other text that is a JSON number is written as a number" cannot
  be met in the serializer alone, because av-grid has already rounded the typed text.
- **Typing a huge number into a file that had none** still rounds, as today: such a document has no validator.
- **Rows shorter than the widest row** (inside the header, and in a headerless file) are still padded with empty fields,
  as today. Only the fields past the header are left out. Keeping short rows short would need the source field count per
  row; not part of this task.
- **Trailing extra columns** are recognized by key and empty name. Renaming such a key in Edit Columns gives it a caption,
  so it gets a header cell. That is a user action.
- **Mixed LF/CRLF in a CSV** is read as records and written with the first record's break (today a stray `\r` stays inside
  a cell, or two lines merge). A lone `\r` in such a file stays in its cell. A CR-only file that has a `\n` inside a
  quoted field is not recognized as CR; accepted.
- **Sorting a number column with kept numbers:** the cells are strings, so `exactColumn` gives the column a `sortValue`
  that returns `Number(text)` for them. They sort among the ordinary numbers as today (two values that round to the same
  double keep file order). No test: a case where the order differs needs its own page; check it in the smoke test.
- **A kept number pasted into another, ordinary number column** is rounded there.
- **JSON indentation** stays 4 spaces. `100.0` is still written as `100`: the value is the same.
- **Column keys** of files without duplicate or empty headers are unchanged.
- No `window.persephone` change, so no bridge version bump.

## Acceptance criteria

- [x] A one-cell edit of a header CSV with duplicate, empty and extra columns and CRLF changes that cell only.
- [x] A single JSON object, plain JSON/JSONL items, CRLF and the final line break are kept.
- [x] Numbers a double cannot hold are unchanged after edits and renames, and can be edited without rounding.
- [x] A header CSV whose rows are all shorter than the header shows and saves.
- [x] With a parse error, a plain root or a locked file, every mutator throws, nothing is written, and Edit Columns is
      disabled.
- [x] Edit Columns leaves empty captions empty; a caption the grid shows is in the file.
- [x] `npm run typecheck` and `npm run lint` pass.
- [x] A short live smoke test.

## Files changed

| File (under `src/renderer/editors/grid/` unless a full path) | Change |
|---|---|
| `utils/exact-numbers.ts` | new |
| `formats/GridCodec.ts` | `GridDocument`, plain rows, text layout |
| `formats/csv-codec.ts`, `json-codec.ts`, `jsonl-codec.ts` | rewritten |
| `utils/grid-utils.ts` | skip non-object rows; kept numbers in detection and `rewriteRowKeys` |
| `GridColumnSettings.ts` | names from the file |
| `GridEditor.ts` | document, `canWrite`, mutator guard, caption write |
| `GridBodyView.ts`, `GridEditorView.ts` | read-only options, Edit Columns disabled |
| `components/ColumnsOptions.ts` | empty caption, type change, refusal |
| `src/renderer/scripting/api-wrapper/GridEditorFacade.ts` | guard before argument checks |
| `src/renderer/editors/log-view/items/GridOutputView.ts` | object rows only |
| `src/renderer/core/utils/csv-utils.ts` | `record_delimiter` |
| `src/shared/i18n/en/editors.ts` | `gridPlainJsonRoot` |
| `integration-test/tests/editors/grid/write-back.test.mjs` | new |

**Existing tests:** no assertion in `integration-test/tests/` changes. JSON and JSONL results are compared after
`JSON.parse`, through `lines()` or with `includes`, and the exact CSV texts in `emptied-csv.test.mjs` come from sources
that end with `\n`. The `SyntaxError:` and `Line 2:` texts of `Malformed JSON and JSONL show the parse error panel`
stay.

**No change:** `index.ts`, `utils/grid-format.ts`, `components/CsvOptions.ts`, `core/utils/parse-utils.ts`,
`src/renderer/uikit/DataGrid/`, `av-grid`, `base/content-host-slot.ts`, `content-host/`.

## Seen, not in scope

Backlog rows (`doc/tasks/backlog.md` table form):

| Title | Description | Priority |
|-------|-------------|----------|
| The Grid drops empty lines of CSV and JSONL | Any write removes empty lines. Seen in US-2463. | Medium |
| Edit Columns damages array-of-arrays rows | `rewriteRowKeys` turns an array row into an object on a rename or type change, and a column added to an array row is not written. Seen in US-2463. | Medium |
| A column added from the grid menu is not written | No write is queued until a cell changes, so the new column is lost on a switch. Seen in US-2463. | Low |
| A huge number typed into an ordinary number column is rounded | Also a kept number pasted into another number column. Only columns that already hold such numbers keep the text. Seen in US-2463. | Low |
| Edit Columns: a second key change does not reach the caption | Renaming a key twice in one popover leaves the first new key as the caption. Seen in US-2463. | Low |
