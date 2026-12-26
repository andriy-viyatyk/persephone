import { t } from "../../../../shared/i18n/t";
import { errMessage } from "../../../../shared/utils";
import { convertCellToNumber, exactColumn, exactColumns, forgetExactNumber } from "../utils/exact-numbers";
import { TComponentState } from "../../../core/state/state";
import type { CellEditEvent, Column, DataGridInstance, DataType } from "../../../uikit/DataGrid/types";
import { resolveFilterMode, rewriteRowKeys, withFilterMode, type GridFilterMode, type RowKeyChange } from "../utils/grid-utils";
import { DataGridView } from "../../../uikit/DataGrid/DataGridView";
import { PopoverView } from "../../../uikit/Popover/PopoverView";
import type { PopoverViewProps } from "../../../uikit/Popover/PopoverView";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import "../../../uikit/Button/Button.css";
import { SpacerView } from "../../../uikit/Spacer/SpacerView";
import { createPanelElement, applyPanelAttributes, resolvePanelAttributes } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { SubtreeSwap } from "../../../uikit/shared/subtree-swap";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { TPopperModel } from "../../../api/dialogs/dialog-types";
import { parseBoolean, parseString } from "../../../core/utils/parse-utils";
import { showPopper, visiblePoppers } from "../../../api/dialogs/dialogs-state";
import { showConfirmationDialog } from "../../../api/dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../../../api/dialogs/dialog-buttons";
import type { DialogViewProps } from "../../../api/dialogs/dialog-view-registry";
import { registerDialogView } from "../../../api/dialogs/dialog-view-registry";

const minWidth = 240;
const minHeight = 160;
const maxWidth = 440;
const maxHeight = 300;

/**
 * The popover's own columns — and none of them is a status column any more.
 *
 * All three carried `isStatusColumn: true` under the previous grid, where it only affected the
 * *header*: no resize, no drag-reorder. av-grid reads it as "not a data column" and therefore
 * **refuses to edit it** (`EditingModel`), which would have made this popover — whose entire job
 * is editing these three fields — read-only. The header intent that still matters is expressed
 * directly with `resizable`.
 *
 * The av-grid migration initially lost header dragging, but `disableColumnReorder: true` restores
 * the old no-drag behavior; the popover's column layout remains intentionally unpersisted.
 */
const getColumns = (isCsv: boolean): Column[] => [
    {
        key: "visible",
        dataType: "boolean",
        name: "👁",
        width: 40,
        resizable: false,
    },
    {
        key: "newDataType",
        name: "Type",
        options: ["string", "number", "boolean"],
        width: 100,
        resizable: true,
        hidden: isCsv,
    },
    {
        key: "newFilterType",
        name: "Filter",
        options: ["options", "text"],
        width: 90,
        resizable: true,
    },
    {
        key: "newKey",
        name: "Key*",
        resizable: true,
        width: 240,
    },
];

interface EditColumnRow {
    idx: string;
    oldHidden?: boolean;
    visible: boolean;
    oldKey?: string;
    newKey?: string;
    oldName?: string;
    newName?: string;
    oldDataType?: DataType;
    newDataType?: DataType;
    oldFilterType?: GridFilterMode;
    newFilterType?: GridFilterMode;
}

const getRowKey = (row: EditColumnRow) => row.idx;

/**
 * `rows` is **not** here. This popover's grid owns its own row array the same way
 * the editor's does — immer would deep-freeze anything put into this state, and av-grid writes
 * `row[key] = value` itself when a cell is edited. The rows live on the model as a plain field
 * and are read back through `getRows()`.
 */
const defaultColumnsOptionsState = {
    deleted: [] as EditColumnRow[],
    changed: false,
    error: "",
    /** The question about values that are no number is open. */
    asking: false,
};

type ColumnsOptionsState = typeof defaultColumnsOptionsState;

class ColumnsOptionsModel extends TPopperModel<ColumnsOptionsState, undefined> {
    el = undefined as Element | undefined;
    pageId = undefined as string | undefined;
    /** The editor's grid, whose columns this popover edits. */
    gridModel = undefined as DataGridInstance<any> | undefined;
    /** This popover's own grid, which owns the `EditColumnRow` array. */
    grid = undefined as DataGridInstance<EditColumnRow> | undefined;
    /** The rows, before this popover's grid exists to own them. */
    rows = [] as EditColumnRow[];
    isCsv = false;
    onUpdateRows = undefined as
        | ((updateFunc: (rows: any[]) => any[]) => void)
        | undefined;
    width = undefined as number | undefined;
    height = undefined as number | undefined;
    rowIndex = 0;
    /** The data rows of the last Apply, after conversion. */
    private writtenRows = [] as any[];

    /** Close, unless an edit would be lost or another popper is open above. */
    closeIfUnchanged = () => {
        if (visiblePoppers().length === 1 && !this.state.get().changed) {
            this.close(undefined);
        }
    };

    prepareEditColumns = () => {
        const columns = this.gridModel?.getColumns() ?? [];
        this.rows = columns.map((col) => ({
            idx: (this.rowIndex++).toString(),
            oldHidden: col.hidden,
            visible: !col.hidden,
            oldKey: col.key.toString(),
            newKey: col.key.toString(),
            oldName: col.name,
            newName: col.name,
            oldDataType: col.dataType,
            newDataType: col.dataType,
            oldFilterType: resolveFilterMode(col),
            newFilterType: resolveFilterMode(col),
        }));
    };

    calcInitialSize = () => {
        const width = this.gridModel?.element.offsetWidth;
        const height = this.gridModel?.element.offsetHeight;
        if (width && height) {
            this.width = Math.min(Math.max(width, minWidth), maxWidth);
            this.height = Math.min(Math.max(height, minHeight), maxHeight);
        }
    };

    setGrid = (grid: DataGridInstance<EditColumnRow> | null) => {
        this.grid = grid ?? undefined;
    };

    /** The edit rows, wherever they currently live. */
    private liveRows = (): EditColumnRow[] => {
        return (this.grid?.getRows() as EditColumnRow[] | undefined) ?? this.rows;
    };

    /** The rows the view hands back on every render — the grid's own array, never a stale seed. */
    rowsForGrid = (): readonly EditColumnRow[] => this.liveRows();

    private markChanged = () => {
        if (this.state.get().changed) return;
        this.state.update((s) => {
            s.changed = true;
        });
    };

    /**
     * A key was typed — carry it into the caption unless the caption was set by hand.
     *
     * av-grid has already written `row[columnKey]` by the time this runs, so the "previous" key
     * is not available to compare against. `oldName` is, and it is the better test anyway: the
     * caption tracks the key while it still matches the key it was derived from.
     */
    onEdit = (edit: CellEditEvent<EditColumnRow>) => {
        const row = edit.row;
        if (edit.columnKey === "newKey" && (!row.newName || row.newName === row.oldName)) {
            row.newName = edit.value;
        }
        this.markChanged();
    };

    onAddRows = () => {
        this.markChanged();
    };

    newRow = (): EditColumnRow => ({
        idx: (this.rowIndex++).toString(),
        visible: true,
        newDataType: "string" as DataType,
        newFilterType: "options",
    });

    onDeleteRows = (e: { rows: readonly EditColumnRow[] }) => {
        const removed = [...e.rows];
        this.state.update((s) => {
            s.deleted = [...s.deleted, ...removed];
            s.changed = true;
        });
    };

    private updateRows = (rows: any[]) => {
        this.writtenRows = this.convertRows(rows).rows;
        return this.writtenRows;
    };

    /** The rows as Apply writes them, and how many values are no number. Changes nothing in `rows`. */
    private convertRows = (rows: any[]): { rows: any[]; unfit: number } => {
        const columns = this.liveRows();
        const { deleted } = this.state.get();
        const dropped = new Set(
            deleted
                .map((r) => r.oldKey)
                .filter((key): key is string => !!key && !columns.some((c) => c.newKey === key)),
        );
        const changed = columns.filter((c) => c.newKey && c.oldKey !== c.newKey);
        const change: RowKeyChange = {
            renames: new Map(changed.filter((c) => c.oldKey).map((c) => [c.oldKey!, c.newKey!])),
            dropped,
            required: changed.map((c) => c.newKey!),
        };
        const changedTypes = columns.filter(
            (c) => c.oldKey && c.oldDataType !== c.newDataType
        );

        if (!dropped.size && !changed.length && !changedTypes.length) {
            return { rows, unfit: 0 };
        }

        let unfit = 0;
        const converted = rows.map((row) => {
            const newRow = rewriteRowKeys(row, change);
            if (!newRow || typeof newRow !== "object") return newRow;
            for (const typeChange of changedTypes) {
                const key = typeChange.newKey!;
                forgetExactNumber(newRow, key);
                switch (typeChange.newDataType) {
                    case "number":
                        // Marks an exact value again.
                        if (!convertCellToNumber(newRow, key)) unfit++;
                        break;
                    case "boolean":
                        newRow[key] = parseBoolean(newRow[key]);
                        break;
                    default:
                        newRow[key] = parseString(newRow[key]);
                        break;
                }
            }
            return newRow;
        });
        return { rows: converted, unfit };
    };

    private updateColumns = (columns: Column[]): Column[] => {
        const rows = this.liveRows();

        const list = rows
            .filter((r) => r.newKey)
            .map((row) => {
                const existing = columns.find((c) => c.key === row.oldKey);
                // `withFilterMode` owns both `filterType` and `textFilterOps`, which have to
                // travel together; it also normalizes the options arm to the ABSENT form, which
                // is what the persisted setting stores and what av-grid already defaults to.
                const next = withFilterMode(
                    {
                        ...existing,
                        key: row.newKey,
                        // An empty header cell stays empty.
                        name: row.newName || (row.oldName === "" ? "" : row.newKey),
                        dataType: row.newDataType,
                        hidden: !row.visible,
                    } as Column,
                    row.newFilterType ?? "options",
                );
                // `sortValue` closes over the key, so a renamed column is built again.
                return existing?.sortValue ? exactColumn(next) : next;
            });
        return exactColumns(list, this.writtenRows);
    };

    /**
     * Drop the active filter of every column whose filter mode or key changed, and of deleted
     * columns; drop the sort if it names a renamed or deleted key.
     *
     * A filter's value only fits its own mode (checklist: an array, text: an operator object), and
     * after a rename a filter or sort would silently apply to whichever column now has that key.
     *
     * It has to happen BEFORE `setColumns`. av-grid re-validates filters when it restores them,
     * not when the host replaces the columns, so a stale filter would simply keep matching by its
     * old predicate behind the new popover. Going through `setFilters` / `setSort` also means the
     * editor records the narrowed state, so the persisted settings follow.
     *
     * Columns are matched on `oldKey`: the name the column has right now, before this Apply.
     */
    private dropStaleViewState = (grid: DataGridInstance<any>): void => {
        const moved = new Set(
            [
                ...this.liveRows().filter((r) => r.oldKey && r.oldKey !== r.newKey),
                ...this.state.get().deleted,
            ].map((r) => r.oldKey as string),
        );
        const stale = new Set([
            ...moved,
            ...this.liveRows()
                .filter((r) => r.oldKey && (r.oldFilterType ?? "options") !== (r.newFilterType ?? "options"))
                .map((r) => r.oldKey as string),
        ]);
        if (stale.size) {
            const filters = grid.getFilters();
            const kept = filters.filter((f) => !stale.has(String(f.columnKey)));
            if (kept.length !== filters.length) grid.setFilters(kept);
        }
        const sort = grid.getSort();
        if (sort && !Array.isArray(sort) && moved.has((sort as { key: string }).key)) {
            grid.setSort(undefined);
        }
    };

    /**
     * A rename onto a key the popover does not list but some row holds (keys above the column
     * limit, or added by an outside change) would overwrite those values.
     */
    private wouldOverwriteUnlisted = (row: EditColumnRow): boolean => {
        const key = row.newKey!;
        if (!row.oldKey || row.oldKey === key) return false;
        const listed = [...this.liveRows(), ...this.state.get().deleted].some((r) => r.oldKey === key);
        if (listed) return false;
        return (this.gridModel?.getRows() ?? []).some(
            (data) => !!data && Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined,
        );
    };

    private validate = () => {
        const keys = new Set<string>();
        const rows = this.liveRows();
        for (const row of rows) {
            if (row.newKey) {
                if (keys.has(row.newKey)) {
                    this.state.update((s) => {
                        s.error = "Duplicate key";
                    });
                    return false;
                }
                keys.add(row.newKey);
                if (this.wouldOverwriteUnlisted(row)) {
                    this.state.update((s) => {
                        s.error = "Duplicate key";
                    });
                    return false;
                }
            } else {
                this.state.update((s) => {
                    s.error = "Key is required";
                });
                return false;
            }
        }
        return true;
    };

    applyChanges = async () => {
        if (this.state.get().asking || !this.validate()) {
            return;
        }
        // Rows first, then columns — the order matters now, where it did not in the previous grid
        // grid. `setColumns` validates the new keys against the rows the grid currently holds,
        // and exempts only keys it already has, so applying a **rename** before the row data
        // carries the new key throws `Unknown column`. Rewriting the rows first means every new
        // key is in the data by the time the columns arrive.
        try {
            if (!(await this.confirmUnfit())) return;
            this.onUpdateRows?.(this.updateRows);
        } catch (error) {
            // The file was locked while the popover was open.
            this.state.update((s) => {
                s.error = errMessage(error);
            });
            return;
        }
        const grid = this.gridModel;
        if (grid) {
            this.dropStaleViewState(grid);
            grid.setColumns(this.updateColumns(grid.getColumns()));
        }
        this.close(undefined);
    };

    /** Count from the rows Apply will convert; ask again when the count changed while the question was open. */
    private confirmUnfit = async (): Promise<boolean> => {
        let accepted = 0;
        for (;;) {
            let unfit = 0;
            this.onUpdateRows?.((rows) => {
                unfit = this.convertRows(rows).unfit;
                return rows; // same array: GridEditor writes nothing
            });
            if (unfit === 0 || unfit === accepted) return true;
            if (!(await this.ask(unfit))) return false;
            if (!this.gridModel?.element.isConnected) {
                this.close(undefined); // the editor was switched or closed meanwhile
                return false;
            }
            accepted = unfit;
        }
    };

    private ask = async (count: number): Promise<boolean> => {
        const focused = document.activeElement;
        this.state.update((s) => {
            s.asking = true;
        });
        try {
            const answer = await showConfirmationDialog({
                message: t("editors.valuesNotNumbers", { count }),
                buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
            });
            return answer === DialogButton.yes;
        } finally {
            this.state.update((s) => {
                s.asking = false;
            });
            if (focused instanceof HTMLElement) focused.focus();
        }
    };
}

const defaultOffset = [0, 2] as [number, number];
const showColumnsOptionsId = Symbol("ShowColumnsOptions");

interface ColumnsOptionsFooterProps {
    readonly model: ColumnsOptionsModel;
    readonly error: string;
}

class ColumnsOptionsFooterView extends VanillaView<ColumnsOptionsFooterProps> {
    public constructor(props: ColumnsOptionsFooterProps) {
        super(props, document.createElement("div"));
    }

    protected onMount(): void {
        applyPanelAttributes(
            this.root,
            resolvePanelAttributes({
                direction: "row",
                align: "center",
                justify: "end",
                gap: "lg",
                paddingX: "lg",
                paddingY: "xs",
            }),
        );

        const cancelButton = this.child(new ButtonView({
            name: "columns-options-cancel",
            onClick: () => this.props.model.close(undefined),
                    children: t("common.cancel"),
        }));
        const applyButton = this.child(new ButtonView({
            name: "columns-options-apply",
            variant: "primary",
            onClick: () => { void this.props.model.applyChanges(); },
                    children: t("common.apply"),
        }));
        const spacer = this.child(new SpacerView({}));
        const children: Node[] = [];
        if (this.props.error) children.push(createTextElement(this.props.error, { color: "error" }));
        children.push(spacer.root, cancelButton.root, applyButton.root);
        this.root.append(...children);
        spacer.mount();
        cancelButton.mount();
        applyButton.mount();
    }
}

class ColumnsOptionsContentView extends VanillaView<undefined> {
    private readonly model: ColumnsOptionsModel;
    private readonly columns: Column[];
    private gridView: DataGridView<EditColumnRow> | undefined;
    private footerSwap: SubtreeSwap<string> | undefined;

    public constructor(host: HTMLElement, model: ColumnsOptionsModel) {
        // Adopt the popover host so the panel, grid and footer remain direct native children of
        // the floating root. PopoverFloatingView owns the host's root attributes.
        super(undefined, host);
        this.model = model;
        this.columns = getColumns(model.isCsv);
    }

    protected onMount(): void {
        const outerPanel = createPanelElement({
            name: "columns-options",
            direction: "column",
            flex: 1,
            position: "relative",
            minWidth: this.model.width ?? minWidth,
            minHeight: this.model.height ?? minHeight,
        });
        const headerPanel = createPanelElement({
            direction: "row",
            background: "dark",
            paddingX: "sm",
            paddingY: "xs",
            borderBottom: true,
        }, [createTextElement(t("editors.editColumns"), { size: "sm", color: "light" })]);
        outerPanel.append(headerPanel);

        const gridView = this.child(new DataGridView<EditColumnRow>(this.gridProps()));
        // A definite height base. `[data-type="data-grid"]` is `flex: 1 1 auto`, so the host's
        // basis is its *content* — and av-grid's own root is `height: 100%`, which cannot resolve
        // against an indefinite parent. It therefore falls back to the scroll area's initial
        // ~51px, the host grows to fill the popover around it, and the grid never re-measures:
        // the popover looks right and the columns list is a sliver. `height: 0` makes the base
        // definite while the inherited `flex-grow: 1` still fills the panel.
        gridView.root.style.height = "0";
        outerPanel.append(gridView.root);
        this.root.append(outerPanel);
        gridView.mount();
        this.gridView = gridView;

        const footerSwap = new SubtreeSwap<string>(outerPanel);
        this.footerSwap = footerSwap;
        this.own(() => footerSwap.dispose());

        this.bind(
            this.model.state,
            (state) => state,
            (state) => {
                // The popover would cover the question; hidden, it keeps its grid and edits.
                this.root.style.visibility = state.asking ? "hidden" : "";
                this.gridView?.update(this.gridProps());
                this.syncFooter(state.changed ? state.error : null);
            },
        );
    }

    private gridProps(): Parameters<DataGridView<EditColumnRow>["update"]>[0] {
        return {
            name: "columns-options-grid",
            columns: this.columns,
            rows: this.model.rowsForGrid(),
            getRowKey,
            rowNoun: "column",
            disableSorting: true,
            disableColumnReorder: true,
            editable: true,
            canAddRows: true,
            canDeleteRows: true,
            newRow: this.model.newRow,
            onGrid: this.model.setGrid,
            onEdit: this.model.onEdit,
            onAddRows: this.model.onAddRows,
            onDeleteRows: this.model.onDeleteRows,
        };
    }

    private syncFooter(error: string | null): void {
        const footerSwap = this.footerSwap;
        if (!footerSwap) return;

        let created: ColumnsOptionsFooterView | undefined;
        footerSwap.set(error, (footerError) => {
            created = new ColumnsOptionsFooterView({ model: this.model, error: footerError });
            return created;
        });
        created?.mount();
    }
}

class ColumnsOptionsView extends VanillaView<DialogViewProps> {
    private readonly model: ColumnsOptionsModel;

    public constructor(props: DialogViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.model = props.model as ColumnsOptionsModel;
    }

    protected onMount(): void {
        const popoverView = this.child(new PopoverView({
            elementRef: this.model.el,
            offset: defaultOffset,
            open: true,
            placement: "bottom-start",
            resizable: true,
            // The editing grid's own popovers (a select cell's option list) are portaled outside
            // this popover; a click on an option is not a click outside Edit Columns.
            outsideClickIgnoreSelector: ".avg-popover",
            ...(this.model.pageId != null ? { "data-page-id": this.model.pageId } : {}),
            onClose: this.model.closeIfUnchanged,
            contentView: (host) => new ColumnsOptionsContentView(host, this.model),
        } satisfies PopoverViewProps));
        popoverView.mount();
    }
}

registerDialogView(showColumnsOptionsId, ColumnsOptionsView);

export const showColumnsOptions = async (
    el: Element,
    gridModel: DataGridInstance<any>,
    isCsv: boolean,
    onUpdateRows: (updateFunc: (rows: any[]) => any[]) => void,
    pageId?: string,
) => {
    // A second press on the button. With unsaved changes the popover stays, and no second one opens.
    const open = visiblePoppers().find((popper) => popper.viewId === showColumnsOptionsId);
    if (open) {
        (open.model as ColumnsOptionsModel).closeIfUnchanged();
        return;
    }
    const model = new ColumnsOptionsModel(
        new TComponentState(defaultColumnsOptionsState)
    );
    model.el = el;
    model.gridModel = gridModel;
    model.pageId = pageId;
    model.isCsv = isCsv;
    model.onUpdateRows = onUpdateRows;
    model.prepareEditColumns();
    model.calcInitialSize();
    await showPopper<void>({
        viewId: showColumnsOptionsId,
        model,
    });
};
