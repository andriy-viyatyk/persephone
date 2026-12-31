/**
 * The cell with the two toggles **L** (the diff's `from`) and **R** (its `to`) in the "Revisions" panel of Git Diff. The row
 * "Unstaged" has only R, with an empty place where L would be.
 *
 * Spans without listeners, and not buttons: the grid uses a cell again for other rows, so it finds what was clicked from the
 * root (`data-side`), and a button would take the keyboard from the grid.
 */
import type { CellRenderer } from "@persephone-ui/av-grid";
import type { GitTreeSideSelect } from "./GitTreeView";
import type { GitCommitRow } from "./swimlane-layout";

/** The side-select column's key. Not a row field — the column is `isStatusColumn` with a `render`. */
export const SIDE_SELECT_KEY = "--side-select--";

const RIGHT_TOGGLE_TITLE = "Compare on the right (to)";
const LEFT_TOGGLE_TITLE = "Compare on the left (from)";

/**
 * Build the L/R renderer, reading the live `sideSelect` through a ref.
 *
 * The ref is what lets a `from`/`to` change repaint the glyphs without rebuilding the columns
 * (which would reset the user's dragged widths). The owning component forces the repaint with
 * `grid.refresh()` when `selectionKey` changes.
 */
export function makeSideSelectCell(
    ref: { current: GitTreeSideSelect | undefined },
): CellRenderer<GitCommitRow> {
    return (cell) => {
        const row = cell.row;
        const sel = ref.current;
        if (!row || !sel) return "";

        // `data-active` is present or absent, never `="false"`, and the attribute order is kept stable.
        const left = sel.showLeft(row)
            ? `<span class="git-side-toggle" data-side="left" role="button" ` +
              `title="${LEFT_TOGGLE_TITLE}"${sel.isLeftActive(row) ? ` data-active="true"` : ""}>L</span>`
            : `<span class="git-side-spacer"></span>`;
        const right =
            `<span class="git-side-toggle" data-side="right" role="button" ` +
            `title="${RIGHT_TOGGLE_TITLE}"${sel.isRightActive(row) ? ` data-active="true"` : ""}>R</span>`;

        return `<span class="git-side-select">${left}${right}</span>`;
    };
}

/**
 * Resolve a click inside the L/R cell. Returns whether a toggle handled it.
 *
 * Called from `onCellClick` once the column key matches. Note the soft-failure property: if the
 * span were ever replaced between the press and the click, the browser retargets to the surviving
 * `.pk-grid-data-cell`, so the caller's row-click suppression still holds and only the L-vs-R decision
 * is lost — this can never fire the wrong side.
 */
export function handleSideSelectClick(
    target: EventTarget | null,
    row: GitCommitRow,
    sideSelect: GitTreeSideSelect | undefined,
): boolean {
    if (!sideSelect || !(target instanceof Element)) return false;
    const toggle = target.closest("[data-side]");
    if (!toggle) return false;

    if (toggle.getAttribute("data-side") === "left") sideSelect.onPickLeft(row);
    else sideSelect.onPickRight(row);
    return true;
}
