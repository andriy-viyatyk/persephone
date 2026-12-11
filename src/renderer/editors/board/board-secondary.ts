import { BOARD_SECONDARY_PREFIX } from "../../../shared/board/board-ids";

// A board's declared secondary views map to `board-secondary:<viewId>`
// (`BOARD_SECONDARY_PREFIX`, `boardSecondaryPanelId` in shared/board/board-ids);
// the sidebar composite key is `<editorId>::board-secondary:<viewId>`.

/** True iff `panelId` belongs to the board-secondary family. */
export function isBoardSecondaryPanelId(panelId: string): boolean {
    return panelId.startsWith(BOARD_SECONDARY_PREFIX);
}

/** Extract the view id from a `board-secondary:<viewId>` panel id, or null. */
export function parseBoardSecondaryPanelId(panelId: string): string | null {
    return isBoardSecondaryPanelId(panelId)
        ? panelId.slice(BOARD_SECONDARY_PREFIX.length)
        : null;
}
