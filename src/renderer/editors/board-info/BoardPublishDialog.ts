import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "../../api/dialogs/dialogs-state";
import { registerDialogView } from "../../api/dialogs/dialog-view-registry";
import { BoardPublishModel, type BoardPublishAction } from "./BoardPublishModel";
import { BoardPublishDialogView } from "./components/BoardPublishDialogView";

export const boardPublishDialogId = Symbol("boardPublishDialog");

export class BoardPublishDialogModel extends TDialogModel<{ publisher: BoardPublishModel }, void> {
    constructor(publisher: BoardPublishModel) { super(new TComponentState({ publisher })); }
    closeDialog = (): void => { void this.close(undefined); };
}

registerDialogView(boardPublishDialogId, BoardPublishDialogView);

export async function showBoardPublishDialog(publisher: BoardPublishModel, action: BoardPublishAction): Promise<void> {
    if (!publisher.beginDialog()) return;
    const model = new BoardPublishDialogModel(publisher);
    model.onClose = () => publisher.endDialog();
    const result = showDialog({ viewId: boardPublishDialogId, model });
    void publisher.open(action);
    await result;
}
