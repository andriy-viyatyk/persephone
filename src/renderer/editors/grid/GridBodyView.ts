import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { AVGrid, type AVGridOptions } from "../../controls/kit-grid";
import {
    createPanelElement,
    type PanelStyleProps,
} from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { VanillaView } from "../../view/vanilla-view";
import { isPageAutoFocusBlocked } from "../../api/dialogs/dialogs-state";
import { showGridContextMenu } from "../../api/dialogs/grid-context-menu";
import type { GridEditor, GridEditorState, GridQueueEvent } from "./GridEditor";
import { getRowKey } from "./utils/grid-utils";

export interface GridBodyViewProps {
    model: GridEditor;
}

interface GridProjection {
    columns: GridEditorState["columns"];
    search: GridEditorState["search"];
    error: GridEditorState["error"];
}

function rootPanelProps(): PanelStyleProps {
    return {
        name: "grid-editor-root",
        direction: "column",
        flex: true,
        position: "relative",
        height: 200,
    };
}

function selectGridProjection(state: GridEditorState): GridProjection {
    return {
        columns: state.columns,
        search: state.search,
        error: state.error,
    };
}

/** All of them at every change: the grid compares with what it has, but for the rows (see `updateGrid`). */
function gridOptions(model: GridEditor): AVGridOptions<any> {
    const { columns, search, filters } = model.state.get();
    const { canWrite } = model;
    return {
        name: `grid-editor-${model.editorId}`,
        columns,
        rows: model.rowsForGrid(),
        getRowKey,
        rowNoun: "row",
        searchString: search,
        // The grid refuses a filter without its column, and filters outlive columns: the header row of a CSV renames all of
        // them. Left out here and not in the state, so that such a filter is there again when its column comes back.
        filters: filters.filter((filter) => columns.some(({ key }) => String(key) === filter.columnKey)),
        filterBar: true,
        editable: canWrite,
        canAddRows: canWrite,
        canDeleteRows: canWrite,
        canAddColumns: canWrite,
        canDeleteColumns: canWrite,
        newRow: model.newRow,
        newColumn: model.newColumn,
        onEdit: model.onEdit,
        onAddRows: model.onAddRows,
        onDeleteRows: model.onDeleteRows,
        onDeleteColumns: model.onDeleteColumns,
        onColumnsChange: model.onColumnsChange,
        onFocusChange: model.onFocusChange,
        onFiltersChange: model.onFiltersChange,
        onSortChange: model.onSortChange,
        onVisibleRowsChange: model.onVisibleRowsChange,
        onGridContextMenu: showGridContextMenu,
    };
}

export class GridBodyView extends VanillaView<GridBodyViewProps> {
    private model: GridEditor;
    private contentPanel!: HTMLDivElement;
    private errorPanel!: HTMLDivElement;
    private errorText!: HTMLSpanElement;
    private grid!: AVGrid<any>;
    private modelSubscription: (() => void) | undefined;
    private queueSubscription: (() => void) | undefined;

    private readonly handleQueue = (event: GridQueueEvent): void => {
        const { grid } = this;
        switch (event.type) {
            case "focus":
                grid.focus();
                break;
            case "focusCell":
                grid.focusCell(event.row, event.col, true);
                break;
        }
    };

    public constructor(props: GridBodyViewProps) {
        super(props, createPanelElement(rootPanelProps()));

        this.model = props.model;
    }

    protected onMount(): void {
        this.model = this.props.model;
        // `minHeight: 0`: the grid writes its measured height, and the panel has to be able to shrink below that when the
        // script panel opens.
        const contentPanel = createPanelElement({ direction: "column", flex: true, minHeight: 0 });
        const errorText = createTextElement("", { color: "warning", preWrap: true });
        const errorPanel = createPanelElement(
            { flex: true, justify: "center", align: "center", padding: "xxl" },
            [errorText],
        );
        this.contentPanel = contentPanel;
        this.errorPanel = errorPanel;
        this.errorText = errorText;
        this.root.append(contentPanel, errorPanel);
        this.grid = AVGrid.create(contentPanel, { ...gridOptions(this.model), columns: this.model.columnsForNewGrid() });
        this.own(() => this.grid.destroy());

        if (this.model.contentHost) {
            this.model.setGrid(this.grid);
            this.subscribeToModel();
            if (!isPageAutoFocusBlocked()) this.grid.focus();
        } else {
            this.hide();
        }

        this.own(() => this.unsubscribeFromModel());
    }

    protected onUpdate(props: GridBodyViewProps): void {
        const previousModel = this.model;
        const previousHasHost = !!previousModel.contentHost;
        const modelChanged = previousModel !== props.model;
        const hasHost = !!props.model.contentHost;

        if (modelChanged) {
            this.unsubscribeFromModel();
            this.model.setGrid(null);
            this.model = props.model;
        }

        this.updateGrid();

        if (!hasHost) {
            if (previousHasHost || modelChanged || this.modelSubscription || this.queueSubscription) {
                this.unsubscribeFromModel();
                this.model.setGrid(null);
            }
            this.hide();
        } else {
            // A released subscription is what says the host was away.
            if (modelChanged || !this.modelSubscription) {
                this.model.setGrid(this.grid);
                this.subscribeToModel();
            } else {
                this.applyProjection(selectGridProjection(this.model.state.get()));
            }
        }

    }

    protected onDispose(): void {
        this.model.setGrid(null);
    }

    private subscribeToModel(): void {
        if (!this.model.contentHost || this.modelSubscription || this.queueSubscription) return;

        this.applyProjection(selectGridProjection(this.model.state.get()));
        this.modelSubscription = this.ownSubscription(this.model.state.subscribe(
            (projection) => this.applyProjection(projection),
            selectGridProjection,
        ));
        this.queueSubscription = this.ownSubscription(this.model.queue.subscribe(this.handleQueue));
    }

    private unsubscribeFromModel(): void {
        this.modelSubscription?.();
        this.modelSubscription = undefined;
        this.queueSubscription?.();
        this.queueSubscription = undefined;
    }

    private applyProjection(projection: GridProjection): void {
        // `TOneState.update` dispatches synchronously, so a throw here would abort the dispatch for
        // every later subscriber, and inside a virtualized cell it would abort the whole grid paint.
        // The grid throws on a columns/rows mismatch, so contain it and show the message
        // where the editor already shows its errors.
        try {
            this.updateGrid();
        } catch (error) {
            const message = errMessage(error, "The grid failed to render");
            this.errorText.textContent = message;
            this.setHidden(this.root, false);
            this.setHidden(this.contentPanel, true);
            this.setHidden(this.errorPanel, false);
            console.error("Grid body failed to apply its projection", error);
            return;
        }

        if (!this.model.contentHost) {
            this.hide();
            return;
        }

        if (this.errorText.textContent !== projection.error) {
            this.errorText.textContent = projection.error ?? "";
        }
        const hasError = !!projection.error;
        this.setHidden(this.root, false);
        this.setHidden(this.contentPanel, hasError);
        this.setHidden(this.errorPanel, !hasError);
    }

    private updateGrid(): void {
        const { rows, ...options } = gridOptions(this.model);
        // The same rows, given again, would be searched, filtered and sorted again, at every step while a column is resized.
        this.grid.setOptions(rows === this.grid.getRows() ? options : { ...options, rows });
    }

    private hide(): void {
        this.setHidden(this.root, true);
        this.setHidden(this.contentPanel, true);
        this.setHidden(this.errorPanel, true);
    }

    private setHidden(element: HTMLElement, hidden: boolean): void {
        if (element.hidden !== hidden) element.hidden = hidden;
    }
}

/** Visible-row label for the footer record-count. */
export function getVisibleRowsLabel(model: GridEditor): string {
    const { rowCount, displayedRowCount, unlistedColumnCount } = model.state.get();
    const visible = displayedRowCount ?? rowCount;
    const rows = visible === rowCount ? `${rowCount} rows` : `${visible} of ${rowCount} rows`;
    if (!unlistedColumnCount) return rows;
    return `${rows} · ${t("editors.gridColumnsNotShown", { count: unlistedColumnCount })}`;
}
