import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "../../api/dialogs/dialogs-state";
import { registerDialogView } from "../../api/dialogs/dialog-view-registry";
import type { RepositoriesModel } from "./RepositoriesModel";
import { AddRepositoryDialogView } from "./AddRepositoryDialogView";

const dialogId = Symbol("addRepository");
export class AddRepositoryDialogModel extends TDialogModel<{ repositories: RepositoriesModel }, void> {
    constructor(repositories: RepositoriesModel) {
        super(new TComponentState({ repositories }));
    }
    closeDialog = (): void => {
        if (!this.state.get().repositories.state.get().busy) void this.close(undefined);
    };
    submit = async (): Promise<boolean> => {
        const added = await this.state.get().repositories.add();
        if (added) this.closeDialog();
        return added;
    };
}
registerDialogView(dialogId, AddRepositoryDialogView);
export function showAddRepositoryDialog(repositories: RepositoriesModel): Promise<void> {
    return showDialog({
        viewId: dialogId,
        model: new AddRepositoryDialogModel(repositories),
    });
}
