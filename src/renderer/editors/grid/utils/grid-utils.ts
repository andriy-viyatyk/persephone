import { detectColumnWidth, TEXT_FILTER_OPS, type Column } from "../../../uikit/DataGrid";
import { isExactNumber, markExactNumber } from "./exact-numbers";

/**
 * Which filter body a column's funnel opens, as the Grid editor models it.
 *
 * Only two of av-grid's `FilterType` values are offered: the options checklist and the built-in
 * text filter. The checklist is the default for EVERY column, including strings — `detectColumns`
 * below runs on every file opened without persisted settings, so inferring text from the data
 * type or a distinct-value count would silently replace the checklist on the common
 * low-cardinality categorical column (`status`, `type`, `country`), where ticking known values
 * beats typing a predicate. Text is an explicit per-column choice made in Edit Columns.
 */
export type GridFilterMode = "options" | "text";

/** A column's effective mode. Anything that is not an explicit `"text"` is the checklist. */
export function resolveFilterMode(column: Pick<Column, "filterType">): GridFilterMode {
    return column.filterType === "text" ? "text" : "options";
}

/**
 * Stamp a mode onto a column, with the operator list that goes with it.
 *
 * `textFilterOps` and `filterType: "text"` travel together in both directions: av-grid's
 * validation rejects the field on any other column, and a text column without it would offer
 * only the three comparing chips instead of all five. The options arm therefore deletes both
 * fields rather than setting them to a default — an explicit `filterType: "options"` is
 * identical to an absent one, and the absent form is what the persisted setting stores.
 */
export function withFilterMode(column: Column, mode: GridFilterMode): Column {
    const next = { ...column };
    if (mode === "text") {
        next.filterType = "text";
        next.textFilterOps = TEXT_FILTER_OPS;
    } else {
        delete next.filterType;
        delete next.textFilterOps;
    }
    return next;
}

export interface GridData {
    columns: Column[];
    rows: any[];
}

export interface GridColumn {
    key: string;
    title?: string;
    width?: number;
    dataType?: "string" | "number" | "boolean";
}

const newColumnTypes = () => ({
    stringCount: 0,
    numberCount: 0,
    booleanCount: 0,
})

const WIDTH_ROWS = 100;
/** About what the sample alone could give. More columns make search and filtering take many seconds. */
const MAX_COLUMNS = 1000;
const unlisted = new WeakMap<object, number>();

/** The number of keys of this row array that are not columns because of the column limit. */
export function unlistedColumnCount(rows: unknown): number {
    return (rows && typeof rows === "object" && unlisted.get(rows)) || 0;
}

interface ColumnInfo {
    column: Column;
    /** In `columnOrder` or in a sampled row. */
    listed: boolean;
    /** The sample has a value. */
    typed: boolean;
    sample: ReturnType<typeof newColumnTypes>;
    /** Types of unsampled rows, only while the sample has no value. */
    rest?: ReturnType<typeof newColumnTypes>;
    /** Up to `WIDTH_ROWS` of those rows. */
    carriers: any[];
}

function countType(types: ReturnType<typeof newColumnTypes>, row: any, key: string, value: unknown): void {
    if (typeof value === "number" || (typeof value === "string" && isExactNumber(row, key))) {
        types.numberCount++;
    } else if (typeof value === "boolean") {
        types.booleanCount++;
    } else {
        types.stringCount++;
    }
}

/** Majority vote. */
function dataTypeOf({ stringCount, numberCount, booleanCount }: ReturnType<typeof newColumnTypes>) {
    if (stringCount >= numberCount) return stringCount >= booleanCount ? "string" : "boolean";
    return numberCount >= booleanCount ? "number" : "boolean";
}

function detectColumns(data: any[], columnOrder?: readonly string[]): Column[] {
    const infos = new Map<string, ColumnInfo>();
    const addInfo = (key: string, listed: boolean): ColumnInfo => {
        const info: ColumnInfo = {
            column: { name: key, key, width: 100, resizable: true },
            listed,
            typed: false,
            sample: newColumnTypes(),
            carriers: [],
        };
        infos.set(key, info);
        return info;
    };
    // A known source order (a CSV header) comes first: object keys cannot carry it.
    for (const key of columnOrder ?? []) {
        if (!infos.has(key)) addInfo(key, true);
    }

    // Types and widths come from ~1000 rows (first 200, last 200, 600 spread across the middle);
    // keys come from every row.
    const lastCheck = data.length - 200;
    const middleStep = Math.abs(Math.trunc((data.length - 400) / 600));
    const sampledRows: any[] = [];

    data.forEach((row, idx) => {
        if (!row || typeof row !== "object") return;
        const sampled = idx < 200 || idx >= lastCheck || middleStep === 0 || idx % middleStep === 0;
        if (sampled) sampledRows.push(row);
        for (const key of Object.keys(row)) {
            const info = infos.get(key) ?? addInfo(key, false);
            if (sampled) info.listed = true;
            else if (info.typed) continue;
            const value = row[key];
            if (value === null || value === undefined) continue;
            if (sampled) {
                countType(info.sample, row, key, value);
                info.typed = true;
            } else {
                countType((info.rest ??= newColumnTypes()), row, key, value);
                if (info.carriers.length < WIDTH_ROWS) info.carriers.push(row);
            }
        }
    });

    const all = [...infos.values()];
    let room = MAX_COLUMNS - all.filter((info) => info.listed).length;
    const shown = all.filter((info) => info.listed || room-- > 0);
    if (shown.length < all.length) unlisted.set(data, all.length - shown.length);

    return shown.map(({ column, typed, sample, rest, carriers }) => {
        const fromSample = typed || !rest;
        column.width = detectColumnWidth(fromSample ? sampledRows : carriers, column.key as string, column.name);
        column.dataType = dataTypeOf(fromSample ? sample : rest);
        return column;
    });
}

/**
 * Row identity, held beside the rows rather than inside them.
 *
 * This replaced a `#intrnl-id` property spread into every row and stripped again on every save
 *. That scheme mutated the user's own data, which cost a save path in every
 * serializer and carried a real bug: JSON that already contained the key got a visible column
 * whose values were overwritten with row indices and then deleted on save.
 *
 * **Why not av-grid's inference.** It probes only the first non-null row for an id-shaped
 * property and, finding one, uses `String(row[that])` for every row. Grid rows here are
 * arbitrary user JSON, which very often has an `id`: duplicates would collapse two rows into
 * one identity — so focus, editing, selection and delete address the wrong row — rows missing
 * it would all become `"undefined"`, and because the cell is editable a user typing into it
 * would change a row's identity mid-interaction.
 *
 * **Why the key is the row index.** A `focus.rowKey` of `"12"` persisted before a restart has
 * to resolve to row 12 afterwards, against row objects rebuilt from text by a fresh parse.
 * Seeding by index is what makes that work; av-grid's own WeakMap fallback does not survive a
 * `setRows` that rebuilds the objects.
 */
const rowKeys = new WeakMap<object, string>();

/** Keys minted for rows that reached `getRowKey` unregistered. Never collides with an index. */
let nextRowKey = 0;

/** Give each row its index as an identity. The parse-time counterpart of the old id column. */
export function registerRows(rows: readonly any[], startIndex = 0): void {
    rows.forEach((row, i) => {
        if (row && typeof row === "object") rowKeys.set(row, String(startIndex + i));
    });
}

/** Register one row under an explicit key — for a blank row minted by `newRow`. */
export function registerRow(row: any, key: string): void {
    if (row && typeof row === "object") rowKeys.set(row, key);
}

export function getRowKey(row: any): string {
    if (!row || typeof row !== "object") return "";
    let key = rowKeys.get(row);
    if (key === undefined) {
        // A row nothing registered still needs to be unique: sharing a key would make the grid
        // treat two rows as one. The old scheme returned `""` for all of them.
        key = `r${nextRowKey++}`;
        rowKeys.set(row, key);
    }
    return key;
}

function getGridData(
    jsonData: any,
    columnOrder?: readonly string[],
): GridData {
    let columns: Column[] = [];
    let rows: any[] = [];

    if (jsonData) {
        if (Array.isArray(jsonData)) {
            columns = detectColumns(jsonData, columnOrder);
            rows = jsonData;
        } else if (jsonData instanceof Object) {
            columns = detectColumns([jsonData]);
            rows = [jsonData];
        }
    }

    // Identity is assigned rather than injected, so the ordering that used to matter here —
    // detect the columns *before* adding the id property, or it became a visible column — is
    // gone with it.
    registerRows(rows);

    return { columns, rows };
}

export function getGridDataWithColumns(
    jsonData: any,
    columns?: GridColumn[],
    columnOrder?: readonly string[],
): GridData {
    const gridData = getGridData(jsonData, columnOrder);

    let data = gridData;
    if (columns && columns.length) {
        const newColumns = columns.map((column) => {
            const existing = data.columns.find((c) => c.key === column.key);
            const c: Column = {
                ...(existing ?? {}),
                key: column.key,
                name: column.title ?? column.key,
                width: column.width ?? existing?.width ?? 100,
                dataType: column.dataType ?? existing?.dataType,
                resizable: true,
            };
            if (!existing) {
                c.formatValue = (_column, row) => {
                    const value = row[column.key];
                    return value == null ? "" : String(value);
                };
            }
            return c;
        });
        data = {
            ...data,
            columns: newColumns,
        };
    }
    return data;
}

function* columnNamesGenerator(): Generator<string, string, unknown> {
    const letters = "abcdefghijklmnopqrstuvwxyz";
    let index = 0;
    while (true) {
        let name = "";
        let i = index;
        do {
            name = letters[i % 26] + name;
            i = Math.floor(i / 26) - 1;
        } while (i >= 0);
        yield name;
        index++;
    }
}

/**
 * The first `count` spreadsheet-style column names: a, b, … z, aa, ab, …
 *
 * Headerless CSV names its columns with these rather than the ordinals it used to, so that one
 * file uses one naming scheme: the letters a re-parse produces are the letters `newColumn` goes
 * on to mint from. The old ordinals also had a latent ordering trap — integer-like keys sort
 * ahead of every other key in `Object.keys`, so a numerically-named column could never sit after
 * a named one.
 */
export function columnLetters(count: number): string[] {
    const generator = columnNamesGenerator();
    return Array.from({ length: count }, () => generator.next().value);
}

export function nextColumnKeys(currentColumns: Column[], count: number): string[] {
    const namesSet = new Set<string>(
        currentColumns.map((col) => String(col.key))
    );
    const names: string[] = [];
    const generator = columnNamesGenerator();

    while (names.length < count) {
        const name = generator.next().value;
        if (!namesSet.has(name)) {
            names.push(name);
        }
    }
    return names;
}

/** The key changes of one Edit Columns Apply. */
export interface RowKeyChange {
    /** old key -> new key, only for keys that change */
    renames: ReadonlyMap<string, string>;
    /** keys of deleted columns that no remaining column takes over by keeping them */
    dropped: ReadonlySet<string>;
    /** new keys (renamed or added) every row must carry, or the grid rejects the column */
    required: readonly string[];
}

/**
 * The one owner of renaming, deleting and adding keys in a row. The result is built from the OLD
 * row in one pass, so swaps and shifts cannot read each other's writes.
 */
export function rewriteRowKeys(row: any, change: RowKeyChange): any {
    if (!row || typeof row !== "object") return row;
    const targets = new Set(change.renames.values());
    const entries: Array<[string, unknown]> = [];
    const exact: string[] = [];
    const keep = (from: string, to: string, value: unknown) => {
        entries.push([to, value]);
        if (isExactNumber(row, from)) exact.push(to);
    };
    for (const [key, value] of Object.entries(row)) {
        const renamed = change.renames.get(key);
        if (renamed !== undefined) keep(key, renamed, value);
        else if (!targets.has(key) && !change.dropped.has(key)) keep(key, key, value);
    }
    const next: Record<string, unknown> = Object.fromEntries(entries);
    for (const key of exact) markExactNumber(next, key);
    for (const key of change.required) {
        if (!Object.prototype.hasOwnProperty.call(next, key)) next[key] = undefined;
    }
    return next;
}
