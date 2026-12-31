import type { Column } from "@persephone-ui/av-grid";
import { errMessage } from "../../../../shared/utils";
import { getRowKey, registerRows } from "../utils/grid-utils";
import { exactNumberValue, isExactNumber, markExactNumber } from "../utils/exact-numbers";

/** One parsed text, with everything needed to write it back. */
export interface GridDocument {
    readonly rows: any[];
    readonly columns: Column[];
    /** Set when the text could not be read. Such a document is never written. */
    readonly error?: string;
    /** A blank row of this document's shape, under the key the editor gives it. */
    newRow(rowKey: string): any;
    serialize(rows: readonly unknown[], columns: readonly Column[]): string;
    /**
     * The keys that these columns have when what `serialize` writes is read again. Only in a format that makes keys
     * from places: in the others a column keeps its key.
     */
    keysWhenReread?(columns: readonly Column[]): string[];
}

export interface CsvCodecOptions {
    csvDelimiter: string;
    csvWithColumns: boolean;
}

export interface GridCodec<Options = unknown> {
    /** `parse("")` gives an empty document that can write. */
    parse(content: string, options: Options): GridDocument;
}

export function codecErrorText(error: unknown): string {
    return error instanceof Error ? `${error.message}\n${error.stack}` : errMessage(error);
}

export function failedDocument(error: string): GridDocument {
    return { rows: [], columns: [], error, newRow: () => ({}), serialize: () => "" };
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

    const allPlain = items.length > 0 && items.every((item) => item === null || typeof item !== "object");
    const allArrays = items.length > 0 && items.every((item) => Array.isArray(item));
    const newRow = (rowKey: string): any => {
        if (allArrays) return [];
        if (!allPlain) return {};
        plain.add(rowKey);
        return { value: undefined };
    };

    const unwrap = (row: any): unknown => {
        if (!plain.has(getRowKey(row))) return row;
        if (!Object.prototype.hasOwnProperty.call(row, "value")) return row;
        if (Object.keys(row).some((key) => key !== "value" && row[key] !== undefined)) return row;
        // A cleared cell stays a line: null.
        return (isExactNumber(row, "value") ? exactNumberValue(row, "value", row.value) : row.value) ?? null;
    };

    return { rows, unwrap, newRow };
}
