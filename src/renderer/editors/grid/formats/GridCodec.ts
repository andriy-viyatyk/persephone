import type { Column } from "../../../uikit/DataGrid";
import { errMessage } from "../../../../shared/utils";

export interface GridParseResult {
    rows: unknown;
    error?: Error;
    /**
     * Column keys in source order, when the format has one (a CSV header row). Rows are plain
     * objects, and JavaScript lists integer-like keys ("2024") before the others, so the order
     * cannot be read back from the rows themselves.
     */
    columnOrder?: string[];
}

export interface CsvCodecOptions {
    csvDelimiter: string;
    csvWithColumns: boolean;
}

export interface GridCodec<Options> {
    parse(content: string, options: Options): GridParseResult;
    serialize(rows: readonly unknown[], columns: readonly Column[], options: Options): string;
    detectOptions?(content: string): Partial<Options>;
}

export function toGridCodecError(error: unknown): Error {
    return error instanceof Error ? error : new Error(errMessage(error));
}
