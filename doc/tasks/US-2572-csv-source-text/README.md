# US-2572: CSV rows are written from their source text; one decision about the delimiter

## Status

**Status:** Done (2026-12-24)
**Epic:** [EPIC-276](../../epics/EPIC-276.md)
**Findings:** EDC2-1, EDC2-B6, EDC2-B2 ([report](../../reviews/code-review-2026-12-24/08-editors-content.md))
**Needs first:** [US-2571](../US-2571-json-source-text/README.md) (`grid/formats/source-text.ts`, `newRow` of `csv-codec.ts`)

## Goal

A Grid edit of a CSV file changes only the records and fields that the user changed: quoting, blank lines, short and long rows, line
breaks and the final line break of everything else stay. The delimiter is decided in one place, is shown on the toolbar, and a choice of
the user or a script is never guessed again.

## Background

- `grid/formats/csv-codec.ts`: `parse` reads with `csvToRecords` (`core/utils/csv-utils.ts`, csv-parse with `relax_quotes`,
  `skip_empty_lines`, `relax_column_count`, records split at CRLF/LF, or at CR in a text with no LF). `serialize` writes everything from
  values. `detectOptions` counts `, ; \t |` in the first five lines joined, inside quotes too.
- **The writer is av-grid's `recordsToCsv`** (imported through `uikit/DataGrid`), not csv-stringify. A field is quoted when it holds `"`,
  the delimiter, CR or LF. Values: null/undefined `""`, boolean `true`/`false`, non-finite number `""`, Date ISO, object JSON.
  `recordsToCsv` of `core/utils/csv-utils.ts` is not used by the Grid.
- `GridEditor.onHostAttached` guesses the delimiter again when the saved one is `","`, which is both the default and a user's choice.
  `GridEditor.setDelimiter` is used by the CSV Options popup (`components/CsvOptions.ts`) and by `GridEditorFacade.setCsvDelimiter`.
- The toolbar button (`GridEditorView.csvButtonProps`) says `?-csv`. No test and no guide names that text; they use
  `data-name="grid-csv-options"`.
- Settings live in `host.editorSettings["grid-csv"]` (`ContentHostSlot.mirrorSettings`). `PagesLifecycleModel.addEditorPage` can seed them:
  `markdown/TableBlock.ts` (comma CSV, `csvWithColumns`), `board/board-open-content.ts` (`csvWithColumns` only).
  `descriptor-migrations.ts` `promoteLegacyGridSettings` writes `csvDelimiter: ","` for very old descriptors.
- The echo guard does not give the Grid's own write back to it, so the document must keep the written text as its new source.
- The text has no BOM here: the content pipe strips it and writes it back.

## Design

| Rule | Owner |
|---|---|
| Where records and fields are (agrees with csv-parse) | `formats/csv-records.ts` (new) |
| Which text a record gets; new field text; short rows | `formats/csv-source.ts` (new) |
| Head, gaps, tail of the record list | `formats/source-text.ts` `writeList` (US-2571) |
| Which delimiter a document uses; what a delimiter may be | `formats/csv-delimiter.ts` (new) |

- **Lazy.** The records are found at the first write. When their number is not rows (+ 1 header), the whole text is written by today's
  code for that document.
- **Compare, never track.** Each record is compared with the live values. An equal record keeps its bytes (`sameRecord`, no allocation per
  field). Else it is read field by field and each field keeps its text when it reads as the value.
- **Which field belongs to which column:** by column key; a key that is new while the old key at that place is gone is a rename and stays
  at its place; else the column was added. When two keys were swapped, the field at the column's place is used if it holds the value.
- **A changed field** that was quoted stays quoted. New text is quoted when today's writer would quote it (and when a multi-character
  delimiter would be found across the end of the field, which today's writer misses).
- **Short records stay short.** In a record that exists, fields are written up to the last one that the record had and that is still a
  column, that has a value, or that the user added. **A new row is written at full width, as today** (header CSV: up to the last column
  with a caption or a value).
- **Irregular records** (`"a"b`): kept while the values are equal; an edit writes every field of that record anew.
- **One record that would be empty** is written `""` (a blank line is skipped on the next read).
- **A file that would be white space only** reads as empty: the first field of the first record is quoted.
- **Lone CR** is text only while the file has an LF, and not directly before one. When a write would break that, the affected records are
  written with quoted fields.
- **Deleted records** take the line breaks before them, also blank lines (`writeList`).

### Where the epic design does not hold

1. **Irregular records cannot be read with `csvToRecords` one at a time.** It returns `[]` for a record of white space (`trim()`), and it
   picks the record delimiter from the text it gets, so a record with a lone CR from an LF file is split. `readCsvRecord` computes the
   values itself; the fuzz check compares it with csv-parse.
2. **The short-row rule cannot apply to new rows.** By its letter a new row with one typed cell is `z`, and the existing test
   `emptied-csv` expects `z,`. It applies to records that the source has.
3. **Fields do not use `SourceList`.** A CSV record has no gaps of its own: its fields are joined with the delimiter.
4. **`writeList` needs a source item.** A text without records (empty file, after "delete all") is joined in `csv-source.ts`.
5. **The delimiter is settled at the first readable text that is not blank**, which is the attach for every file. A new empty page or a
   locked document is decided when its text arrives, so a saved delimiter is not replaced by a guess over cipher text.
6. "The rule of today's writer" is av-grid's rule (see Background).

## Implementation plan

Line numbers move: US-2571, US-2573 and US-2574 change `GridEditor.ts` and `GridEditorView.ts` too. Source files use CRLF.

- [x] Write the tests of [Tests](#tests) first and see them fail.
- [x] Add `src/renderer/editors/grid/formats/csv-records.ts`:

```ts
/**
 * Reads CSV text exactly as `csvToRecords` (csv-parse with `relax_quotes`, `skip_empty_lines` and
 * CRLF/LF, or CR in a text with no LF) does, but keeps the positions.
 */
export interface CsvField {
    start: number;
    end: number;
    value: string;
    quoted: boolean;
    /** A quote closed the field before a text: `"a"b`. The quotes are part of the value. */
    irregular: boolean;
}

export interface CsvRecords {
    starts: number[];
    ends: number[];
}

/** Length of the line break at `at`, or 0. */
function breakLength(text: string, at: number, crOnly: boolean): number {
    const char = text.charCodeAt(at);
    if (crOnly) return char === 13 ? 1 : 0;
    if (char === 10) return 1;
    return char === 13 && text.charCodeAt(at + 1) === 10 ? 2 : 0;
}

/**
 * Read one record that starts at `from`. `end` is where its text ends (before the line break),
 * `next` where the next one starts. Undefined: a quote is not closed.
 */
export function readCsvRecord(
    text: string, from: number, delimiter: string, crOnly: boolean, fields?: CsvField[],
): { end: number; next: number } | undefined {
    const length = text.length;
    const first = delimiter.charCodeAt(0);
    const single = delimiter.length === 1;
    let at = from;
    for (;;) {
        const start = at;
        let value = "";
        let quoted = false;
        let irregular = false;
        if (text.charCodeAt(at) === 34) {
            quoted = true;
            let chunk = ++at;
            for (;;) {
                at = text.indexOf("\"", at);
                if (at < 0) return undefined;
                if (text.charCodeAt(at + 1) !== 34) break;
                if (fields) value += text.slice(chunk, at + 1);
                chunk = at += 2;
            }
            if (fields) value += text.slice(chunk, at);
            at++;
            if (at < length && !breakLength(text, at, crOnly) && !text.startsWith(delimiter, at)) {
                irregular = true;
                quoted = false;
                if (fields) value = `"${value}"`;
            }
        }
        // Unquoted text (or what follows an irregular closing quote): quotes are text here.
        const tail = at;
        let lineEnd = 0;
        for (; at < length; at++) {
            const char = text.charCodeAt(at);
            if (char === 10 || char === 13) {
                lineEnd = breakLength(text, at, crOnly);
                if (lineEnd) break;
            }
            if (char === first && (single || text.startsWith(delimiter, at))) break;
        }
        if (fields) {
            if (at > tail) value += text.slice(tail, at);
            fields.push({ start, end: at, value, quoted, irregular });
        }
        if (at >= length) return { end: at, next: at };
        if (lineEnd) return { end: at, next: at + lineEnd };
        at += delimiter.length;
        // A delimiter at the very end leaves one more, empty, field.
    }
}

/**
 * A record whose quotes all open and close a field, in an LF file: found by the RegExp engine, which is
 * faster than the loop of `readCsvRecord`; that loop reads every other record.
 */
function plainRecord(delimiter: string): RegExp | undefined {
    if (delimiter.length !== 1) return undefined;
    const d = `\\u${delimiter.charCodeAt(0).toString(16).padStart(4, "0")}`;
    const field = `(?:"[^"]*(?:""[^"]*)*"|[^"\\r\\n${d}]*)`;
    return new RegExp(`${field}(?:${d}${field})*(?=\\r\\n|\\n|$)`, "y");
}

function matchesAt(pattern: RegExp, text: string, at: number): boolean {
    pattern.lastIndex = at;
    try {
        return pattern.test(text);
    } catch {
        return false; // a record with a million quotes or fields overflows the RegExp stack
    }
}

/** All records; blank lines are no records. Stops after `limit`. Undefined: a quote is not closed. */
export function scanCsvRecords(text: string, delimiter: string, limit = Infinity): CsvRecords | undefined {
    const crOnly = !text.includes("\n");
    const newline = crOnly ? "\r" : "\n";
    const starts: number[] = [];
    const ends: number[] = [];
    let at = 0;
    let quote = text.indexOf("\"");
    const regular = crOnly ? undefined : plainRecord(delimiter);
    while (at < text.length && starts.length < limit) {
        if (quote >= 0 && quote < at) quote = text.indexOf("\"", at);
        const found = text.indexOf(newline, at);
        const lineEnd = found < 0 ? text.length : found;
        let end: number;
        let next: number;
        if (quote < 0 || quote > lineEnd) {
            // No quote in this line: the line is the record.
            end = !crOnly && found > at && text.charCodeAt(found - 1) === 13 ? found - 1 : lineEnd;
            next = found < 0 ? lineEnd : found + 1;
        } else if (regular && matchesAt(regular, text, at)) {
            end = regular.lastIndex;
            next = end + (text.charCodeAt(end) === 13 ? 2 : 1);
        } else {
            const record = readCsvRecord(text, at, delimiter, crOnly);
            if (!record) return undefined;
            ({ end, next } = record);
        }
        if (end > at) {
            starts.push(at);
            ends.push(end);
        }
        at = next;
    }
    return { starts, ends };
}
```

- [x] Add `src/renderer/editors/grid/formats/csv-delimiter.ts`:

```ts
import { readCsvRecord, scanCsvRecords, type CsvField } from "./csv-records";

const CANDIDATES = [",", ";", "\t", "|"];
const SAMPLE_RECORDS = 20;

/** How often `delimiter` splits each of the first records; quoted text does not count. */
function splitCounts(text: string, delimiter: string): number[] {
    const records = scanCsvRecords(text, delimiter, SAMPLE_RECORDS);
    if (!records) return [];
    const crOnly = !text.includes("\n");
    return records.starts.map((start) => {
        const fields: CsvField[] = [];
        readCsvRecord(text, start, delimiter, crOnly, fields);
        return fields.length - 1;
    });
}

/** An equal count in every record wins, then the higher count, then the order above. */
export function detectCsvDelimiter(text: string): string {
    let best = ",";
    let bestScore = 0;
    for (const delimiter of CANDIDATES) {
        const counts = splitCounts(text, delimiter);
        const total = counts.reduce((sum, count) => sum + count, 0);
        if (!total) continue;
        const equal = counts.every((count) => count === counts[0]);
        const score = (equal ? 1e9 : 0) + total / counts.length;
        if (score > bestScore) {
            best = delimiter;
            bestScore = score;
        }
    }
    return best;
}

/** The delimiter of a document that is attached. */
export function csvDelimiterFor(text: string, remembered: string, chosen: boolean): string {
    if (remembered && (chosen || splitCounts(text, remembered).some((count) => count > 0))) return remembered;
    return detectCsvDelimiter(text);
}

/** csv-parse refuses an empty delimiter; a quote or a line break in it would change what a record is. */
export function isCsvDelimiter(delimiter: unknown): delimiter is string {
    return typeof delimiter === "string" && delimiter.length > 0 && !/["\r\n]/.test(delimiter);
}
```

- [x] Add `src/renderer/editors/grid/formats/csv-source.ts` (uses `writeList`, `ListEntry`, `SourceList` of US-2571 unchanged):

```ts
import { readCsvRecord, scanCsvRecords, type CsvField } from "./csv-records";
import { writeList, type ListEntry, type SourceList } from "./source-text";

/** A source list and the key of each of its records. */
interface CsvList extends SourceList {
    readonly keys: readonly string[];
}

/** The key of the header record; row keys are digits or `r<n>`. */
const HEADER = "header";

/** The text of a cell, by the rule of the writer (av-grid `recordsToCsv`). */
export function csvCellText(value: unknown): string {
    if (value === undefined || value === null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "object") {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
}

const quoteCsv = (text: string) => `"${text.replace(/"/g, "\"\"")}"`;

/** True when the delimiter would be found inside `text` or across its end. */
function hasDelimiter(text: string, delimiter: string): boolean {
    return delimiter.length === 1 ? text.includes(delimiter) : (text + delimiter).indexOf(delimiter) < text.length;
}

function writeCsvField(value: string, delimiter: string, keepQuotes: boolean): string {
    return keepQuotes || value.includes("\"") || value.includes("\r") || value.includes("\n")
        || hasDelimiter(value, delimiter) ? quoteCsv(value) : value;
}

/**
 * The fast test for a record whose fields are in the column order: nothing is allocated for a field.
 * `cell(j)` is the text of column j. False only means "read the record field by field".
 */
function sameRecord(
    text: string, start: number, end: number, width: number, cell: (j: number) => string, delimiter: string,
): boolean {
    let at = start;
    for (let j = 0; j < width; j++) {
        const value = cell(j);
        let next: number;
        if (at < end && text.charCodeAt(at) === 34) {
            if (value.includes("\"")) {
                const quoted = quoteCsv(value);
                if (!text.startsWith(quoted, at)) return false;
                next = at + quoted.length;
            } else {
                next = at + value.length + 2;
                if (!text.startsWith(value, at + 1) || text.charCodeAt(next - 1) !== 34) return false;
            }
        } else {
            next = at + value.length;
            if (!text.startsWith(value, at) || hasDelimiter(value, delimiter)) return false;
        }
        if (next === end) {
            // A short record: the other columns must have no value.
            for (j++; j < width; j++) if (cell(j) !== "") return false;
            return true;
        }
        if (next > end || !text.startsWith(delimiter, next)) return false;
        at = next + delimiter.length;
    }
    return false; // the record has more fields than there are columns
}

/** What one write needs to know about the columns. */
interface CsvLayout {
    /** For each column, the source field that holds its values, or -1 for a column the user added. */
    from: number[];
    /** Field j is column j for all j. */
    inOrder: boolean;
    /** A new record has at least this many fields. */
    minWidth: number;
}

function csvLayout(sourceKeys: readonly string[], keys: readonly string[], minWidth: number): CsvLayout {
    const current = new Set(keys);
    const from = keys.map((key, j) => {
        const at = sourceKeys.indexOf(key);
        if (at >= 0) return at;
        // A renamed key: its column stayed at its place.
        return j < sourceKeys.length && !current.has(sourceKeys[j]) ? j : -1;
    });
    return { from, inOrder: from.every((at, j) => at === j), minWidth };
}

/** A first write has no source record: join the records. */
function joinRecords(texts: readonly string[], eol: string, tail: string): SourceList {
    const starts: number[] = [];
    const ends: number[] = [];
    let at = 0;
    for (const text of texts) {
        starts.push(at);
        ends.push(at + text.length);
        at += text.length + eol.length;
    }
    return { text: texts.join(eol) + tail, starts, ends };
}

/** The text of one record, or undefined when its source text already says these values. */
function patchRecord(
    source: CsvList, record: number, values: readonly string[], layout: CsvLayout,
    delimiter: string, crOnly: boolean, quoteFirst: boolean, rewrite: boolean,
): string | undefined {
    const { text } = source;
    const raw = record >= 0 ? text.slice(source.starts[record], source.ends[record]) : "";
    const fields: CsvField[] = [];
    if (record >= 0) readCsvRecord(raw, 0, delimiter, crOnly, fields);
    const irregular = fields.some((field) => field.irregular);
    const parts: string[] = [];
    let width = record >= 0 ? 0 : layout.minWidth;
    let unchanged = record >= 0;
    let used = 0;
    for (let j = 0; j < values.length; j++) {
        const value = values[j];
        const at = layout.from[j];
        let field: CsvField | undefined = fields[at];
        // Two keys swapped by Edit Columns: the values stayed where they were.
        if (field?.value !== value && at !== j && fields[j]?.value === value) field = fields[j];
        const same = field !== undefined && field.value === value;
        if (same) used++;
        else if (field !== undefined || value !== "") unchanged = false;
        parts.push(same && !irregular && !rewrite && !(quoteFirst && j === 0)
            ? raw.slice(field!.start, field!.end)
            : writeCsvField(value, delimiter, (quoteFirst && j === 0) || (!irregular && !!field?.quoted)));
        // Short records stay short.
        if (field !== undefined || value !== "" || (record >= 0 && at < 0)) width = Math.max(width, j + 1);
    }
    if (unchanged && !quoteFirst && !rewrite && layout.inOrder && used === fields.length) return undefined;
    // A blank line is skipped on the next read.
    return parts.slice(0, width).join(delimiter) || "\"\"";
}

export interface CsvSourceFacts {
    delimiter: string;
    withHeader: boolean;
    /** The column key of each field, as parsed. */
    keys: readonly string[];
    /** Columns that only hold fields past the header. */
    extraKeys: ReadonlySet<string>;
    eol: string;
    finalBreak: boolean;
    rowCount: number;
    rowKey(row: unknown): string;
}

/** A column as far as a write needs it. */
export interface CsvColumn {
    readonly key: unknown;
    readonly name?: string;
}

export interface CsvSource {
    write(rows: readonly unknown[], columns: readonly CsvColumn[]): string;
}

/** Undefined when the records of the text are not the parsed rows: then the writer writes all. */
export function createCsvSource(text: string, facts: CsvSourceFacts): CsvSource | undefined {
    const { delimiter, withHeader, extraKeys, eol } = facts;
    const records = delimiter ? scanCsvRecords(text, delimiter) : undefined;
    const headers = withHeader ? 1 : 0;
    // An empty text has no header record although the Grid may have been told there is one.
    if (!records || records.starts.length !== (facts.rowCount ? facts.rowCount + headers : text ? headers : 0)) {
        return undefined;
    }
    const keys = records.starts.map((_, i) => (i < headers ? HEADER : String(i - headers)));
    let source: CsvList = { text, keys, ...records };
    let sourceKeys = facts.keys;

    const write = (
        rows: readonly unknown[], columns: readonly CsvColumn[], quoteFirst: boolean, rewrite: ReadonlySet<number>,
    ): CsvList => {
        const fields = columns.map((column) => String(column.key));
        let minWidth = columns.length;
        while (minWidth > 0 && !columns[minWidth - 1].name && extraKeys.has(fields[minWidth - 1])) minWidth--;
        const layout = csvLayout(sourceKeys, fields, minWidth);
        const crOnly = !source.text.includes("\n");
        let map: Map<string, number> | undefined;
        let next = 0;
        const find = (key: string) => {
            // Rows are mostly where they were: look there before building a map.
            let at = source.keys[next] === key ? next : undefined;
            if (at === undefined) {
                map ??= new Map(source.keys.map((k, i) => [k, i]));
                at = map.get(key) ?? -1;
            }
            if (at >= 0) next = at + 1;
            return at;
        };
        const entries: ListEntry[] = [];
        const keys: string[] = [];
        let row: Record<string, unknown>;
        const headerCell = (j: number) => columns[j].name ?? fields[j];
        const rowCell = (j: number) => csvCellText(row[fields[j]]);
        const add = (key: string, cell: (j: number) => string) => {
            const from = find(key);
            const force = (quoteFirst && !entries.length) || rewrite.has(entries.length);
            if (from >= 0 && !force && layout.inOrder
                && sameRecord(source.text, source.starts[from], source.ends[from], fields.length, cell, delimiter)) {
                entries.push({ from });
                keys.push(key);
                return;
            }
            const values = fields.map((_, j) => cell(j));
            const text = patchRecord(
                source, from, values, layout, delimiter, crOnly,
                quoteFirst && !entries.length, rewrite.has(entries.length),
            );
            entries.push({ from, text });
            keys.push(key);
        };
        if (withHeader) add(HEADER, headerCell);
        for (row of rows as Record<string, unknown>[]) add(facts.rowKey(row), rowCell);
        const written = source.starts.length
            ? writeList(source, entries, eol)
            : joinRecords(entries.map((entry) => entry.text!), eol, facts.finalBreak ? eol : "");
        sourceKeys = fields;
        return { ...written, keys };
    };

    return {
        write(rows, columns) {
            const empty = !columns.length || (!rows.length && !withHeader);
            if (empty) {
                source = { text: "", keys: [], starts: [], ends: [] };
                sourceKeys = columns.map((column) => String(column.key));
                return "";
            }
            const before = source;
            const beforeKeys = sourceKeys;
            const rewrite = new Set<number>();
            let quoteFirst = false;
            let written: CsvList;
            for (;;) {
                source = before;
                sourceKeys = beforeKeys;
                written = write(rows, columns, quoteFirst, rewrite);
                const { text: out, ends } = written;
                const known = rewrite.size;
                // A lone CR is text only while the file has an LF, and not directly before one.
                const lostLf = before.text.includes("\n") && !out.includes("\n");
                for (let i = 0; i < ends.length; i++) {
                    if ((out.charCodeAt(ends[i] - 1) === 13 && out.charCodeAt(ends[i]) === 10)
                        || (lostLf && out.slice(written.starts[i], ends[i]).includes("\r"))) rewrite.add(i);
                }
                // A file of white space only reads as empty.
                const blank: boolean = !quoteFirst && !out.trim();
                quoteFirst ||= blank;
                if (!blank && rewrite.size === known) break;
            }
            source = written;
            return written.text;
        },
    };
}
```

- [x] `formats/csv-codec.ts`: import `createCsvSource`, `type CsvSource` and `getRowKey`; remove `detectOptions`. Rename today's `serialize`
  to `writeAll` (unchanged) and return (keep the `newRow` that US-2571 adds):

```ts
        // Built at the first write; the parsed text is released then (the source keeps its own).
        let original: string | undefined = content;
        let source: CsvSource | undefined;
        const facts = {
            delimiter: csvDelimiter, withHeader: csvWithColumns, keys, extraKeys, eol: rowDelimiter,
            finalBreak, rowCount: rows.length, rowKey: getRowKey,
        };
        const serialize = (liveRows: readonly unknown[], liveColumns: readonly Column[]): string => {
            if (original !== undefined) {
                source = createCsvSource(original, facts);
                original = undefined;
            }
            return source ? source.write(liveRows, liveColumns) : writeAll(liveRows, liveColumns);
        };
```

  No other closure of `parse` may use `content`, or the old text is never released.
- [x] `formats/GridCodec.ts`: remove `detectOptions?` from `GridCodec`.
- [x] `GridEditor.ts`:
  - `GridViewSettings` and `GridEditorState` get `csvDelimiterChosen: boolean` (default `false`); the mirror snapshot writes it.
  - Fields `private delimiterSettled = false;` and `private delimiterRemembered = false;`. In the mirror `apply`:

```ts
                    if (saved.csvDelimiter) {
                        s.csvDelimiter = saved.csvDelimiter;
                        this.delimiterRemembered = true;
                    }
                    if (saved.csvDelimiterChosen !== undefined) s.csvDelimiterChosen = saved.csvDelimiterChosen;
```

  - `onHostAttached` becomes only `this.reparseRows(host.state.get().content ?? "");`. In `reparseRows`, after the encryption gate and
    before `codec.parse`:

```ts
        // A changed delimiter parses through the state subscription of adoptHost: parse once.
        if (this.settleDelimiter(content)) return;
```

```ts
    /** Decide the delimiter once, at the first text there is. True: it changed. */
    private settleDelimiter(content: string): boolean {
        if (this.format !== "csv" || this.delimiterSettled || !content.trim()) return false;
        this.delimiterSettled = true;
        const { csvDelimiter, csvDelimiterChosen } = this.state.get();
        const remembered = this.delimiterRemembered || csvDelimiterChosen ? csvDelimiter : "";
        const delimiter = csvDelimiterFor(content, remembered, csvDelimiterChosen);
        if (delimiter === csvDelimiter) return false;
        this.state.update((s) => { s.csvDelimiter = delimiter; });
        return true;
    }
```

  - `setDelimiter`:

```ts
    setDelimiter = (delimiter: string): void => {
        if (!isCsvDelimiter(delimiter)) return;
        if (delimiter !== this.state.get().csvDelimiter) {
            this.flushPendingEdits();
            this.columnSettings.forget();
        }
        this.state.update((s) => {
            s.csvDelimiter = delimiter;
            s.csvDelimiterChosen = true;
        });
    };
```

- [x] `GridEditorView.ts`: the button shows the delimiter, and follows it:

```ts
const delimiterLabel = (delimiter: string) => (delimiter === "\t" ? "\\t" : delimiter === " " ? "space" : delimiter);
// csvButtonProps
children: untranslated(`${delimiterLabel(this.model.state.get().csvDelimiter)}-csv`),
// bindGridAvailability: one more subscription, released with the others
const unsubscribeDelimiter = this.model.state.subscribe(
    () => this.csvButton?.update(this.csvButtonProps()), (s) => s.csvDelimiter);
```

- [x] `markdown/TableBlock.ts` `openInGrid`: seed `{ csvWithColumns: true, csvDelimiter: ",", csvDelimiterChosen: true }` (the text is
  made by `tableToCsv`, so the delimiter is known). `board-open-content.ts` and scripts that use `addEditorPage` give no delimiter: detected.
- [x] `scripting/api-wrapper/GridEditorFacade.ts` `setCsvDelimiter`: after `requireCsv()`, throw
  `grid.setCsvDelimiter: the delimiter is a text without quotes and line breaks, for example ";".` when `!isCsvDelimiter(delimiter)`
  (today `""` breaks the parse and the grid turns read-only). Member summary: `Set the CSV delimiter; it is then kept and not detected.`
- [x] `api/types/grid-editor.d.ts`, `setCsvDelimiter` comment: add "The delimiter is kept with the document and is not detected again.
  Throws for an empty text, a quote or a line break." (`assets/editor-types/` is copied from it by the Vite plugin.)
- [x] `GridEditorFacade` `csvDelimiter` needs no change: the state always holds a delimiter.

## Check scripts (run again after implementation)

Throwaway scripts of the session, not in the repository. `build.mjs` uses `formats/csv-*.ts` and the real `csv-codec.ts`
when `formats/csv-source.ts` exists, else the draft in `proto/` with the codec patched in memory. "Today" is `csv-codec.ts` of commit
`9407747da` read with `git show`. The build aliases `uikit/DataGrid` to av-grid (no DOM).

| Command (in that folder) | Checks |
|---|---|
| `node build.mjs fuzz.ts out/fuzz.mjs; node out/fuzz.mjs <seed> 40000` | (0) the reader gives the records of `csvToRecords`, with the same error cases; (1) no change: output equals input; (2) three writes in a row after random cell edits (also null, numbers, booleans, objects), adds, deletes, column add, delete, move and rename read as today's output reads, without trailing empty fields; (3) one changed cell changes only the bytes of that field |
| `node build.mjs scen.ts out/scen.mjs; node out/scen.mjs` | the expected bytes of the UI scenarios, detection cases |
| `node build.mjs bench.ts out/bench.mjs; node --expose-gc --max-old-space-size=4096 out/bench.mjs <today\|next> <plain\|quoted>` | the table below |

Inputs are random: quotes in odd places, line breaks in cells, mixed CRLF/LF, CR-only, lone CR, blank lines, short and long rows, spaces,
unterminated quotes, delimiters `, ; \t | ::`, header on and off, empty and duplicate headers, one column.

Left out of check (2) or (3), where today's writer itself gives a text that does not read back: a line break typed into a CR-only file, a
multi-character delimiter next to a value with a part of it, and a result of white space only.

The draft passes seeds 1 to 6 with the `writeList` of US-2571 (the same text as the implemented `source-text.ts`). `big.ts` checks records
with millions of quotes, lines or fields (the RegExp stack). After implementation: seeds 1 to 8 and `big.ts`.

## Performance

About 50 MB, header on, one cell edited before each write; node, real codecs, one process per line. Heap in MB after GC above the text.
Other agents were working on the machine: one line varies up to 2x between runs.

| File (rows) | Code | open | first write | second write | heap open | heap after writes |
|---|---|---|---|---|---|---|
| plain (733,436) | today | 4.3–5.0 s | 500–515 ms | 500 ms | 246 | 296 |
| plain (733,436) | draft | 4.1–4.5 s | 470–510 ms | 385–470 ms | 246 | 316 |
| every text field quoted (606,671) | today | 3.8–3.9 s | 560–580 ms | 565–575 ms | 184 | 232 |
| every text field quoted (606,671) | draft | 3.8–3.9 s | 660–675 ms | 485–580 ms | 184 | 254 |

Open runs the same code in both. The first write of a file with many quotes is about 0.1 s slower (it finds the records); every other
write is equal or faster. Today's writer also removes the quotes, so its output of the second file is shorter. A record is found by a
RegExp where all its quotes open and close a field; with the character loop for every record that first write was clearly slower.

## Tests

New file `integration-test/tests/editors/grid/csv-source-text.test.mjs` (scenario 3 sends the header drag as DOM drag events: real mouse
input cannot finish a native drag in the app window), names start with `CSV source text:`
(`npm run test:ui -- --area editors/grid --test "CSV source text:"`). Helpers as in `write-back.test.mjs` (`editCell`, `save`, `headerOn`,
`scenario`, `switchTo`). Exact bytes: after `save`, `readFileSync(page.filePath, "utf8")` from `node:fs` (keeps the BOM as `\uFEFF`).
"Cell r/k" is `cell(r, k)`. Each step ends with save and `toBe(expected)`. All inputs are JavaScript string literals.

1. **`one cell edit changes one field`**. File `cells.csv`, `'\uFEFFname,code,note\r\n"007","",5" pipe\r\n\r\nbo,x\n"line\r\ntwo",7,z\r\ncy,9,"q"\r\n'`; header on; 4 rows.
   - Type `zed` in 1/name: the input with `bo,x` replaced by `zed,x`.
   - Type `8` in 0/name: also `"007"` replaced by `"8"` (quoted digits stay quoted; `""` and `5" pipe` stay).
   - Click 3/note, Escape, Delete: also `cy,9,"q"` replaced by `cy,9,""`.
2. **`added and deleted rows move no other line`**. `rows.csv`, `'name,code\n"007",1\n\nbo,2\ncy,3'`; header on; 3 rows.
   - Click `.avg-add-row`, type `new` in 3/name: `'name,code\n"007",1\n\nbo,2\ncy,3\nnew,'`.
   - Click 1/name, Escape, Ctrl+Delete: `'name,code\n"007",1\ncy,3\nnew,'`.
   - Click 0/name, Escape, Ctrl+Insert, type `top` in 0/name: `'name,code\ntop,\n"007",1\ncy,3\nnew,'`.
3. **`a moved column keeps the text of its fields`**. `move.csv`, `'a,b,c\n"1",2,"x, y"\n4\n\n7,8,9\n'`; header on. Drag the header of `c`
   onto the left half of the header of `a` (`screen.dragTo` on `.avg-header-cell[data-column-key="…"]`), wait for column keys `c,a,b`,
   type `70` in 2/a: `'c,a,b\n"x, y","1",2\n,4\n\n9,70,8\n'`.
4. **`a chosen delimiter stays`** (EDC2-B2). `choice.csv`, `'k;v\nx;"a, b"\ny;c,d\n'`.
   - `csvDelimiter` is `;` and the text of `[data-name="grid-csv-options"]` contains `;-csv`.
   - Header on; open CSV Options, click `[data-name="csv-options-delimiter"] [data-type="radio"]` nth 0, Escape. Delimiter `,`, button `,-csv`.
   - `switchTo` monaco and back: `,`.
   - Wait until the session file (`openFiles0.json`, as `waitForSavedSession` of `core/session/session.test.mjs`) holds
     `csvDelimiterChosen`, then `ctx.restartApp()`: delimiter `,`.
   - Type `z` in 1/`k;v`: `'k;v\nx;"a, b"\nz,d\n'`.
5. **`the delimiter is detected outside quotes`**. `detect.csv`, `'name;note\nAda;"a, b, c, d"\nBo;e\n'`: delimiter `;`; header on; rows
   `[{name:'Ada',note:'a, b, c, d'},{name:'Bo',note:'e'}]`; type `z` in 1/note: `'name;note\nAda;"a, b, c, d"\nBo;z\n'`.

6. **`the default delimiter of an empty page is no decision`** (added at the review of the result: the settings saved the default `,` of an empty
   page as a decision). Open an empty CSV, switch to Text, write `name;price\nx;1,5\n`, switch back: delimiter `;`. Failed before the fix
   (`GridEditor` saves the delimiter only when it is settled or chosen), passes after it.

On today's code all five fail: 1 to 3 at the first saved bytes (quotes dropped, blank lines removed, short rows padded), 4 at the button
text `?-csv` (without that line: at the switch back, delimiter `;`), 5 at the delimiter (`,`).

The bytes of 1 to 5 come from `scen.ts` or from the fuzzed code; the header drag of scenario 3 was not run.

**Existing tests that change:** `write-back.test.mjs` "Rows shorter than the header show": expected `'a,b,c\n9,2,\n'` becomes `'a,b,c\n9,2\n'`
(the short row stays short). The other tests of `emptied-csv`, `options`, `columns-kept`, `open-formats`, `write-back` and `live-rows`
keep their expectations (checked by reading them).

## Results (implementation)

- Before the change the five new tests failed: 1, 2, 3 at the saved bytes (quotes, blank lines, short rows), 4 at the button text
  `?-csv` (without the button lines: at the switch back the delimiter is `;` again), 5 at the delimiter `,`.
- After: the five tests pass. `Write-back:` 11/11 (with the changed expectation), the 4 `emptied-csv` tests, the `options` CSV test,
  the `columns-kept` CSV tests and `Grid opens CSV with headers` pass. Typecheck and lint pass.
- Check scripts on the implemented files: `fuzz.ts` passes for seeds 1 to 8, 4711, 90210 and 31337 (40,000 runs each); `scen.ts`,
  `big.ts` and `big2.ts` give the expected results. 50 MB (next): first/second write 454/351 ms (plain), 634/518 ms (quoted).
- Corrected against the code blocks above: `blank` in `csv-source.ts` needs a type annotation.

## Concerns

- A CR-only file in which a line break is typed into a cell does not read back (today too: `csvToRecords` then splits at LF only).
- A remembered delimiter that no longer splits the text is detected again. A one-column file is therefore detected at each attach, and a
  value such as `a;b` typed into it becomes two columns after a switch (today too).
- Settings from released versions that already hold a wrong `;` (after EDC2-B2) keep it while it splits; the user picks `,` once.
- A rename together with a delete in one Apply can lose the quotes of the renamed column (the values are right).
- An edit in a record of a one-column file, or a column moved in a file with short rows, writes `""` or empty fields where the format needs them.
- Clicking the radio that is already selected may not mark the delimiter as chosen.
- Memory after the first write is about 20 MB more for 700,000 rows (the record keys and two number arrays).

## Acceptance criteria

- [x] With no change of the data a write gives the bytes of the file.
- [x] One changed cell changes only the bytes of that field.
- [x] Added and deleted rows move no other byte; short rows stay short; blank lines stay.
- [x] The toolbar button shows the delimiter; a delimiter chosen by the user or a script stays after a switch and a restart.
- [x] `fuzz.ts` passes with the implemented files; the first and later writes of a 50 MB file are not slower.
- [x] The five tests and the changed one pass; typecheck and lint pass.
- [x] Run once, because the code that they check is replaced: the existing `Write-back:` tests, the `emptied-csv` tests, the CSV test of
  `options` (`CSV Options change header mode and delimiter`) and the CSV tests of `columns-kept`.

## Documents (at completion)

- `assets/guides/editors/grid.md`, "Data and editing": "CSV detects its delimiter and can be configured with the CSV options button" must
  say that the button shows the delimiter, that detection ignores quoted text, and that a chosen delimiter is kept. "Grid keeps a file's
  line breaks (CRLF or LF) and whether it ends with one" (as changed by US-2571) must say for CSV: an edit changes only the edited fields;
  quoting, blank lines and short rows stay.
- `doc/architecture/editors.md`, the codec paragraph ("Everything needed to write the text back … stays in that closure"): the source text is
  the base of a write (`source-text.ts`, `csv-source.ts`); the delimiter is decided by `csv-delimiter.ts`.
- `doc/architecture/key-files/editors.md`: the three new files.
- `doc/tasks/backlog.md`: delete the row "The Grid drops empty lines and pads short CSV rows".

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/grid/formats/csv-records.ts` | new |
| `src/renderer/editors/grid/formats/csv-delimiter.ts` | new |
| `src/renderer/editors/grid/formats/csv-source.ts` | new |
| `src/renderer/editors/grid/formats/csv-codec.ts` | writes through `CsvSource`; `detectOptions` removed |
| `src/renderer/editors/grid/formats/GridCodec.ts` | `detectOptions` removed |
| `src/renderer/editors/grid/GridEditor.ts` | delimiter settling, `csvDelimiterChosen` |
| `src/renderer/editors/grid/GridEditorView.ts` | button text |
| `src/renderer/editors/markdown/TableBlock.ts` | seeds the delimiter |
| `src/renderer/scripting/api-wrapper/GridEditorFacade.ts`, `src/renderer/api/types/grid-editor.d.ts` | delimiter check and help |
| `integration-test/tests/editors/grid/csv-source-text.test.mjs` | new |
| `integration-test/tests/editors/grid/write-back.test.mjs` | one expected value |

**No change:** `core/utils/csv-utils.ts`, `components/CsvOptions.ts`, `components/ColumnsOptions.ts`, `GridColumnSettings.ts`,
`utils/grid-utils.ts`, `GridBodyView.ts`, `board/board-open-content.ts`, `api/pages/descriptor-migrations.ts`,
`api/pages/PagesLifecycleModel.ts`, `base/content-host-slot.ts`, `content-host/TextFileModel.ts`, `src/shared/i18n/en/`.
