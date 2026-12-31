import type { Column } from "@persephone-ui/av-grid";
import { recordsToCsv } from "@persephone-ui/av-grid";
import { csvToRecords } from "../../../core/utils/csv-utils";
import { columnLetters, getGridDataWithColumns, getRowKey } from "../utils/grid-utils";
import { createCsvSource, type CsvSource } from "./csv-source";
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
        // Every row gets every header key: the grid rejects a column that no row carries. Extra fields
        // exist only where the file has them. fromEntries, because a header can be "__proto__".
        const headerWidth = header?.length ?? 0;
        const rows = records.map((record) =>
            Object.fromEntries(
                keys.slice(0, Math.max(headerWidth, record.length)).map((key, index) => [key, record[index]]),
            ),
        );
        const columns = getGridDataWithColumns(rows, undefined, keys).columns.map(
            (column, index) => ({ ...column, name: names[index] }),
        );

        const writeAll = (liveRows: readonly unknown[], liveColumns: readonly Column[]): string => {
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
            if (headerCount === liveColumns.length && headerCount > 1) {
                text = recordsToCsv(values, indexes, { ...options, header: csvWithColumns, headerNames });
            } else {
                // Line by line. Ragged: a row has no field past the header where it has no value
                // there. A single empty field is written as "": a blank line is skipped on the next read.
                const line = (csv: string) => (csv === rowDelimiter ? `""${rowDelimiter}` : csv);
                const lines = csvWithColumns
                    ? [line(recordsToCsv([], indexes.slice(0, headerCount), { ...options, headerNames }))]
                    : [];
                for (const record of values) {
                    let end = record.length;
                    while (end > headerCount && record[end - 1] == null) end--;
                    lines.push(line(recordsToCsv([record], indexes.slice(0, end), { ...options, header: false })));
                }
                text = lines.join("");
            }
            return finalBreak ? text : text.slice(0, -rowDelimiter.length);
        };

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

        // With a header too: an empty or repeated name gets its key from its place.
        const keysWhenReread = (liveColumns: readonly Column[]): string[] => csvWithColumns
            ? headerColumns(liveColumns.map((column) => column.name ?? String(column.key)), liveColumns.length).keys
            : columnLetters(liveColumns.length);

        return { rows, columns, serialize, keysWhenReread, newRow: () => ({}) };
    },
};
