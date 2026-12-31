/** Native implementation of the reusable Git Tree. */
import type { CellContext, CellRenderer, Column, GridContextMenuEvent } from "@persephone-ui/av-grid";
import { defaultColumnWidth } from "@persephone-ui/render-grid";
import { AVGrid, type AVGridOptions } from "../../uikit/kit-grid";
import type { MenuItem } from "../../core/events/context-menu";
import { showGridContextMenu } from "../../api/dialogs/grid-context-menu";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { TAG_COLORS } from "../../theme/palette-colors";
import { REF_COLOR } from "./git-ref-color";
import { dateText } from "./git-date";
import type { GitTreeModel, GitTreeState } from "./GitTreeModel";
import {
    GIT_TREE_ROW_HEIGHT,
    graphWidth,
    makeBranchTreeCell,
} from "./branch-tree-cell";
import { createLoadMoreFooter, type LoadMoreFooter } from "./load-more-footer";
import { SIDE_SELECT_KEY, handleSideSelectClick, makeSideSelectCell } from "./side-select-cell";
import {
    maxColumnCount,
    toCommitRows,
    type GitCommitRow,
} from "./swimlane-layout";
import "./GitTree.css";
import { t } from "../../../shared/i18n/t";

export interface GitTreeSideSelect {
    /** Changes whenever the diff's from/to changes — the trigger for repainting the L/R column. */
    selectionKey: string;
    /** Render the L (from) toggle for this row (false for the Unstaged row). */
    showLeft: (row: GitCommitRow) => boolean;
    /** This row holds the diff's `from` (left). */
    isLeftActive: (row: GitCommitRow) => boolean;
    /** This row holds the diff's `to` (right). */
    isRightActive: (row: GitCommitRow) => boolean;
    onPickLeft: (row: GitCommitRow) => void;
    onPickRight: (row: GitCommitRow) => void;
}

export type GitColumnLayout = { key: string; width: number | `${number}%` }[];

export interface GitTreeProps {
    /** Optional debug label forwarded to the underlying grid. */
    name?: string;
    /** Data + load/pagination model, owned by the editor. */
    model: GitTreeModel;
    /** Currently selected commit hash (highlights the row). */
    selectedHash?: string;
    /** Fired when a row is clicked. */
    onSelectCommit?: (hash: string) => void;
    /** Compact layout for file-scoped history views. */
    compact?: boolean;
    /** Git Diff "File History" L/R side-select column. */
    sideSelect?: GitTreeSideSelect;
    /** Synthetic rows prepended before the commit history. Memoize at the caller. */
    leadingRows?: GitCommitRow[];
    /** Owner-persisted column layout, applied once at mount. */
    initialColumnLayout?: GitColumnLayout;
    /** Called after user column resize/reorder. */
    onColumnLayoutChange?: (layout: GitColumnLayout) => void;
    /** Per-selection context menu for commit rows. */
    getContextMenuItems?: (rows: GitCommitRow[]) => MenuItem[];
}

const LANE_COLORS = TAG_COLORS.map((c) => c.hex);
const RESIZE_EMIT_DELAY = 150;
const getRowKey = (row: GitCommitRow) => row.hash;

const renderSubject = (cell: CellContext<GitCommitRow>): string => {
    const row = cell.row;
    if (!row) return "";
    if (row.recordType !== "commit") {
        return `<span class="git-special-subject pk-grid-cell-text">${cell.highlight(row.subject)}</span>`;
    }
    let chips = "";
    for (const ref of row.refs) {
        chips +=
            `<span class="git-ref-badge" style="color:${REF_COLOR[ref.kind]}">` +
            `${cell.highlight(ref.name)}</span>`;
    }
    return `${chips}<span class="pk-grid-cell-text">${cell.highlight(row.subject)}</span>`;
};

const renderHash = (cell: CellContext<GitCommitRow>): string => {
    const row = cell.row;
    if (!row) return "";
    const isHead = row.recordType === "commit" && row.refs.some((ref) => ref.kind === "head");
    const style = isHead ? ` style="color:${REF_COLOR.head}"` : "";
    return `<span class="pk-grid-cell-text"${style}>${cell.highlight(row.shortHash)}</span>`;
};

function buildColumns(
    maxColumns: number,
    compact: boolean,
    sideSelectCell?: CellRenderer<GitCommitRow>,
): Column<GitCommitRow>[] {
    const subject: Column<GitCommitRow> = {
        key: "subject",
        name: t("menus.commentColumn"),
        width: compact ? 240 : 360,
        resizable: true,
        render: renderSubject,
    };
    const hash: Column<GitCommitRow> = {
        key: "shortHash",
        name: t("menus.commitColumn"),
        width: 80,
        resizable: true,
        render: renderHash,
    };
    const date: Column<GitCommitRow> = {
        key: "authorDate",
        name: t("menus.dateColumn"),
        width: compact ? 108 : 160,
        resizable: true,
        formatValue: (_c, row) => dateText(row.authorDate),
    };
    if (compact) {
        const columns: Column<GitCommitRow>[] = [date, subject, hash];
        if (sideSelectCell) {
            columns.unshift({
                key: SIDE_SELECT_KEY,
                name: "",
                width: 56,
                isStatusColumn: true,
                render: sideSelectCell,
                formatValue: () => "",
            });
        }
        return columns;
    }
    return [
        {
            key: "graph",
            name: "",
            width: graphWidth(maxColumns),
            resizable: true,
            render: makeBranchTreeCell(maxColumns),
            formatValue: () => "",
        },
        subject,
        { key: "authorName", name: t("menus.authorColumn"), width: 140, resizable: true },
        date,
        hash,
    ];
}

function applyLayout(
    columns: Column<GitCommitRow>[],
    layout: GitColumnLayout | undefined,
): Column<GitCommitRow>[] {
    if (!layout?.length) return columns;
    const widthByKey = new Map(layout.map((item) => [item.key, item.width]));
    const orderByKey = new Map(layout.map((item, index) => [item.key, index]));
    const withWidth = columns.map((column) =>
        widthByKey.has(String(column.key))
            ? { ...column, width: widthByKey.get(String(column.key)) }
            : column,
    );
    const ordered = withWidth
        .map((column, index) => ({
            column,
            rank: orderByKey.has(String(column.key))
                ? orderByKey.get(String(column.key))!
                : layout.length + index,
        }))
        .sort((a, b) => a.rank - b.rank)
        .map(({ column }) => column);
    return [
        ...ordered.filter((column) => column.isStatusColumn),
        ...ordered.filter((column) => !column.isStatusColumn),
    ];
}

function refitGraphColumn(
    columns: Column<GitCommitRow>[],
    maxColumns: number,
): Column<GitCommitRow>[] {
    const index = columns.findIndex((column) => column.key === "graph");
    if (index < 0) return columns;
    const next = columns.slice();
    next[index] = {
        ...next[index],
        width: graphWidth(maxColumns),
        render: makeBranchTreeCell(maxColumns),
    };
    return next;
}

/** The rows are made again only when the commits or the leading rows change: new rows would repaint all of the grid. */
export class GitTreeView extends VanillaView<GitTreeProps> {
    private readonly footer: LoadMoreFooter;
    private readonly sideSelectRef: { current: GitTreeSideSelect | undefined };
    private emitTimer: number | undefined;
    private grid: AVGrid<GitCommitRow> | undefined;
    private structureKey: string;
    private maxColumns = 0;
    private selectedHash: string | undefined;
    /** What was applied last. `this.props` has the new values already when `onUpdate` runs. */
    private sideSelectKey: string | undefined;
    private lastCommits: readonly unknown[] | undefined;
    private lastLeadingRows: GitCommitRow[] | undefined;
    private rows: GitCommitRow[] = [];
    private readonly boundModel: GitTreeProps["model"];

    constructor(props: GitTreeProps) {
        const root = document.createElement("div");
        root.dataset.type = "git-tree";
        super(props, root);
        this.boundModel = props.model;
        this.sideSelectRef = { current: props.sideSelect };
        this.structureKey = structureKeyOf(props);
        this.selectedHash = props.selectedHash;
        this.sideSelectKey = props.sideSelect?.selectionKey;
        this.footer = createLoadMoreFooter({
            onLoadMore: () => void this.props.model.loadMore(),
            onLoadAll: () => void this.props.model.loadAll(),
        });
        this.own(() => this.footer.dispose());
        this.own(() => {
            if (this.emitTimer !== undefined) window.clearTimeout(this.emitTimer);
        });
    }

    protected onMount(): void {
        const { model, name, selectedHash, initialColumnLayout } = this.props;
        this.projectRows(model.state.get().commits);
        this.maxColumns = maxColumnCount(this.rows);
        const grid = AVGrid.create<GitCommitRow>(this.root, {
            name,
            columns: applyLayout(this.buildColumns(), initialColumnLayout),
            rows: this.rows,
            getRowKey,
            rowHeight: GIT_TREE_ROW_HEIGHT,
            disableSorting: true,
            disableFiltering: true,
            selected: selectedHash ? [selectedHash] : undefined,
            onCellClick: this.onCellClick,
            onColumnResize: this.onColumnResize,
            onColumnsReorder: this.emitLayout,
            onGridContextMenu: showGridContextMenu,
            getContextMenuItems: this.getContextMenuItems,
        });
        this.grid = grid;
        this.own(() => grid.destroy());
        model.setGrid(grid);
        this.bind(
            model.state,
            (state) => ({ commits: state.commits, loadingMore: state.loadingMore, hasMore: state.hasMore }),
            (state) => this.applyState(state),
        );
    }

    protected onUpdate(props: GitTreeProps): void {
        if (props.model !== this.boundModel) {
            throw new Error("GitTreeView model identity cannot change while the view is mounted.");
        }
        const { grid } = this;
        if (!grid) return;
        this.sideSelectRef.current = props.sideSelect;
        const structureKey = structureKeyOf(props);
        if (structureKey !== this.structureKey) {
            this.structureKey = structureKey;
            grid.setColumns(this.buildColumns());
        }
        this.applyState(props.model.state.get());
        if (props.selectedHash !== this.selectedHash) {
            this.selectedHash = props.selectedHash;
            grid.setSelected(props.selectedHash ? [props.selectedHash] : []);
        }
        const sideSelectKey = props.sideSelect?.selectionKey;
        if (sideSelectKey !== this.sideSelectKey) {
            this.sideSelectKey = sideSelectKey;
            grid.refresh();
        }
    }

    protected onDispose(): void {
        this.props.model.setGrid(undefined);
    }

    private applyState({ commits, loadingMore, hasMore }: Pick<GitTreeState, "commits" | "loadingMore" | "hasMore">): void {
        const { grid } = this;
        if (!grid) return;
        const options: Partial<AVGridOptions<GitCommitRow>> = {
            extraElement: hasMore ? this.footer.element : null,
            whiteSpaceY: hasMore ? GIT_TREE_ROW_HEIGHT : undefined,
        };
        if (this.projectRows(commits)) {
            options.rows = this.rows;
            const maxColumns = maxColumnCount(this.rows);
            if (maxColumns !== this.maxColumns && !this.props.compact) {
                // From the live grid, so the user's widths and order stay.
                options.columns = refitGraphColumn(grid.getColumns(), maxColumns);
            }
            this.maxColumns = maxColumns;
        }
        this.footer.setLoading(loadingMore);
        grid.setOptions(options);
    }

    /** Whether there are new rows. */
    private projectRows(commits: GitTreeState["commits"]): boolean {
        const { leadingRows } = this.props;
        if (commits === this.lastCommits && leadingRows === this.lastLeadingRows) return false;
        this.lastCommits = commits;
        this.lastLeadingRows = leadingRows;
        this.rows = [...(leadingRows ?? []), ...toCommitRows(commits, LANE_COLORS)];
        return true;
    }

    private buildColumns(): Column<GitCommitRow>[] {
        const { compact = false, sideSelect } = this.props;
        return buildColumns(this.maxColumns, compact, sideSelect && makeSideSelectCell(this.sideSelectRef));
    }

    private readonly onCellClick = (cell: CellContext<GitCommitRow>, event: MouseEvent): void => {
        if (String(cell.column.key) === SIDE_SELECT_KEY) {
            handleSideSelectClick(event.target, cell.row, this.sideSelectRef.current);
            return;
        }
        this.props.onSelectCommit?.(cell.row.hash);
    };

    private readonly getContextMenuItems = (event: GridContextMenuEvent<GitCommitRow>): MenuItem[] =>
        event.target === "cell" ? this.props.getContextMenuItems?.(event.selection?.rows ?? []) ?? [] : [];

    private readonly onColumnResize = (): void => {
        if (this.emitTimer !== undefined) window.clearTimeout(this.emitTimer);
        this.emitTimer = window.setTimeout(() => {
            this.emitTimer = undefined;
            this.emitLayout();
        }, RESIZE_EMIT_DELAY);
    };

    private readonly emitLayout = (): void => {
        if (!this.grid || !this.props.onColumnLayoutChange) return;
        this.props.onColumnLayoutChange(
            this.grid.getColumns().map((column) => ({
                key: String(column.key),
                width: column.width ?? defaultColumnWidth,
            })),
        );
    };
}

const structureKeyOf = ({ compact = false, sideSelect }: GitTreeProps): string => `${compact}|${Boolean(sideSelect)}`;
