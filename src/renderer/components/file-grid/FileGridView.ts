import type { Column } from "@persephone-ui/av-grid";
import { AVGrid } from "../../uikit/kit-grid";
import { showGridContextMenu } from "../../api/dialogs/grid-context-menu";
import { fpBasename, fpExtname } from "../../core/utils/file-path";
import { createFileRowIconElement, subscribeFileIconElements } from "../icons/icon-elements";
import { prepareFileIcon } from "../icons/language-icon-resolver";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { FileGridItem, FileGridProps } from "./FileGrid";
import "./FileGrid.css";

const ROW_HEIGHT_COMPACT = 20;
const ROW_HEIGHT = 24;

export class FileGridView extends VanillaView<FileGridProps> {
    private grid: AVGrid<FileGridItem> | undefined;
    private lastLabel: string | undefined;
    private lastItems: FileGridItem[];

    public constructor(props: FileGridProps) {
        const root = document.createElement("div");
        root.dataset.type = "file-grid";
        super(props, root);
        this.lastLabel = props.label;
        this.lastItems = props.items;
    }

    protected onMount(): void {
        this.applyRootProps(this.props);
        const grid = AVGrid.create<FileGridItem>(this.root, {
            columns: this.columns(),
            rows: this.props.items,
            getRowKey: (row) => row.filePath,
            rowHeight: this.rowHeight(),
            onCellClick: (cell) => this.props.onClick?.(cell.row),
            onCellDoubleClick: (cell) => this.props.onDoubleClick?.(cell.row),
            onFocusChange: () => this.props.onSelectionChange?.(this.grid?.getSelection()?.rows ?? []),
            getContextMenuItems: (event) =>
                event.target === "cell" ? this.props.getContextMenuItems?.(event.selection?.rows ?? []) ?? [] : [],
            onGridContextMenu: showGridContextMenu,
            disableFiltering: true,
            fitToWidth: true,
            cellBorders: false,
        });
        this.grid = grid;
        this.own(() => grid.destroy());
        this.prepareIcons(this.props.items);
        this.own(subscribeFileIconElements(() => grid.refresh()));
    }

    protected onUpdate(props: FileGridProps): void {
        const { grid } = this;
        if (!grid) return;
        this.applyRootProps(props);
        const { label, items } = props;
        grid.setOptions({ rowHeight: this.rowHeight(), ...(items === this.lastItems ? undefined : { rows: items }) });
        if (label !== this.lastLabel) {
            grid.setColumns(grid.getColumns().map((column) => (column.key === "title" ? { ...column, name: label ?? "" } : column)));
        }
        if (items !== this.lastItems) this.prepareIcons(items);
        this.lastLabel = label;
        this.lastItems = items;
    }

    private rowHeight(): number {
        return this.props.compact ? ROW_HEIGHT_COMPACT : ROW_HEIGHT;
    }

    private applyRootProps(props: FileGridProps): void {
        if (props.name === undefined) this.root.removeAttribute("data-name");
        else this.root.dataset.name = props.name;
        if (props.compact) this.root.dataset.compact = "true";
        else this.root.removeAttribute("data-compact");
    }

    private columns(): Column<FileGridItem>[] {
        return [
            {
                key: "icon",
                name: "",
                width: 28,
                render: (cell) => createFileRowIconElement(cell.row),
                rowCompare: (a, b) => fpExtname(a.filePath).localeCompare(fpExtname(b.filePath)),
                formatValue: () => "",
            },
            { key: "title", name: this.props.label ?? "", width: "10%", dataType: "string" },
            {
                key: "status",
                name: "",
                width: 24,
                dataType: "string",
                render: (cell) => this.props.getTrailing?.(cell) ?? "",
                formatValue: (_cell, row) => row.status ?? "",
            },
        ];
    }

    private prepareIcons(items: FileGridItem[]): void {
        for (const item of items) {
            if (!item.isFolder) prepareFileIcon(fpBasename(item.filePath));
        }
    }
}
