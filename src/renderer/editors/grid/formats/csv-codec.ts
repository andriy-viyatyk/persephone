import type { Column } from "../../../uikit/DataGrid";
import { csvToRecords } from "../../../core/utils/csv-utils";
import { columnLetters } from "../utils/grid-utils";
import type { CsvCodecOptions, GridCodec } from "./GridCodec";
import { toGridCodecError } from "./GridCodec";
import { recordsToCsv, rowsToCsvText } from "../../../uikit/DataGrid";

export type { CsvCodecOptions } from "./GridCodec";

/**
 * The text of the first CSV record, which may span lines inside quotes. Ends at the first line
 * break outside quotes; a stray quote only makes the slice longer, and the parser reads its
 * first record either way.
 */
function firstCsvRecord(content: string): string {
    let quoted = false;
    for (let index = 0; index < content.length; index++) {
        const char = content[index];
        if (char === "\"") quoted = !quoted;
        else if (!quoted && (char === "\n" || char === "\r")) return content.slice(0, index);
    }
    return content;
}

export const csvCodec: GridCodec<CsvCodecOptions> = {
    parse(content, options) {
        let error: Error | undefined;
        let rows: string[][] | Record<string, string>[] = csvToRecords(
            content,
            options.csvWithColumns,
            options.csvDelimiter,
            (caught) => { error = toGridCodecError(caught); },
        );
        let columnOrder: string[] | undefined;
        if (options.csvWithColumns && !error) {
            // The record parser keys rows by header name; read the header itself for its order.
            const header = csvToRecords(firstCsvRecord(content), false, options.csvDelimiter)[0];
            if (header) columnOrder = header;
        }
        if (Array.isArray(rows) && !options.csvWithColumns) {
            const headerlessRows = rows as string[][];
            const keys = columnLetters(
                headerlessRows.reduce((max, row) => Math.max(max, row.length), 0),
            );
            // Every column, including one that exists only in rows detection does not sample.
            columnOrder = keys;
            rows = headerlessRows.map((row) => {
                const record: Record<string, string> = {};
                row.forEach((value, index) => {
                    record[keys[index]] = value;
                });
                return record;
            });
        }
        return { rows, error, columnOrder };
    },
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
    detectOptions(content) {
        const firstLine = content.split("\n").slice(0, 5).join("") || "";
        const delimiters = [",", ";", "\t", "|"];
        let maxCount = 0;
        let detected = ",";
        for (const delimiter of delimiters) {
            const count = (firstLine.match(new RegExp("\\" + delimiter, "g")) || []).length;
            if (count > maxCount) {
                maxCount = count;
                detected = delimiter;
            }
        }
        return { csvDelimiter: detected };
    },
};
