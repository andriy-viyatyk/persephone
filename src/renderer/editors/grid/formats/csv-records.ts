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
