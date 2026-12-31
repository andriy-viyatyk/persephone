import { ElementEditorFacade } from "./ElementEditorFacade";
import { isCsvDelimiter } from "../../editors/grid/formats/csv-delimiter";
import type { GridEditor } from "../../editors/grid/GridEditor";
import type {
    IGridEditor,
    IGridCellSelection,
    IGridFilter,
    IGridSort,
} from "../../api/types/grid-editor";
import { IAiMember, IAiVisible, IAiVisionDescriptor, arrayOfChoicesRule, choiceRule, numberRule, validateCallArguments, valueRule } from "ai-vision";

const GRID_ELEMENTS = [
    {
        name: "grid-search",
        purpose: "Search text.",
        where: "search box at the right of the grid toolbar, left of the editor switcher",
    },
    {
        name: "grid-search-clear",
        purpose: "Clear the search.",
        where: "clear button at the right edge of the grid search box",
    },
    {
        name: "grid-column-filter",
        purpose: "Open a column's filter.",
        where: "filter button at the right edge of each column header; shown on hover, when the column is filtered, or while its popup is open",
        selector: '.pk-grid-filter-button.pk-grid-column-filtered, .pk-grid-filter-button.pk-grid-filter-open, .pk-grid-header-cell:hover .pk-grid-filter-button',
        reveal: { selector: ".pk-grid-filter-button", display: "inline-flex" },
    },
    {
        name: "grid-columns",
        purpose: "Open the list of columns, to show, hide and order them.",
        where: "Columns button on the left side of the grid toolbar",
    },
    {
        name: "grid-edit-columns",
        purpose: "Open Edit Columns: names, types, adding and deleting columns.",
        where: "pencil button beside the Columns button on the left side of the grid toolbar",
    },
    {
        name: "grid-csv-options",
        purpose: "Open CSV Options.",
        where: "CSV Options button beside Edit Columns on the left side of the grid toolbar",
    },
    {
        name: "columns-options-apply",
        purpose: "Apply column edits.",
        where: "in the Edit Columns popup, bottom-right",
    },
    {
        name: "columns-options-cancel",
        purpose: "Discard column edits.",
        where: "in the Edit Columns popup, bottom-right, left of Apply",
    },
    {
        name: "csv-options-header",
        purpose: "Toggle the CSV header row.",
        where: "in the CSV Options popup, at the top",
    },
    {
        name: "csv-options-delimiter",
        purpose: "Choose the delimiter.",
        where: "in the CSV Options popup, below the header checkbox",
    },
    {
        name: "csv-options-other",
        purpose: "Custom delimiter.",
        where: "custom delimiter field in the CSV Options popup, at the bottom",
    },
] as const;

const GRID_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "rows", kind: "property", summary: "All rows as objects: the full data set; search and filters do not change it.",
        help: "In JSON/JSONL a number too large or precise for a double is a string, at any depth; a number string written to such a cell is saved as a number. A plain array item or line is { value }." },
    { name: "rowKeys", kind: "property", summary: "String row keys; rowKeys[i] addresses rows[i]. Pass them to editCell and deleteRows." },
    { name: "columns", kind: "property", summary: "Columns as { key, name }.",
        help: "In a CSV with a header row, name is the header text: it can repeat or be \"\", while key stays unique." },
    { name: "rowCount", kind: "property", summary: "Total rows; the count shown to the user is visibleRowCount." },
    { name: "searchText", kind: "property", summary: "Current search text." },
    { name: "sort", kind: "property", summary: "Current single-column sort, or undefined." },
    { name: "filters", kind: "property", summary: "Current column filters (read-only).",
        help: "value is a condition: { op: \"in\" | \"notIn\", values: [{ value, label }] }, { op: \"contains\" | \"notContains\" | \"startsWith\" | \"equals\", text }, { op: \"containsAny\" | \"notContainsAny\", texts }, { op: \"range\" | \"notRange\", from, to } for numbers and days, or { op: \"blank\" | \"notBlank\" }." },
    { name: "selection", kind: "property", summary: "Selected cell range (not row checkboxes), or undefined." },
    { name: "hiddenColumns", kind: "property", summary: "Keys of hidden columns." },
    { name: "visibleRowCount", kind: "property", summary: "Rows the user sees now, after search and filters." },
    { name: "csvDelimiter", kind: "property", summary: "CSV delimiter; undefined for JSON/JSONL." },
    { name: "csvWithColumns", kind: "property", summary: "Whether the CSV's first row is the header; undefined for JSON/JSONL." },
    { name: "editCell", kind: "method", signature: "editCell(columnKey, rowKey, value)", summary: "Set one cell; rowKey is a string from rowKeys, not an index.", caution: "changes grid data" },
    { name: "addRows", kind: "method", signature: "addRows(count = 1, insertIndex?)", summary: "Add empty rows; returns them.", caution: "changes grid data" },
    { name: "deleteRows", kind: "method", signature: "deleteRows(rowKeys: string[])", summary: "Delete rows by key.", caution: "deletes rows" },
    { name: "addColumns", kind: "method", signature: "addColumns(count = 1, insertBeforeKey?)", summary: "Add columns; returns their { key, name }.", caution: "changes grid data" },
    { name: "deleteColumns", kind: "method", signature: "deleteColumns(columnKeys: string[])", summary: "Delete columns by key.", caution: "deletes columns" },
    { name: "setSearch", kind: "method", signature: "setSearch(text)", summary: "Set the search text." },
    { name: "clearSearch", kind: "method", signature: "clearSearch()", summary: "Clear the search." },
    { name: "setCsvDelimiter", kind: "method", signature: "setCsvDelimiter(delimiter)", summary: "Set the CSV delimiter; it is then kept and not detected. CSV grids only.", caution: "changes CSV output" },
    { name: "setCsvWithColumns", kind: "method", signature: "setCsvWithColumns(enabled)", summary: "Set whether the first CSV row is the header; CSV grids only.", caution: "changes CSV output" },
];

const GRID_EDITOR_HELP = `rows is parsed data; the page's content is the raw source string. Getter results are copies: change data with editCell, addRows, addColumns and the delete methods. Row keys are index strings such as "0" and "1".
While the text cannot be read or the file is locked, the row, cell and column methods throw and nothing is written.
The grid-column-filter button is hover-gated; highlight reveals it without opening the filter. CSV controls report visible: false on JSON/JSONL grids, and popup controls only while their popup is open.`;

const GRID_ADD_ROWS_ARGUMENTS = [
    numberRule("count", "grid.addRows(1)", { minimum: 1 }),
] as const;

function copyValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copyValue);
    if (value && typeof value === "object") {
        const copy: Record<string, unknown> = {};
        for (const [key, nestedValue] of Object.entries(value)) {
            copy[key] = copyValue(nestedValue);
        }
        return copy;
    }
    return value;
}

export class GridEditorFacade extends ElementEditorFacade<GridEditor> implements IAiVisible, IGridEditor {
    constructor(private readonly editor: GridEditor, readonly id: IGridEditor["id"], readonly name: string) {
        super(id, name, GRID_ELEMENTS, { all: true });
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "GridEditor",
            summary: "Grid rows, cells, search and CSV options.",
            members: GRID_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: GRID_EDITOR_HELP,
            summarize: () => ({
                kind: "GridEditor", id: this.id, name: this.name,
                rowCount: this.rowCount,
                columns: this.columns.map(({ key, name }) => ({ key, name })),
            }),
        });
    }

    /**
     * A **copy** of the rows.
     *
     * The grid owns the live array, so handing it out directly would give a script
     * something it could mutate without the grid repainting or the file being written — which
     * looks like it worked. Before the migration this returned an immer-frozen array, where the
     * same mutation silently did nothing. A copy is honest in both directions: use `editCell` to
     * change a value.
     */
    get rows(): unknown[] {
        return this.editor.getRows();
    }

    get rowKeys(): string[] {
        return this.editor.getRowKeys();
    }

    get columns(): Array<{ readonly key: string; readonly name: string }> {
        return this.editor.state.get().columns.map((c) => ({
            key: String(c.key),
            name: c.name ?? String(c.key),
        }));
    }

    get rowCount(): number {
        return this.editor.state.get().rowCount;
    }

    get searchText(): string | undefined {
        return this.editor.page ? this.editor.state.get().search : undefined;
    }

    get sort(): IGridSort | undefined {
        if (!this.editor.page) return undefined;
        const sort = this.editor.state.get().sortColumn;
        return sort ? { key: String(sort.key), direction: sort.direction } : undefined;
    }

    get filters(): IGridFilter[] | undefined {
        if (!this.editor.page) return undefined;
        // The grid gives filters that an older version has stored in the new form.
        return (this.editor.grid?.getFilters() ?? this.editor.state.get().filters).map((filter) => ({
            columnKey: String(filter.columnKey),
            value: copyValue(filter.value),
            columnName: filter.columnName,
            type: filter.type,
            displayFormat: filter.displayFormat,
        }));
    }

    get selection(): IGridCellSelection | undefined {
        if (!this.editor.page) return undefined;
        const selection = this.editor.state.get().focus?.selection;
        if (!selection) return undefined;
        return {
            rowKeyStart: selection.rowKeyStart,
            rowKeyEnd: selection.rowKeyEnd,
            columnKeyStart: String(selection.colKeyStart),
            columnKeyEnd: String(selection.colKeyEnd),
            rowStart: selection.rowStart,
            rowEnd: selection.rowEnd,
            columnStart: selection.colStart,
            columnEnd: selection.colEnd,
        };
    }

    get hiddenColumns(): string[] | undefined {
        if (!this.editor.page) return undefined;
        return this.editor.state.get().columns
            .filter((column) => column.hidden)
            .map((column) => String(column.key));
    }

    get visibleRowCount(): number | undefined {
        if (!this.editor.page) return undefined;
        const state = this.editor.state.get();
        return state.displayedRowCount ?? state.rowCount;
    }

    get csvDelimiter(): string | undefined {
        return this.editor.page && this.editor.format === "csv"
            ? this.editor.state.get().csvDelimiter
            : undefined;
    }

    get csvWithColumns(): boolean | undefined {
        return this.editor.page && this.editor.format === "csv"
            ? this.editor.state.get().csvWithColumns
            : undefined;
    }

    editCell(columnKey: unknown, rowKey: unknown, value: unknown): void {
        this.editor.assertCanWrite();
        const validColumnKeys = this.columns.map(column => column.key);
        const validRowKeys = this.editor.getRowKeys();
        validateCallArguments("grid.editCell", [columnKey, rowKey, value], [
            choiceRule("columnKey", validColumnKeys, 'grid.editCell("<column-key>", "<row-key>", value)', { expectedType: "string" }),
            choiceRule("rowKey", validRowKeys, 'grid.editCell("<column-key>", "<row-key>", value)', { expectedType: "string" }),
            valueRule("value", 'grid.editCell("<column-key>", "<row-key>", value)'),
        ]);
        this.editor.editRow(columnKey as string, rowKey as string, value);
    }

    addRows(count: unknown = 1, insertIndex?: unknown): unknown[] {
        this.editor.assertCanWrite();
        const [validCount] = validateCallArguments("grid.addRows", [count], GRID_ADD_ROWS_ARGUMENTS);
        return this.editor.addRows(validCount, insertIndex as number | undefined);
    }

    deleteRows(rowKeys: unknown): void {
        this.editor.assertCanWrite();
        const validKeys = this.editor.getRowKeys();
        const [keys] = validateCallArguments("grid.deleteRows", [rowKeys], [
            arrayOfChoicesRule("rowKeys", validKeys, 'grid.deleteRows(["<row-key>"])', { expectedType: "string" }),
        ]);
        this.editor.deleteRows(keys);
    }

    addColumns(
        count = 1,
        insertBeforeKey?: string,
    ): Array<{ readonly key: string; readonly name: string }> {
        const cols = this.editor.addColumns(count, insertBeforeKey);
        return cols.map((c) => ({ key: String(c.key), name: c.name ?? String(c.key) }));
    }

    deleteColumns(columnKeys: string[]): void {
        this.editor.deleteColumns(columnKeys);
    }

    setSearch(text: string): void {
        this.editor.setSearch(text);
    }

    clearSearch(): void {
        this.editor.clearSearch();
    }

    setCsvDelimiter(delimiter: string): void {
        this.requireCsv();
        if (!isCsvDelimiter(delimiter)) {
            throw new Error('grid.setCsvDelimiter: the delimiter is a text without quotes and line breaks, for example ";".');
        }
        this.editor.setDelimiter(delimiter);
    }

    setCsvWithColumns(enabled: boolean): void {
        this.requireCsv();
        if (this.editor.state.get().csvWithColumns !== enabled) {
            this.editor.toggleWithColumns();
        }
    }

    private requireCsv(): void {
        if (this.id !== "grid-csv") {
            throw new Error("CSV option action unavailable for non-CSV grid editor.");
        }
    }
}
