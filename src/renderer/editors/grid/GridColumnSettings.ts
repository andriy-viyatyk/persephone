import type { Column, DataType } from "../../uikit/DataGrid";
import { resolveFilterMode, withFilterMode, type GridFilterMode } from "./utils/grid-utils";

/**
 * What is remembered about one column, and the whole of it.
 *
 * Deliberately **not** av-grid's `Column`. The old grid persisted its own
 * `Column` objects, which made a third-party type the on-disk contract in two places — the
 * descriptor in `openFiles.txt` and embedded editor state slots —
 * so a field rename upstream became a migration over users' disks. It also invited a
 * function-valued hook onto a `JSON.stringify` path, which would fail asymmetrically: surviving
 * a Grid↔Monaco switch, vanishing after a restart.
 *
 * These fields are all the editor has ever actually written. Everything else on a column
 * is either derived from the data (width detection, data type) or a default.
 *
 * Legacy note: descriptors written before carry the old grid's misspelled
 * `resizible`, plus `filterType: "options"` which is now av-grid's default. Both are read and
 * dropped by `toColumnSetting`.
 */
export interface GridColumnSetting {
    key: string;
    name?: string;
    width?: number | `${number}%`;
    hidden?: boolean;
    dataType?: DataType;
    /**
     * The column's filter mode, written ONLY for an explicit `"text"` opt-in.
     *
     * Absent means the options checklist, which is both av-grid's default and this editor's, so
     * a setting written before this field existed needs no migration and no legacy branch: it
     * already says what it meant. `"options"` is accepted on the way in and resolves
     * identically; it is never written, because the absent form is the same answer with less
     * on disk.
     */
    filterType?: GridFilterMode;
}

/** Project a live column down to what is worth remembering. */
function toColumnSetting(column: Column): GridColumnSetting {
    const setting: GridColumnSetting = { key: String(column.key) };
    if (column.name !== undefined) setting.name = column.name;
    if (column.width !== undefined) setting.width = column.width;
    if (column.hidden !== undefined) setting.hidden = column.hidden;
    if (column.dataType !== undefined) setting.dataType = column.dataType;
    if (resolveFilterMode(column) === "text") setting.filterType = "text";
    return setting;
}

/**
 * The remembered column settings of one Grid. It owns the rule that remembered settings can never
 * remove a column or move data: they only restore order, widths, hidden flags and types.
 */
export class GridColumnSettings {
    private settings: GridColumnSetting[] = [];

    /** Restore the persisted form (also narrows legacy descriptors). */
    load(saved: readonly GridColumnSetting[]): void {
        this.settings = saved.map((s) => toColumnSetting(s as Column));
    }

    /** The persisted form. */
    snapshot(): GridColumnSetting[] {
        return this.settings;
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
     * av-grid rejects a column no row carries.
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
            // `withFilterMode` as well as the spread: the setting carries the mode but not
            // `textFilterOps`, and the two have to travel together.
            const merged = { ...column, ...s } as Column;
            if (namesFromFile) merged.name = column.name;
            result.push(withFilterMode(merged, resolveFilterMode(s)));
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
