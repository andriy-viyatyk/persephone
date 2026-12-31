import { t } from "../../../../shared/i18n/t";
import type { Column } from "@persephone-ui/av-grid";
import { AVGrid, type AVGridOptions } from "../../../controls/kit-grid";
import { createPanelElement } from "../../../controls/panel-style";
import { createTextElement } from "../../../controls/text-style";
import { IconButtonView } from "../../../controls/IconButtonView";
import { VanillaView } from "../../../view/vanilla-view";
import { app } from "../../../api/app";
import { showGridContextMenu } from "../../../api/dialogs/grid-context-menu";
import { guard } from "../../../core/utils/guard";
import { getGridDataWithColumns, getRowKey, registerRows, unlistedColumnCount } from "../../grid/utils/grid-utils";
import type { GridColumn } from "../../grid/utils/grid-utils";
import type { GridOutputEntry } from "../logTypes";
import type { LogViewEditor } from "../LogViewEditor";
import { DIALOG_CONTENT_MAX_HEIGHT } from "../logConstants";
import { DialogHeaderView } from "./DialogHeader";

interface SavedColumn { key: string | number; width?: number; }
export interface GridOutputViewProps { entry: GridOutputEntry; model: LogViewEditor; }

function normalizeColumns(columns?: (string | GridColumn)[]): GridColumn[] | undefined {
    if (!columns || columns.length === 0) return undefined;
    return columns.map((column) => typeof column === "string" ? { key: column } : column);
}

function mergeColumnsWithSaved(detected: Column[], saved?: SavedColumn[]): Column[] {
    if (!saved?.length) return detected;
    const savedMap = new Map(saved.map((column) => [String(column.key), column]));
    const result: Column[] = [];
    for (const savedColumn of saved) {
        const detectedColumn = detected.find((column) => String(column.key) === String(savedColumn.key));
        if (detectedColumn) result.push({ ...detectedColumn, width: savedColumn.width ?? detectedColumn.width });
    }
    return [...result, ...detected.filter((column) => !savedMap.has(String(column.key)))];
}

export class GridOutputView extends VanillaView<GridOutputViewProps> {
    private readonly header: DialogHeaderView;
    private readonly gridHost = createPanelElement({ direction: "column", minWidth: 0 });
    private grid: AVGrid | undefined;
    private readonly action: IconButtonView;
    private readonly unlisted = createTextElement("", { size: "sm", color: "light" });
    private readonly panel = createPanelElement({ name: "log-grid-output", direction: "column", position: "relative", border: true, rounded: "md", overflow: "hidden", width: "fit-content", maxWidth: "100%", revealChildrenOnHover: true });
    private columns: Column[] = [];
    /** The entry's columns and the field names that `columns` was built from. */
    private signature = "";
    private unlistedCount = 0;
    private persistTimer: ReturnType<typeof setTimeout> | undefined;
    private pendingColumns: Column[] | undefined;
    private pendingEntryId: string | undefined;
    private currentEntryId: string;

    public constructor(props: GridOutputViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.currentEntryId = props.entry.id;
        this.header = new DialogHeaderView({ title: props.entry.title });
        this.action = new IconButtonView({ name: "log-grid-open-in-editor", hideUntilParentHover: true, size: "small", icon: "open-link", title: t("logView.openInGridEditor"), onClick: this.handleOpenInGrid });
        const actions = createPanelElement({ name: "log-grid-hover-actions", position: "absolute", top: 4, right: 4, zIndex: 1 });
        actions.append(this.action.root);
        this.unlisted.dataset.name = "log-grid-unlisted";
        this.unlisted.style.padding = "2px 8px";
        this.panel.append(this.header.root, this.gridHost, this.unlisted, actions);
        this.child(this.header);
        this.child(this.action);
    }

    protected onMount(): void {
        this.header.mount();
        this.action.mount();
        this.root.append(this.panel);
        const grid = AVGrid.create(this.gridHost, this.gridOptions(this.syncColumns(this.props)));
        this.grid = grid;
        this.own(() => grid.destroy());
    }

    protected onUpdate(props: GridOutputViewProps): void {
        if (props.entry.id !== this.currentEntryId) {
            this.flushColumns();
            this.currentEntryId = props.entry.id;
            this.signature = "";
        }
        this.header.update({ title: props.entry.title });
        const source = this.syncColumns(props);
        this.grid?.setOptions(this.gridOptions(source));
    }

    protected onDispose(): void {
        if (this.persistTimer !== undefined) clearTimeout(this.persistTimer);
        this.persistTimer = undefined;
        this.flushColumns();
    }

    /** Rebuild the columns when the entry's columns or fields changed. Returns the rows to show. */
    private syncColumns(props: GridOutputViewProps): unknown[] {
        const data = props.entry.data as unknown;
        const all: unknown[] = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
        // Row keys are the row indices, also for rows that a script added.
        registerRows(all);
        // The grid cannot draw a row that is not an object; keep the same array when all are.
        const isObjectRow = (row: unknown) => !!row && typeof row === "object";
        const source = all.every(isObjectRow) ? all : all.filter(isObjectRow);

        const fields = new Set<string>();
        for (const row of source) for (const key of Object.keys(row as object)) fields.add(key);
        const signature = JSON.stringify([props.entry.columns ?? null, [...fields].sort()]);
        if (signature !== this.signature) {
            this.signature = signature;
            this.flushColumns();
            const built = getGridDataWithColumns(data, normalizeColumns(props.entry.columns));
            // With `columns` in the entry the user chose them; nothing is missing.
            this.unlistedCount = props.entry.columns?.length ? 0 : unlistedColumnCount(built.rows);
            this.columns = mergeColumnsWithSaved(built.columns, props.model.getItemState(props.entry.id).columns as SavedColumn[] | undefined);
        }
        return source;
    }

    private gridOptions(rows: unknown[]): AVGridOptions {
        const count = this.unlistedCount;
        this.unlisted.textContent = count ? t("editors.gridColumnsNotShown", { count }) : "";
        this.unlisted.hidden = !count;
        return {
            columns: this.columns,
            rows,
            getRowKey,
            onColumnsChange: this.handleColumnsChange,
            growToHeight: `${DIALOG_CONTENT_MAX_HEIGHT}px`,
            growToWidth: "100%",
            disableFiltering: true,
            onGridContextMenu: showGridContextMenu,
        };
    }

    private readonly handleColumnsChange = (columns: Column[], source: "user" | "api"): void => {
        // "api" is the echo of our own columns.
        if (source !== "user") return;
        this.columns = columns;
        this.pendingColumns = columns;
        this.pendingEntryId = this.props.entry.id;
        if (this.persistTimer !== undefined) clearTimeout(this.persistTimer);
        this.persistTimer = setTimeout(() => { this.persistTimer = undefined; this.flushColumns(); }, 150);
    };

    private flushColumns(): void {
        if (!this.pendingColumns || !this.pendingEntryId) return;
        this.props.model.setItemState(this.pendingEntryId, { columns: this.pendingColumns.map((column) => ({ key: column.key, width: column.width })) });
        this.pendingColumns = undefined;
        this.pendingEntryId = undefined;
    }

    private readonly handleOpenInGrid = (): void => {
        const title = typeof this.props.entry.title === "string" ? this.props.entry.title : "Grid Data";
        void guard("Failed to open Grid editor", () => app.capabilities.invoke("content.view", {
            representation: "grid",
            content: JSON.stringify(this.props.entry.data, null, 2),
            language: "json",
            title,
        }));
    };
}
