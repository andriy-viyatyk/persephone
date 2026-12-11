import { BOARD_CDP_TAB } from "../../ipc/api-types";

/** The board editor instance (`BoardEditorModel.id`). Survives reload and page move; the owner scope of jobs and resumable channels. */
export type BoardOwnerId = string;
/** One `BoardFrameSession` (`board_<random>`): one frame, one port per load. The connection scope; also the `v=` of the frame URL. */
export type BoardFrameSessionId = string;
/** A page (tab) id, `PageModel.id`. Never an editor id. */
export type PageId = string;
/** `main`, or `board-secondary:<viewId>`. */
export type BoardFrameTab = string;
/** The CDP target key. Agent-visible: `<ownerId>/<tab>`. */
export type BoardFrameKey = string;

export const BOARD_SECONDARY_PREFIX = "board-secondary:";

/** Build the sidebar panel id / frame tab for a board secondary view id. */
export function boardSecondaryPanelId(viewId: string): BoardFrameTab {
    return BOARD_SECONDARY_PREFIX + viewId;
}

/** The frame tab of a board view id (`main` for the main view). One rule for the session, the AI-vision channel and dialog routing. */
export function boardTabOfView(view: string): BoardFrameTab {
    return view === "main" ? BOARD_CDP_TAB : boardSecondaryPanelId(view);
}

/** The only constructor of a board frame key. */
export function boardFrameKey(ownerId: BoardOwnerId, tab: BoardFrameTab): BoardFrameKey {
    return `${ownerId}/${tab}`;
}
