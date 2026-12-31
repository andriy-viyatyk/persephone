import { TComponentState, TOneState } from "../../core/state/state";
import { type EditorStateBase, type RestoreData } from "../base/EditorModel";
import { TextHostEditorModel } from "../base/TextHostEditorModel";
import { TextFileModel } from "../content-host/TextFileModel";
import type {
    AVGrid,
    CellEditEvent,
    CellFocus,
    Column,
    DeleteColumnsEvent,
    DeleteRowsEvent,
    Filter,
    SortColumn,
    SortState,
} from "@persephone-ui/av-grid";
import { GridColumnSettings, type GridColumnSetting } from "./GridColumnSettings";
import {
    getRowKey,
    nextColumnKeys,
    registerRow,
    registerRows,
    unlistedColumnCount,
} from "./utils/grid-utils";
import { formatFromEditorId, type GridFormat, type GridEditorId } from "./utils/grid-format";
import { csvCodec } from "./formats/csv-codec";
import { jsonCodec } from "./formats/json-codec";
import { jsonlCodec } from "./formats/jsonl-codec";
import type { CsvCodecOptions, GridCodec, GridDocument } from "./formats/GridCodec";
import { csvDelimiterFor, isCsvDelimiter } from "./formats/csv-delimiter";
import { t } from "../../../shared/i18n/t";
import { ViewPort } from "../base/view-port";

export type GridQueueEvent =
    | { type: "focus" }
    | { type: "focusCell"; row: number; col: number };

export type GridQueueRequest = never;

/** HS1 editor-keyed state stored on host.editorSettings[this.editorId]. */
interface GridViewSettings {
    columns: GridColumnSetting[];
    filters: Filter[];
    search: string;
    sortColumn: SortColumn | undefined;
    csvDelimiter: string | undefined;
    csvDelimiterChosen: boolean;
    csvWithColumns: boolean;
    focus: CellFocus | undefined;
}

const isSortList = (sort: SortState): sort is readonly SortColumn[] => Array.isArray(sort);

export interface GridEditorState extends EditorStateBase {
    // Structural — persisted via getRestoreData.
    columns: Column[];
    focus: CellFocus | undefined;
    search: string;
    filters: Filter[];
    sortColumn: SortColumn | undefined;
    csvDelimiter: string;
    /** The user or a script chose the delimiter: it is never detected again. */
    csvDelimiterChosen: boolean;
    csvWithColumns: boolean;

    // View-derived — present on state for reactive reads; stripped from
    // getRestoreData (GR8 / MO5 pattern).
    //
    // Rows are **not** stored here. the grid owns the live row array — it writes
    // `row[key] = value` itself on an edit — and immer's autoFreeze would deep-freeze any array
    // put into this state, so a row in reactive state is a row the grid cannot write to. The
    // count is kept because the footer needs it reactively; the rows themselves live on
    // `_rows` / the grid.
    rowCount: number;
    displayedRowCount: number | undefined;
    /** Keys of the file that are not columns because of the column limit. */
    unlistedColumnCount: number;
    error: string | undefined;
}

export const defaultGridEditorState: GridEditorState = {
    id: "",
    title: "",
    modified: false,
    secondaryView: undefined,
    columns: [],
    focus: undefined,
    search: "",
    filters: [],
    sortColumn: undefined,
    csvDelimiter: ",",
    csvDelimiterChosen: false,
    csvWithColumns: false,
    rowCount: 0,
    displayedRowCount: undefined,
    unlistedColumnCount: 0,
    error: undefined,
};

export class GridEditor extends TextHostEditorModel<GridEditorState, GridQueueEvent, GridQueueRequest> {
    readonly editorId: GridEditorId;
    protected readonly displayName = "Grid";
    readonly format: GridFormat;

    private _maxRowId = 0;

    /**
     * The rows while there is no grid to own them.
     *
     * Parsing happens in `onHostAttached`, which runs before the view mounts, so there has to be
     * somewhere to put them that is not reactive state. After `setGrid` this is only the seed
     * that was handed over, and `liveRows()` is what everything reads; when the grid is released
     * it takes the live rows back.
     */
    private _rows: any[] = [];

    private readonly gridPort = new ViewPort<AVGrid>();
    readonly gridAvailable = new TOneState(false);

    get grid(): AVGrid | undefined {
        return this.gridPort.get();
    }

    /** One serialize per tick, however many cells the edit touched. */
    private _serializeQueued = false;

    /**
     * What is remembered about the columns.
     *
     * Held here rather than in state because it is not what the grid is given: the live columns
     * are rebuilt from it against the current data on every parse.
     */
    private readonly columnSettings = new GridColumnSettings();

    /** The columns as the text gives them, without the remembered order, widths and hidden ones. */
    private detectedColumns: Column[] = [];
    private restoringLayout = false;
    /** Puts the settings into the host's slot now, for a change that isn't one of the state. */
    private mirrorSettings: () => void = () => undefined;

    /** Keys `newColumn` has minted but that no `onColumnsChange` has reported back yet. */
    private readonly _pendingColumnKeys = new Set<string>();
    private readonly codec: GridCodec<CsvCodecOptions>;
    /** The delimiter is decided once, at the first text that is not blank. */
    private delimiterSettled = false;
    private delimiterRemembered = false;
    /** The last parsed text; it knows how to write itself back. */
    private gridDocument: GridDocument | undefined;

    /** Narrowed queue typed for Grid's event union. */

    constructor(state: TComponentState<GridEditorState>, editorId: GridEditorId) {
        super(state);
        this.editorId = editorId;
        this.format = formatFromEditorId(editorId);
        this.codec = this.format === "csv" ? csvCodec : this.format === "jsonl" ? jsonlCodec : jsonCodec;
    }

    // ── The grid handle  ──────────────────────────────────

    /**
     * Take or release the grid instance. Called by `GridBody` through `onGrid`.
     *
     * On attach the remembered sort and focus are applied here rather than passed as options,
     * because both are *initial* options in the grid and this is the one moment they are known to
     * be the restored values rather than something the user has since changed.
     */
    setGrid = (grid: AVGrid | null): void => {
        if (grid) {
            this.gridPort.attach(grid);
        } else {
            // The grid owns the row array. Take it back, or the next view starts from the old rows.
            // `getRows` still answers here, although the grid is already destroyed.
            const live = this.gridPort.get();
            if (live) this._rows = live.getRows() as any[];
            this.gridPort.clear();
        }
        this.gridAvailable.set(!!grid);
        if (!grid) return;
        this.restoreLayout(grid);
        this.restorePosition(grid);
        this.setRowCount(grid.getRows().length);
    };

    /** The sort and the cell of the state, which the grid takes only when it is told. */
    private restorePosition(grid: AVGrid): void {
        // Same guard the filters get in `GridBodyView`: `setSort` rejects a column that is not
        // there, and a remembered sort outlives its column whenever the columns are renamed.
        const { sortColumn, focus, columns } = this.state.get();
        if (sortColumn && columns.some((c) => String(c.key) === sortColumn.key)) {
            grid.setSort(sortColumn);
        }
        if (focus) grid.setFocus(focus);
    }

    /** What the grid is created with. The layout comes afterwards, so "Reset" in the list of columns returns to these. */
    columnsForNewGrid(): Column[] {
        const live = new Map(this.state.get().columns.map((column) => [String(column.key), column]));
        const detected = this.detectedColumns.filter(({ key }) => live.has(String(key)));
        if (detected.length !== live.size) return this.state.get().columns;
        return detected.map(({ key, width }): Column => ({ ...(live.get(String(key)) as Column), width, hidden: undefined }));
    }

    private restoreLayout(grid: AVGrid): void {
        this.restoringLayout = true;
        try {
            grid.applyColumnState(this.state.get().columns.map(({ key, width, hidden }) => ({ key: String(key), width, hidden })));
        } finally {
            this.restoringLayout = false;
        }
    }

    /** The rows, wherever they currently live. */
    private liveRows(): any[] {
        return (this.gridPort.get()?.getRows() as any[] | undefined) ?? this._rows;
    }

    /** The rows, for a caller outside this model that must not mutate them. */
    getRows(): any[] {
        return [...this.liveRows()];
    }

    /** Row keys in the same live order as getRows(), for pairing data with mutations. */
    getRowKeys(): string[] {
        return this.liveRows().map((row) => getRowKey(row));
    }

    /**
     * The rows as the view passes them back to the grid on every render.
     *
     * Read through to the grid rather than copied, and not the `_rows` seed: the grid **replaces**
     * its row array when rows are added (`const source = [...options.rows]`), so a cached seed
     * goes stale and handing it back would silently drop the row the user just added. Reading the
     * grid's own array means the identity the shim diffs is always the one the grid already has,
     * so the push is either skipped or a no-op — never a rollback.
     */
    rowsForGrid(): readonly any[] {
        return this.liveRows();
    }

    private setRowCount(count: number): void {
        if (this.state.get().rowCount === count) return;
        this.state.update((s) => { s.rowCount = count; });
    }

    focus(): void {
        this.queue.send({ type: "focus" });
    }

    /** Restore-time / script-API entry to position the cell cursor. */
    focusCell(row: number, col: number): void {
        this.queue.send({ type: "focusCell", row, col });
    }

    setDisplayedRowCount = (count: number) => {
        if (this.state.get().displayedRowCount === count) return;
        this.state.update((s) => { s.displayedRowCount = count; });
    };

    // ── Persistence ─────────────────────────────────────────────────────

    applyRestoreData(data: RestoreData<GridEditorState>): void {
        this.gridAvailable.set(false);
        super.applyRestoreData(data);
    }

    // ── Host adoption ───────────────────────────────────────────────────

    adoptHost(host: TextFileModel): void {
        super.adoptHost(host);

        // Re-parse rows when host content mutates (script API write,
        // encryption decrypt, content pipe refresh).
        this.subscribeHostContent((content) => this.reparseRows(content));

        // G17 — re-run the encryption gate when lock/unlock toggles. The
        // gate lives inside reparseRows; re-firing it on the current content
        // refreshes state.error to (un)set the "Content is encrypted…"
        // message.
        this.registerHostSubscription(
            host.state.subscribe(
                () => {
                    const content = this._host?.state.get().content ?? "";
                    this.reparseRows(content);
                },
                (s) => s.encrypted,
            ),
        );

        // CSV-only — reload rows when user changes delimiter / header toggle.
        if (this.format === "csv") {
            this.registerHostSubscription(
                this.state.subscribe(
                    () => {
                        const content = this._host?.state.get().content ?? "";
                        this.reparseRows(content);
                    },
                    (state) => ({
                        csvDelimiter: state.csvDelimiter,
                        csvWithColumns: state.csvWithColumns,
                    }),
                ),
            );
        }

        // HS1 — seed editor state from the host slot (sync, no flicker).
        // Field-by-field with `=== undefined` guards so future shape evolution
        // safely falls back to defaults on missing fields. Mirror editor state
        // changes back to the host slot. Full-state subscription is fine —
        // each fire writes one small object into `host.state.editorSettings`;
        // downstream `descriptorChanged` debounces at 500ms per P3, so
        // disk-write rate is unchanged.
        this.mirrorSettings = this.mirrorHostSettings<GridViewSettings>(
            (saved) => {
                // Columns do not go into state here. They are settings, not columns: the live
                // set is built at parse time by `GridColumnSettings.apply`.
                if (saved.columns !== undefined) this.columnSettings.load(saved.columns);
                this.state.update((s) => {
                    if (saved.filters !== undefined) s.filters = saved.filters;
                    if (saved.search !== undefined) s.search = saved.search;
                    if (saved.sortColumn !== undefined) s.sortColumn = saved.sortColumn;
                    if (saved.csvDelimiter) {
                        s.csvDelimiter = saved.csvDelimiter;
                        this.delimiterRemembered = true;
                    }
                    if (saved.csvDelimiterChosen !== undefined) s.csvDelimiterChosen = saved.csvDelimiterChosen;
                    if (saved.csvWithColumns !== undefined) {
                        s.csvWithColumns = saved.csvWithColumns;
                    }
                    if (saved.focus !== undefined) s.focus = saved.focus;
                });
            },
            (s) => ({
                columns: this.columnSettings.snapshot(),
                ...this.columnSettings.snapshotOf(s),
                search: s.search,
                // The default of a document without a text yet is no decision.
                csvDelimiter: this.delimiterSettled || s.csvDelimiterChosen ? s.csvDelimiter : undefined,
                csvDelimiterChosen: s.csvDelimiterChosen,
                csvWithColumns: s.csvWithColumns,
            }),
        );
    }

    /** Initial load on the switch-in and session-restore paths. */
    protected onHostAttached(host: TextFileModel): void {
        this.reparseRows(host.state.get().content ?? "");
    }

    // ── Row parsing ─────────────────────────────────────────────────────

    /** Initial / explicit reparse. Handles encryption gate (G17), empty-page
     *  bootstrap (initEmptyPage), and parse-error display via state.error.
     *
     *  HS1 — preserves existing column customization (order, width, type,
     *  filter, hidden state) when `state.columns` is already populated.
     *  Cross-switch saved columns flow in via `adoptHost`'s seed-from-slot;
     *  this method must NOT clobber them. Columns auto-derive only on first
     *  bootstrap (empty editor state) or after the user changes a CSV option. */
    reparseRows(content: string): void {
        // The rows now come from this text: a waiting write belongs to rows that are gone.
        this._serializeQueued = false;
        // G17 — encrypted content gate. Surface a clear message via the
        // same channel <EditorError> renders for parse failures.
        if (this._host?.state.get().encrypted) {
            this.gridDocument = undefined;
            this.setRows([], this.state.get().columns);
            this.state.update((s) => {
                s.unlistedColumnCount = 0;
                s.error = t("editors.gridEncryptedContent");
            });
            return;
        }
        // A changed delimiter parses through the state subscription of adoptHost: parse once.
        if (this.settleDelimiter(content)) return;
        const parsed = this.codec.parse(content, this.codecOptions());
        this.gridDocument = parsed;
        const keyed = parsed.error ? undefined : this.columnSettings.reread(this.state.get());
        if (keyed) this.state.update((s) => { Object.assign(s, keyed); });
        if (!content) {
            this.initEmptyPage();
            return;
        }
        this.state.update((s) => {
            s.error = parsed.error;
            s.unlistedColumnCount = unlistedColumnCount(parsed.rows);
        });
        if (parsed.error) {
            this.setRows([], this.state.get().columns);
            return;
        }
        this._maxRowId = parsed.rows.length;
        this.detectedColumns = parsed.columns;
        const namesFromFile = this.format === "csv" && this.state.get().csvWithColumns;
        this.setRows(parsed.rows, this.columnSettings.apply(parsed.columns, { namesFromFile }));
        const grid = this.gridPort.get();
        if (keyed && grid) this.restorePosition(grid);
    }

    /**
     * Hand a fresh row set to the grid, or hold it for the grid to come.
     *
     * `setRows` rather than a `rows` prop push: it keeps the scroll position and reuses every
     * cell already on screen, and it is the only path that works once the grid owns the array
     *. The columns go through state, because that is what the view passes at `create`.
     */
    private setRows(rows: any[], columns: Column[]): void {
        this._rows = rows;
        const columnsChanged = columns !== this.state.get().columns;

        // Rows reach the grid directly; columns reach it through state, which `TOneState.update`
        // dispatches SYNCHRONOUSLY into `GridBodyView.applyProjection` -> `grid.setOptions`.
        // So the two travel on different channels, and the push order is load-bearing: publishing
        // columns first made the grid validate the NEW columns against the rows it still held, and
        // it rejects a column no row has ("Unknown column \"ID\". Available columns: 0, 1, 2..."
        // when the CSV header toggle renames every column, or the mirror of it when the delimiter
        // changes the column count). Handing over the rows first means the synchronous dispatch
        // finds a grid whose rows already match the columns being published.
        // `setRows` itself validates only that it received an array, so it is safe this early.
        this.gridPort.get()?.setRows(rows);

        this.state.update((s) => {
            s.rowCount = rows.length;
            if (columnsChanged) s.columns = columns;
        });
    }

    private initEmptyPage(): void {
        // A single blank row with a single column `a`, so an empty file is somewhere to start
        // typing rather than a grid with nothing in it. The column must carry a `render` or the
        // key would match nothing in `{}` — the grid rejects a column no row has — so the blank
        // page declares its one column as the data's, and the row supplies the key instead.
        const rows: any[] = [{ a: undefined }];
        registerRows(rows);
        const columns: Column[] = [
            {
                key: "a",
                name: "a",
                dataType: "string",
                width: 100,
                resizable: true,
            },
        ];
        this._maxRowId = rows.length;
        this.setRows(rows, columns);
        this.state.update((s) => {
            s.error = undefined;
            s.unlistedColumnCount = 0;
        });
        // Queue post-mount focus to cell 0,0.
        this.focusCell(0, 0);
    }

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

    private codecOptions(): CsvCodecOptions {
        const { csvDelimiter, csvWithColumns } = this.state.get();
        return { csvDelimiter, csvWithColumns };
    }

    // ── Callbacks of the grid ─────────────────────────

    /**
     * Every one of these returns `void`, never `false`.
     *
     * the grid reads `false` as "veto this operation", which is the door back to the controlled
     * model rules out: the grid would stop writing and this model would have to re-apply every
     * mutation itself, against rows immer has frozen. Here the grid performs the change and the
     * model's only job is to notice, so the file gets written.
     */

    onEdit = (_edit: CellEditEvent): void => {
        this.scheduleSerialize();
    };

    // `onAddRows` and `onDeleteRows` both fire *before* the change — that is what makes a `false`
    // return able to refuse it — so neither can read the new row count. `scheduleSerialize`'s
    // microtask runs after, and syncs the count there.
    onAddRows = (): void => {
        this.scheduleSerialize();
    };

    onDeleteRows = (_e: DeleteRowsEvent): void => {
        this.scheduleSerialize();
    };

    /**
     * Columns changed — added, deleted, resized or reordered, whatever caused it.
     *
     * One callback for all of them because the grid fires this after any change to the column
     * set, so there is nothing for a per-cause handler to do that this cannot. The remembered
     * settings are re-derived here, which is what makes a resize or a reorder survive a restart.
     */
    onColumnsChange = (columns: Column[]): void => {
        // the grid also reports the column set the view has just pushed to it: not a user action.
        const previous = this.state.get().columns;
        if (columns === previous) return;
        // In a header CSV the caption is file text, so a changed one is an edit. Resize and
        // reorder keep the names, so they write nothing.
        const names = new Map(previous.map((c) => [String(c.key), c.name]));
        const captionChanged = this.format === "csv" && this.state.get().csvWithColumns
            && columns.some((c) => names.has(String(c.key)) && names.get(String(c.key)) !== c.name);
        this._pendingColumnKeys.clear();
        if (!this.restoringLayout) this.columnSettings.remember(columns);
        this.state.update((s) => {
            s.columns = columns;
        });
        if (captionChanged) this.scheduleSerialize();
    };

    /**
     * Columns are about to be deleted — drop the data under them first.
     *
     * The property has to go from every row or it would come back on the next parse, and the
     * rows are the grid's now, so this writes through them in place rather than rebuilding the
     * array. `onColumnsChange` follows and records the narrowed set.
     */
    onDeleteColumns = (e: DeleteColumnsEvent): void => {
        this.stripColumnData(e.columnKeys);
    };

    /** Drop the deleted columns' data from every row, in place — the rows are the grid's. */
    private stripColumnData(columnKeys: readonly string[]): void {
        for (const row of this.liveRows()) {
            if (!row || typeof row !== "object") continue;
            for (const key of columnKeys) delete row[key];
        }
        this.scheduleSerialize();
    }

    onFocusChange = (focus: CellFocus | undefined): void => {
        this.state.update((s) => {
            s.focus = focus;
        });
    };

    onFiltersChange = (filters: Filter[]): void => {
        this.state.update((s) => {
            s.filters = filters;
        });
    };

    onSortChange = (sort: SortState | undefined): void => {
        if (sort === undefined) {
            this.state.update((s) => {
                s.sortColumn = undefined;
            });
            return;
        }
        if (isSortList(sort)) return;
        this.state.update((s) => {
            s.sortColumn = sort;
        });
    };

    onVisibleRowsChange = (rows: readonly any[]): void => {
        this.setDisplayedRowCount(rows.length);
    };

    /** What a blank row contains, and the one place a minted row gets its identity. */
    newRow = (): any => {
        const key = (this._maxRowId++).toString();
        const row = this.gridDocument?.newRow(key) ?? {};
        registerRow(row, key);
        return row;
    };

    /**
     * What a blank column looks like — the next unused spreadsheet-style letter.
     *
     * The minted key is remembered until `onColumnsChange` reports the new set, because
     * the grid builds a whole batch before adding any of it: `addBlankColumns(count)` calls
     * this `count` times against an unchanged `options.columns`, so a batch would otherwise
     * mint the same letter every time. A paste two columns wider than the grid is the way
     * users hit it — it lands as one `addBlankColumns(2)` — and "Insert N columns" from the
     * context menu takes the same path.
     */
    newColumn = (): Column => {
        const taken = [
            ...this.state.get().columns,
            ...[...this._pendingColumnKeys].map((key) => ({ key }) as Column),
        ];
        const [key] = nextColumnKeys(taken, 1);
        this._pendingColumnKeys.add(key);
        return {
            key,
            name: key,
            dataType: "string",
            width: 100,
            resizable: true,
        };
    };

    // ── Search ───────────────────────────────────────────────

    setSearch = (search: string): void => {
        this.state.update((s) => {
            s.search = search;
        });
    };

    clearSearch = (): void => {
        this.state.update((s) => {
            s.search = "";
        });
    };

    // ── Write gate ────────────────────────────────────────────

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

    // ── Script API support ────────────────────────────────────

    /**
     * Write one cell, addressed by row key.
     *
     * Deliberately not `grid.setCellValue(rowIndex, colIndex, ...)`: that takes indices into the
     * *displayed* rows, which diverge from source order the moment the grid is sorted or
     * filtered, so a script would silently edit a different row than it named.
     */
    editRow = (columnKey: string, rowKey: string, value: any): void => {
        this.assertCanWrite();
        const row = this.liveRows().find((r) => getRowKey(r) === rowKey);
        if (!row) return;
        row[columnKey] = value;
        this.gridPort.get()?.refresh();
        this.scheduleSerialize();
    };

    addRows = (count = 1, insertIndex?: number): any[] => {
        this.assertCanWrite();
        const rows = Array.from({ length: count }, () => this.newRow());
        const grid = this.gridPort.get();
        if (grid) {
            const added = grid.addRows(rows, insertIndex);
            this.setRowCount(this.liveRows().length);
            this.scheduleSerialize();
            return added;
        }
        if (insertIndex !== undefined) this._rows.splice(insertIndex, 0, ...rows);
        else this._rows.push(...rows);
        this.setRowCount(this._rows.length);
        this.scheduleSerialize();
        return rows;
    };

    deleteRows = (rowKeys: string[]): void => {
        this.assertCanWrite();
        const grid = this.gridPort.get();
        if (grid) {
            grid.deleteRows(rowKeys);
        } else {
            this._rows = this._rows.filter((r) => !rowKeys.includes(getRowKey(r)));
        }
        this.setRowCount(this.liveRows().length);
        this.scheduleSerialize();
    };

    addColumns = (count = 1, insertBeforeKey?: string): Column[] => {
        this.assertCanWrite();
        const current = this.state.get().columns;
        const newColumns: Column[] = nextColumnKeys(current, count).map((key) => ({
            key,
            name: key,
            dataType: "string",
            width: 100,
            resizable: true,
        }));
        let index = current.length;
        if (insertBeforeKey !== undefined) {
            const found = current.findIndex((c) => c.key === insertBeforeKey);
            if (found >= 0) index = found;
        }
        const grid = this.gridPort.get();
        if (grid) {
            // `onColumnsChange` records the new set; nothing to write here.
            return grid.addColumns(newColumns, index);
        }
        const columns = [...current];
        columns.splice(index, 0, ...newColumns);
        this.onColumnsChange(columns);
        return newColumns;
    };

    deleteColumns = (columnKeys: string[]): void => {
        this.assertCanWrite();
        this.stripColumnData(columnKeys);
        const grid = this.gridPort.get();
        if (grid) {
            grid.deleteColumns(columnKeys);
            return;
        }
        this.onColumnsChange(
            this.state.get().columns.filter((c) => !columnKeys.includes(String(c.key))),
        );
    };

    /**
     * Rewrite every row through a mapper, for `ColumnsOptions` applying a key or type change.
     *
     * Replaces the array rather than writing through it, because that is what the caller's
     * mapper produces — so the identities have to be carried over, or every row would get a
     * fresh key and the focus would land nowhere.
     */
    onUpdateRows = (updateFunc: (rows: any[]) => any[]): void => {
        this.assertCanWrite();
        const rows = this.liveRows();
        const updated = updateFunc(rows);
        if (updated === rows) return;
        updated.forEach((row, i) => {
            const previous = rows[i];
            if (previous && row !== previous) registerRow(row, getRowKey(previous));
        });
        this.setRows(updated, this.state.get().columns);
        this.scheduleSerialize();
    };

    // ── CSV options ─────────────────────────────────────────────────────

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

    toggleWithColumns = (): void => {
        this.flushPendingEdits();
        this.columnSettings.forget();
        this.state.update((s) => {
            s.csvWithColumns = !s.csvWithColumns;
        });
    };

    // ── Serialization ───────────────────────────────────────────────────

    private getContentToSave(): string {
        this.gridDocument ??= this.codec.parse("", this.codecOptions());
        return this.gridDocument.serialize(this.liveRows(), this.state.get().columns);
    }

    /**
     * Write the rows back to the text host, once per tick.
     *
     * Deferred rather than synchronous, for two reasons. the grid's own documentation disagrees
     * with itself about whether `onEdit` fires before or after the value is written — `editable`
     * says after, `onEdit` says before — and a microtask is correct either way, where a
     * synchronous read could serialize the row as it was and write a one-edit-stale file with
     * nothing to show that anything went wrong. And it coalesces: a range delete or a 100-cell
     * paste fires `onEdit` per cell, which becomes one `changeContent` instead of a hundred —
     * one dirty transition, one undo step.
     */
    private scheduleSerialize(): void {
        if (this._serializeQueued) return;
        this._serializeQueued = true;
        void Promise.resolve().then(() => {
            if (this._serializeQueued) this.serializeQueuedEdits();
        });
    }

    protected override flushPendingEdits(): void {
        if (!this._serializeQueued || this._host?.encrypted) return;
        this.serializeQueuedEdits();
    }

    private serializeQueuedEdits(): void {
        this._serializeQueued = false;
        this.setRowCount(this.liveRows().length);
        this.onDataChanged();
    }

    onDataChanged = (): void => {
        if (!this.canWrite) return;
        const content = this.getContentToSave();
        this.writeToHost(content, true);
        const { columns } = this.state.get();
        const keys = this.gridDocument?.keysWhenReread?.(columns);
        if (keys && this.columnSettings.written(columns, keys)) this.mirrorSettings();
    };

    // ── Static helpers ──────────────────────────────────────────────────

}

// ── Helpers (file-local) ────────────────────────────────────────────────
