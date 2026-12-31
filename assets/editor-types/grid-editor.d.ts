import type { IElementHighlights } from "./element-highlights";
/**
 * IGridEditor — grid data manipulation interface.
 *
 * Obtained via `page.editor`. Only available for text pages
 * with JSON, CSV, or JSONL content.
 *
 * @example
 * const grid = page.editor;
 * grid.addRows(5);
 * grid.editCell("name", "0", "Alice");
 */
export interface IGridEditor extends IElementHighlights {
    readonly id: "grid-json" | "grid-csv" | "grid-jsonl";
    readonly name: string;
    /**
     * All rows as plain objects. In JSON and JSONL, a number too large or precise for a JavaScript
     * number is a string (at any depth), and a plain array item or line is `{ value }`.
     */
    readonly rows: unknown[];

    /** Row keys in the same order as rows; pass rowKeys to editCell and deleteRows. */
    readonly rowKeys: string[];

    /**
     * Column definitions (key and display name). In a CSV with a header row the name is the header
     * text: it can repeat or be `""`, while the key stays unique.
     */
    readonly columns: IColumnInfo[];

    /** Number of rows. */
    readonly rowCount: number;

    /** Current search text, or undefined when no page is attached. */
    readonly searchText: string | undefined;

    /** The current single-column sort, or undefined when unsorted or detached. */
    readonly sort: IGridSort | undefined;

    /** Current normalized filters, or undefined when no page is attached. */
    readonly filters: IGridFilter[] | undefined;

    /** The current cell-range selection, or undefined when absent or detached. */
    readonly selection: IGridCellSelection | undefined;

    /** Keys of hidden columns, or undefined when no page is attached. */
    readonly hiddenColumns: string[] | undefined;

    /** Rows currently shown after search and filters, or undefined when no page is attached. */
    readonly visibleRowCount: number | undefined;

    /** The CSV delimiter, or undefined for non-CSV or detached grids. */
    readonly csvDelimiter: string | undefined;

    /** Whether CSV uses its first row as headers, or undefined for non-CSV or detached grids. */
    readonly csvWithColumns: boolean | undefined;

    /**
     * Edit a single cell value. In a cell that holds a large number, a numeric string is saved as a
     * number. Like the other row, cell and column changes, throws without writing while the text
     * cannot be read or the file is locked.
     */
    editCell(columnKey: string, rowKey: string, value: unknown): void;

    /** Add new empty rows. Returns the new rows. Throws when the grid is read-only. */
    addRows(count?: number, insertIndex?: number): unknown[];

    /** Delete rows by their keys. Throws when the grid is read-only. */
    deleteRows(rowKeys: string[]): void;

    /** Add new columns. Returns the new column definitions. Throws when the grid is read-only. */
    addColumns(count?: number, insertBeforeKey?: string): IColumnInfo[];

    /** Delete columns by their keys. Throws when the grid is read-only. */
    deleteColumns(columnKeys: string[]): void;

    /** Set search filter text. */
    setSearch(text: string): void;

    /** Clear search filter. */
    clearSearch(): void;

    /**
     * Set the CSV delimiter. The delimiter is kept with the document and is not detected again.
     * Throws for JSON and JSONL editors, and for an empty text, a quote or a line break.
     */
    setCsvDelimiter(delimiter: string): void;

    /** Set whether CSV uses its first row as headers. Throws for JSON and JSONL editors. */
    setCsvWithColumns(enabled: boolean): void;
}

export interface IGridSort {
    readonly key: string;
    readonly direction: "asc" | "desc";
}

export interface IGridFilter {
    readonly columnKey: string;
    /**
     * A condition: `{ op: "in" | "notIn", values: { value, label }[] }`, `{ op: "contains" | "notContains" | "startsWith" | "equals", text }`,
     * `{ op: "containsAny" | "notContainsAny", texts }`, `{ op: "range" | "notRange", from, to }` for numbers and days, or `{ op: "blank" | "notBlank" }`.
     */
    readonly value?: unknown;
    readonly columnName?: string;
    /** Not used: `value.op` says what the filter does. */
    readonly type?: string;
    readonly displayFormat?: string;
}

export interface IGridCellSelection {
    readonly rowKeyStart: string;
    readonly rowKeyEnd: string;
    readonly columnKeyStart: string;
    readonly columnKeyEnd: string;
    readonly rowStart: number;
    readonly rowEnd: number;
    readonly columnStart: number;
    readonly columnEnd: number;
}

/** Column information. */
export interface IColumnInfo {
    /** Column key (used in row objects). */
    readonly key: string;

    /** Column display name. */
    readonly name: string;
}
