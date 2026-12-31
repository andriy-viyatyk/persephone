import type { CellFocus, Column, DataType, Filter, SortColumn } from "@persephone-ui/av-grid";

/**
 * What is remembered about one column, and the whole of it.
 *
 * Deliberately **not** the grid's `Column`. The old grid persisted its own
 * `Column` objects, which made a third-party type the on-disk contract in two places — the
 * descriptor in `openFiles.txt` and embedded editor state slots —
 * so a field rename upstream became a migration over users' disks. It also invited a
 * function-valued hook onto a `JSON.stringify` path, which would fail asymmetrically: surviving
 * a Grid↔Monaco switch, vanishing after a restart.
 *
 * These fields are all the editor has ever actually written. Everything else on a column
 * is either derived from the data (width detection, data type) or a default.
 *
 * Older descriptors also carry `resizible` and `filterType`. `toColumnSetting` drops them.
 */
export interface GridColumnSetting {
    key: string;
    name?: string;
    width?: number | `${number}%`;
    hidden?: boolean;
    dataType?: DataType;
}

/** Project a live column down to what is worth remembering. */
function toColumnSetting(column: Column): GridColumnSetting {
    const setting: GridColumnSetting = { key: String(column.key) };
    if (column.name !== undefined) setting.name = column.name;
    if (column.width !== undefined) setting.width = column.width;
    if (column.hidden !== undefined) setting.hidden = column.hidden;
    if (column.dataType !== undefined) setting.dataType = column.dataType;
    return setting;
}

/** What else is remembered under the key of a column. */
export interface GridKeyedState {
    filters: Filter[];
    sortColumn: SortColumn | undefined;
    focus: CellFocus | undefined;
}

/**
 * The remembered column settings of one Grid. It owns the rule that remembered settings can never
 * remove a column or move data: they only restore order, widths, hidden flags and types.
 *
 * It also knows which column is which when the text is read again. A CSV without a header row has
 * letters for keys, by place. After a column was moved and the file written, column "b" is the first
 * one there and will be "a"; remembered as "b", the order would be applied to the wrong columns, and
 * the next write would swap them in the file. The grid itself keeps the keys it has until then.
 */
export class GridColumnSettings {
    private settings: GridColumnSetting[] = [];
    /** Live key to the key in the text as it was last written, where they differ. */
    private rereadKeys: ReadonlyMap<string, string> = new Map();

    /** Restore the persisted form (also narrows legacy descriptors). */
    load(saved: readonly GridColumnSetting[]): void {
        this.settings = saved.map((s) => toColumnSetting(s as Column));
        this.rereadKeys = new Map();
    }

    /** The persisted form: under the keys that the text gives when it is read again. */
    snapshot(): GridColumnSetting[] {
        if (!this.rereadKeys.size) return this.settings;
        return this.settings.map((setting) => {
            const key = this.rereadKey(setting.key);
            // The letter is also the name, unless the user has given it one.
            return setting.name === setting.key ? { ...setting, key, name: key } : { ...setting, key };
        });
    }

    /** The same for what else is remembered by column. */
    snapshotOf({ filters, sortColumn, focus }: GridKeyedState): GridKeyedState {
        if (!this.rereadKeys.size) return { filters, sortColumn, focus };
        const { selection } = focus ?? {};
        return {
            filters: filters.map((filter) => {
                const columnKey = this.rereadKey(filter.columnKey);
                return { ...filter, columnKey, columnName: filter.columnName === filter.columnKey ? columnKey : filter.columnName };
            }),
            sortColumn: sortColumn && { ...sortColumn, key: this.rereadKey(sortColumn.key) },
            focus: focus && {
                ...focus,
                columnKey: this.rereadKey(focus.columnKey),
                selection: selection && {
                    ...selection,
                    colKeyStart: this.rereadKey(selection.colKeyStart),
                    colKeyEnd: this.rereadKey(selection.colKeyEnd),
                },
            },
        };
    }

    private rereadKey(key: PropertyKey): string {
        return this.rereadKeys.get(String(key)) ?? String(key);
    }

    /** The text was written with these columns; `keys` are theirs when it is read again. True: others than before. */
    written(columns: readonly Column[], keys: readonly string[]): boolean {
        const changed = new Map(columns.map((column, index) => [String(column.key), keys[index]] as const)
            .filter(([live, reread]) => live !== reread));
        const isSame = changed.size === this.rereadKeys.size
            && [...changed].every(([live, reread]) => this.rereadKeys.get(live) === reread);
        this.rereadKeys = changed;
        return !isSame;
    }

    /** The text has been read again: its keys are the live ones now. Returns the rest under them, when they are others. */
    reread(state: GridKeyedState): GridKeyedState | undefined {
        if (!this.rereadKeys.size) return undefined;
        const keyed = this.snapshotOf(state);
        this.settings = this.snapshot();
        this.rereadKeys = new Map();
        return keyed;
    }

    /** Only for a user's own column action. Never call it from a parse. */
    remember(columns: readonly Column[]): void {
        this.settings = columns.map(toColumnSetting);
    }

    /** The user redefined the columns (CSV delimiter or header row). */
    forget(): void {
        this.settings = [];
    }

    /**
     * Merge the settings onto the detected columns. Every detected column is returned: known ones
     * in the remembered order, each unknown one right after its predecessor in the file (so a
     * write keeps the file's order). A setting whose key is not in the data is skipped, because
     * the grid rejects a column no row carries.
     *
     * `namesFromFile`: with a CSV header row the caption is file text; a remembered one never
     * covers it.
     */
    apply(detected: Column[], { namesFromFile = false } = {}): Column[] {
        if (!this.settings.length) return detected;
        const byKey = new Map(detected.map((c) => [String(c.key), c]));
        const placed = new Set<string>();
        const result: Column[] = [];
        for (const s of this.settings) {
            const column = byKey.get(s.key);
            if (!column || placed.has(s.key)) continue;
            placed.add(s.key);
            const merged = { ...column, ...s } as Column;
            if (namesFromFile) merged.name = column.name;
            result.push(merged);
        }
        let previous: string | undefined;
        for (const column of detected) {
            const key = String(column.key);
            if (!placed.has(key)) {
                const at = previous === undefined
                    ? 0
                    : result.findIndex((c) => String(c.key) === previous) + 1;
                result.splice(at, 0, column);
                placed.add(key);
            }
            previous = key;
        }
        return result;
    }
}
