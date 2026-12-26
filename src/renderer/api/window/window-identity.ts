import { readBrowserSessionId } from "../../../shared/browser-session/session-window-arguments";

const BOARD_ROOT_ARGUMENT = "--persephone-board-root=";
const boardArgument = process.argv.find((argument) => argument.startsWith(BOARD_ROOT_ARGUMENT));
const boardRoot = boardArgument ? decodeURIComponent(boardArgument.slice(BOARD_ROOT_ARGUMENT.length)) : undefined;
const browserSessionId = readBrowserSessionId(process.argv);

/** What kind of window this is, fixed by its launch arguments. */
export const windowIdentity = {
    boardRoot,
    browserSessionId,
    isBoardMode: boardRoot !== undefined,
    isSessionMode: browserSessionId !== undefined,
    /** Windows whose pages are not the user's persisted tab set (board and browser-session windows). */
    isEphemeral: boardRoot !== undefined || browserSessionId !== undefined,
} as const;
