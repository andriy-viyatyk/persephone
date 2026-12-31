/**
 * SVG commit-graph cell for the Git Tree component .
 *
 * A dumb painter of one row's swimlane slice (computed by `swimlane-layout.ts`). A
 * `render` hook supplies cell *content* inside the library's own pooled `.pk-grid-data-cell`, so
 * the absolute box, the forwarded `className`, the background, the borders, and `overflow: hidden`
 * belong to the cell, and the hover and selection tints land on this cell exactly as they land on a
 * text cell.
 *
 * The SVG is drawn at a constant width (independent of the cell box) and clipped by the cell:
 * shrinking the column slides the clip edge, never rescales the graph. The
 * two declarations that make that true live in `GitTree.css`.
 */
import type { CellRenderer } from "@persephone-ui/av-grid";
import type { GitCommitRow } from "./swimlane-layout";

export const GIT_TREE_ROW_HEIGHT = 24;
export const LANE_WIDTH = 12;
export const LANE_PAD = 6;
const NODE_R = 4;

const MID = GIT_TREE_ROW_HEIGHT / 2;
const TOP = 0;
const BOTTOM = GIT_TREE_ROW_HEIGHT;

const laneX = (col: number) => col * LANE_WIDTH + LANE_WIDTH / 2;

/** Graph-column pixel width for a given max lane count. */
export function graphWidth(maxColumns: number): number {
    return Math.max(1, maxColumns) * LANE_WIDTH + LANE_PAD;
}

/** Smooth connector between two points; a straight line when the column is unchanged. */
function edgePath(x1: number, y1: number, x2: number, y2: number): string {
    if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`;
    const ym = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${ym}, ${x2} ${ym}, ${x2} ${y2}`;
}

/**
 * Build the swimlane renderer for a fixed `maxColumns` (the constant graph width across all rows).
 *
 * ## The markup's formatting is a performance contract, not a style choice
 *
 * The grid paints a cell again when its row or column has changed, also when only the mouse is over the row. It leaves a cell
 * alone whose string is the same as before, so the string has to depend on nothing but the row. An element would be put in
 * anew each time.
 */
export function makeBranchTreeCell(maxColumns: number): CellRenderer<GitCommitRow> {
    const width = graphWidth(maxColumns);
    // Depends only on `maxColumns`, so it is built once per column rather than once per cell.
    const open =
        `<svg width="${width}" height="${GIT_TREE_ROW_HEIGHT}" ` +
        `viewBox="0 0 ${width} ${GIT_TREE_ROW_HEIGHT}">`;

    return (cell) => {
        const row = cell.row;
        if (!row) return "";
        const { node, edges } = row;

        let out = open;
        for (const edge of edges) {
            const x1 = edge.fromColumn === -1 ? laneX(node.column) : laneX(edge.fromColumn);
            const y1 = edge.fromColumn === -1 ? MID : TOP;
            const x2 = edge.toColumn === -1 ? laneX(node.column) : laneX(edge.toColumn);
            const y2 = edge.toColumn === -1 ? MID : BOTTOM;
            out +=
                `<path d="${edgePath(x1, y1, x2, y2)}" fill="none" ` +
                `stroke="${edge.color}" stroke-width="1.5"></path>`;
        }
        // `fill` is a plain presentation attribute because the lane colours are literal palette hex
        // from `swimlane-layout.ts`. The ring's `stroke` is not here at all: it has to be
        // `var(--pk-grid-cell-bg)`, and `var()` is invalid in a presentation attribute — so it comes
        // from the `.git-graph-node` rule in `GitTree.css`.
        out +=
            `<circle class="git-graph-node" cx="${laneX(node.column)}" cy="${MID}" ` +
            `r="${NODE_R}" fill="${node.color}" stroke-width="1"></circle>`;
        return `${out}</svg>`;
    };
}
