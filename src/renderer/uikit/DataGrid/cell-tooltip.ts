import { addLayer, removeLayer, setTooltip, type Layer } from "@persephone-ui/core";
import { columnDisplayValue, formatDisplayValue, Popover } from "av-grid";
import { formatNumber } from "../../core/utils/format";
import type { Column, DataGridInstance } from "./types";

/** Longer than this and a tooltip stops being a peek. A cell can hold a whole file. */
const MAX_TEXT = 2000;

/** Sub-pixel text advance and DPR snapping move the measurement by fractions of a pixel. */
const CLIP_TOLERANCE = 1;

/** The value a cell shows, as text: the rules of the cell's own `displayText`. */
function displayText<R>(column: Column<R>, row: R): string {
    const value = columnDisplayValue(column, row);
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (value instanceof Date) return formatDisplayValue(value);
    return String(value);
}

function truncate(text: string): string {
    if (text.length <= MAX_TEXT) return text;
    return `${text.slice(0, MAX_TEXT)}… +${formatNumber(text.length - MAX_TEXT)} more characters`;
}

/** `DataGrid.css` bounds its size by the `data-type`. */
function contentElement(text: string): HTMLElement {
    const element = document.createElement("div");
    element.dataset.type = "grid-cell-tooltip";
    element.textContent = truncate(text);
    return element;
}

/** What the cell holds, when its text is cut off. */
function clippedText(cell: HTMLElement, grid: DataGridInstance | undefined): string | undefined {
    // Only text cells have the wrapper: not a boolean, an open editor, or what a column's `render` made. Clipping is
    // measured on it, because in a cell that is aligned to the right the overflow lies at the start and isn't counted.
    const inner = cell.querySelector<HTMLElement>(".avg-cell-text");
    if (!inner || inner.scrollWidth <= inner.clientWidth + CLIP_TOLERANCE) return undefined;
    if (!grid || grid.isDestroyed() || grid.isEditing()) return undefined;
    // `data-row` counts the rows that are shown, after filtering and sorting. The column comes from its key, because
    // `data-col` leaves the hidden ones out and `getColumns()` doesn't.
    const row = grid.getVisibleRows()[Number(cell.dataset.row)];
    const column = grid.getColumns().find(({ key }) => String(key) === cell.dataset.columnKey);
    if (row === undefined || !column) return undefined;
    return displayText(column, row) || undefined;
}

/**
 * Hover a clipped cell of the grid in `root`, read its full value. The returned function ends it.
 *
 * Cells are used again for other rows, so the text is asked for when the tooltip comes. A cell gets its tooltip when the
 * mouse first reaches it, in the capture phase of the window: before the kit looks what is under the mouse.
 */
export function startCellTooltips(root: HTMLElement, getGrid: () => DataGridInstance | undefined): () => void {
    showPopoversOnTop();
    const cells = new WeakSet<HTMLElement>();
    const onPointerOver = ({ target }: PointerEvent): void => {
        if (!(target instanceof Element) || !root.contains(target)) return;
        const cell = target.closest<HTMLElement>('[data-type="data-cell"]');
        if (!cell || cells.has(cell)) return;
        cells.add(cell);
        setTooltip(cell, () => {
            const text = clippedText(cell, getGrid());
            return text === undefined ? undefined : contentElement(text);
        });
    };
    window.addEventListener("pointerover", onPointerOver, true);
    return () => window.removeEventListener("pointerover", onPointerOver, true);
}

let isOnTop = false;

/**
 * The popovers of av-grid lie above the page by z-index. A grid in a popover of the kit would have them behind it, so
 * they go into the top layer of the browser, and are a layer of the kit: a press on them closes nothing below.
 */
function showPopoversOnTop(): void {
    if (isOnTop) return;
    isOnTop = true;
    const layers = new Map<HTMLElement, Layer>();
    Popover.onOpenChange((root, open) => {
        if (open) {
            const layer: Layer = {
                root,
                holds: (target) => root.contains(target),
                closeByPress: () => undefined, // av-grid does it itself, also for Escape
                close: () => undefined,
            };
            layers.set(root, layer);
            addLayer(layer);
            root.popover = "manual";
            if (root.isConnected) root.showPopover();
        } else {
            const layer = layers.get(root);
            layers.delete(root);
            if (layer) removeLayer(layer);
        }
    });
}
