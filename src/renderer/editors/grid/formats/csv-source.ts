import { readCsvRecord, scanCsvRecords, type CsvField } from "./csv-records";
import { writeList, type ListEntry, type SourceList } from "./source-text";

/** A source list and the key of each of its records. */
interface CsvList extends SourceList {
    readonly keys: readonly string[];
}

/** The key of the header record; row keys are digits or `r<n>`. */
const HEADER = "header";

/** The text of a cell, by the rule of the writer (`recordsToCsv` of the grid). */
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
        // A last field "b:" before the delimiter "::" would split one character early: quote it.
        parts.push(same && !irregular && !rewrite && !(quoteFirst && j === 0)
            && (field!.quoted || !hasDelimiter(value, delimiter))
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
