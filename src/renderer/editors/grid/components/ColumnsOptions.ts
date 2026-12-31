import { t } from "../../../../shared/i18n/t";
import { errMessage } from "../../../../shared/utils";
import { convertCellToNumber, exactColumn, exactColumns, forgetExactNumber } from "../utils/exact-numbers";
import { TComponentState } from "../../../core/state/state";
import type { CellEditEvent, Column, DataType } from "@persephone-ui/av-grid";
import { rewriteRowKeys, type RowKeyChange } from "../utils/grid-utils";
import { AVGrid } from "../../../controls/kit-grid";
import { PopoverView } from "../../../controls/PopoverView";
import { ButtonView } from "../../../controls/ButtonView";
import { applyPanelAttributes, createPanelElement, createSpacerElement, resolvePanelAttributes } from "../../../controls/panel-style";
import { createTextElement } from "../../../controls/text-style";
import { SubtreeSwap } from "../../../view/subtree-swap";
import { VanillaView } from "../../../view/vanilla-view";
import { TPopperModel } from "../../../api/dialogs/dialog-types";
import { parseBoolean, parseString } from "../../../core/utils/parse-utils";
import { showPopper, visiblePoppers } from "../../../api/dialogs/dialogs-state";
import { showConfirmationDialog } from "../../../api/dialogs/ConfirmationDialog";
import { showGridContextMenu } from "../../../api/dialogs/grid-context-menu";
import { DialogButton, dialogButton } from "../../../api/dialogs/dialog-buttons";
import type { DialogViewProps } from "../../../api/dialogs/dialog-view-registry";
import { registerDialogView } from "../../../api/dialogs/dialog-view-registry";

const minWidth = 240;
const minHeight = 160;
const maxWidth = 440;
const maxHeight = 300;

/** Which columns are shown, and in which order, is chosen in the list of the button beside it. */
const getColumns = (isCsv: boolean): Column[] => [
    { key: "newKey", name: "Key*", width: "100%" },
    { key: "newDataType", name: "Type", options: ["string", "number", "boolean"], width: 100, hidden: isCsv },
];

interface EditColumnRow {
    idx: string;
    oldKey?: string;
    newKey?: string;
    oldName?: string;
    newName?: string;
    oldDataType?: DataType;
    newDataType?: DataType;
}

const getRowKey = (row: EditColumnRow) => row.idx;

/**
 * `rows` is **not** here. This popover's grid owns its own row array the same way
 * the editor's does — immer would deep-freeze anything put into this state, and the grid writes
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

/** A key is required, but a column of `{"": 1}` keeps the empty one that it has. */
const hasKey = (row: EditColumnRow): row is EditColumnRow & { newKey: string } =>
    Boolean(row.newKey) || (row.newKey === "" && row.oldKey === "");

class ColumnsOptionsModel extends TPopperModel<ColumnsOptionsState, undefined> {
    el = undefined as Element | undefined;
    pageId = undefined as string | undefined;
    /** The editor's grid, whose columns this popover edits. */
    gridModel = undefined as AVGrid<any> | undefined;
    /** This popover's own grid, which owns the `EditColumnRow` array. */
    grid = undefined as AVGrid<EditColumnRow> | undefined;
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
            oldKey: col.key.toString(),
            newKey: col.key.toString(),
            oldName: col.name,
            newName: col.name,
            oldDataType: col.dataType,
            newDataType: col.dataType,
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

    /** The edit rows, wherever they currently live. */
    private liveRows = (): EditColumnRow[] => {
        return (this.grid?.getRows() as EditColumnRow[] | undefined) ?? this.rows;
    };

    private markChanged = () => {
        if (this.state.get().changed) return;
        this.state.update((s) => {
            s.changed = true;
        });
    };

    /**
     * A key was typed — carry it into the caption unless the caption was set by hand.
     *
     * the grid has already written `row[columnKey]` by the time this runs, so the "previous" key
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
        newDataType: "string" as DataType,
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
                .filter((key): key is string => key !== undefined && !columns.some((c) => c.newKey === key)),
        );
        const changed = columns.filter((c) => hasKey(c) && c.oldKey !== c.newKey);
        const change: RowKeyChange = {
            renames: new Map(changed.filter((c) => c.oldKey !== undefined).map((c) => [c.oldKey!, c.newKey!])),
            dropped,
            required: changed.map((c) => c.newKey!),
        };
        const changedTypes = columns.filter(
            (c) => c.oldKey !== undefined && c.oldDataType !== c.newDataType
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
            .filter(hasKey)
            .map((row) => {
                const existing = columns.find((c) => c.key === row.oldKey);
                const next = {
                    ...existing,
                    key: row.newKey,
                    // An empty header cell stays empty.
                    name: row.newName || (row.oldName === "" ? "" : row.newKey),
                    dataType: row.newDataType,
                } as Column;
                // Found in the values of the old type, such as the calendar for days.
                if (existing && row.newDataType !== row.oldDataType) delete next.filterType;
                // `sortValue` closes over the key, so a renamed column is built again.
                return existing?.sortValue ? exactColumn(next) : next;
            });
        return exactColumns(list, this.writtenRows);
    };

    /**
     * Drop the filters of renamed and deleted columns, and the sort by one: otherwise they would apply to whichever column
     * has that key now. A filter goes with the type too: it holds values of the old one, and could hide every row. Before
     * `setColumns`, and matched on `oldKey`, the name that the column still has.
     */
    private dropStaleViewState = (grid: AVGrid<any>): void => {
        const moved = new Set(
            [
                ...this.liveRows().filter((r) => r.oldKey !== undefined && r.oldKey !== r.newKey),
                ...this.state.get().deleted,
            ].map((r) => r.oldKey as string),
        );
        const filters = grid.getFilters();
        const retyped = new Set(this.liveRows().filter((r) => r.oldDataType !== r.newDataType).map((r) => r.oldKey));
        const kept = filters.filter((f) => !moved.has(String(f.columnKey)) && !retyped.has(String(f.columnKey)));
        if (kept.length !== filters.length) grid.setFilters(kept);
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
        if (row.oldKey === undefined || row.oldKey === key) return false;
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
            if (hasKey(row)) {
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

        const applyButton = this.child(new ButtonView({
            name: "columns-options-apply",
            variant: "primary",
            onClick: () => { void this.props.model.applyChanges(); },
            children: t("common.apply"),
        }));
        const cancelButton = this.child(new ButtonView({
            name: "columns-options-cancel",
            onClick: () => this.props.model.close(undefined),
            children: t("common.cancel"),
        }));
        const children: Node[] = [];
        if (this.props.error) children.push(createTextElement(this.props.error, { color: "error" }));
        children.push(createSpacerElement(), applyButton.root, cancelButton.root);
        this.root.append(...children);
        applyButton.mount();
        cancelButton.mount();
    }
}

class ColumnsOptionsContentView extends VanillaView<undefined> {
    private readonly model: ColumnsOptionsModel;
    private footerSwap: SubtreeSwap<string> | undefined;

    public constructor(host: HTMLElement, model: ColumnsOptionsModel) {
        // Adopt the popover host so the panel, grid and footer remain direct native children of
        // the floating root. PopoverFloatingView owns the host's root attributes.
        super(undefined, host);
        this.model = model;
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
            paddingX: "md",
            paddingY: "xs",
            borderBottom: true,
        }, [createTextElement(t("editors.editColumns"), { size: "sm", color: "light" })]);
        outerPanel.append(headerPanel);

        const gridPanel = createPanelElement({ direction: "column", flex: 1, minHeight: 0 });
        outerPanel.append(gridPanel);
        this.root.append(outerPanel);
        const { model } = this;
        const grid = AVGrid.create<EditColumnRow>(gridPanel, {
            name: "columns-options-grid",
            columns: getColumns(model.isCsv),
            rows: model.rows,
            getRowKey,
            rowNoun: "column",
            disableSorting: true,
            disableFiltering: true,
            disableColumnReorder: true,
            editable: true,
            canAddRows: true,
            canDeleteRows: true,
            newRow: model.newRow,
            onEdit: model.onEdit,
            onAddRows: model.onAddRows,
            onDeleteRows: model.onDeleteRows,
            onGridContextMenu: showGridContextMenu,
        });
        model.grid = grid;
        this.own(() => {
            model.grid = undefined;
            grid.destroy();
        });

        const footerSwap = new SubtreeSwap<string>(outerPanel);
        this.footerSwap = footerSwap;
        this.own(() => footerSwap.dispose());

        this.bind(
            this.model.state,
            (state) => state,
            (state) => {
                this.syncFooter(state.changed ? state.error : null);
            },
        );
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
        this.child(new PopoverView({
            name: "columns-options-popover",
            pageId: this.model.pageId,
            resizable: true,
            onCancel: () => {
                this.model.closeIfUnchanged(); // closes the popover too
                return false;
            },
            // Its page was hidden: otherwise the next press on the button would only close what is gone already.
            onDismiss: () => this.model.close(undefined),
            view: (host) => new ColumnsOptionsContentView(host, this.model),
        })).open(this.model.el);
    }
}

registerDialogView(showColumnsOptionsId, ColumnsOptionsView);

export const showColumnsOptions = async (
    el: Element,
    gridModel: AVGrid<any>,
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
