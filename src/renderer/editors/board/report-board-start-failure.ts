import { api } from "../../../ipc/renderer/api";
import { ui } from "../../api/ui";
import { editorRaiser } from "../../api/dialogs/agent-visibility";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import type { BoardEditorModel } from "./BoardEditorModel";

/** A board whose start throws would leave a blank page: say so, and keep the reason in the board log. */
export function reportBoardStartFailure(model: BoardEditorModel, boardRoot: string, error: unknown): void {
    const reason = errMessage(error);
    void api.appendBoardLog(boardRoot, "error", `The board could not be started: ${reason}`).catch((): void => undefined);
    void ui.notify(t("board.startFailed", { error: reason }), "error", undefined, editorRaiser(model));
}
