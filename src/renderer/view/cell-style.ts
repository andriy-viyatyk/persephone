import { applyCellStyle as placeCell, type CellStyle } from "@persephone-ui/render-grid";

/** Puts a cell where RenderGrid wants it, and writes its coordinates on it. */
export function applyCellStyle(
    element: HTMLElement,
    style: CellStyle,
    row?: number,
    col?: number,
    columnCount?: number,
): void {
    placeCell(element, style);
    if (element.style.display !== style.display) element.style.display = style.display; // the engine leaves it to its user
    if (row === undefined) element.removeAttribute("data-row");
    else element.setAttribute("data-row", String(row));
    if (col === undefined || columnCount === undefined || columnCount <= 1) {
        element.removeAttribute("data-col");
    } else {
        element.setAttribute("data-col", String(col));
    }
}
