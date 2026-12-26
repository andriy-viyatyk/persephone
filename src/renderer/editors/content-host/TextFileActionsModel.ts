import { t } from "../../../shared/i18n/t";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";

import type { TextFileModel } from "./TextFileModel";

export class TextFileActionsModel {
    constructor(private model: TextFileModel) {}

    openSearchInNavPanel = () => {
        const { filePath } = this.model.state.get();
        const page = this.model.page;
        if (!page?.hasSidebar && !filePath) return;

        const navModel = page?.ensureSecondaryViewsModel();
        if (navModel && !navModel.state.get().open) {
            page?.setSecondaryViewsState({ open: true });
        }
    };

    confirmRelease = async (): Promise<boolean> => {
        // Asks again while text that arrived during a save is still unsaved.
        for (;;) {
            const pull = this.model.remoteEdits.pull();
            if (pull) await pull;
            if (this.model.skipSave) {
                return true;
            }

            const { modified, title, temp } = this.model.state.get();
            if (!modified || temp) {
                return true;
            }

            this.model.page?.documentPages?.show(this.model.state.get().id);
            const confirmBt = await ui.confirm(
                t("editors.doYouWantToSaveChanges", { title }),
                { title: t("editors.unsavedChanges"), buttons: [DialogButton.save, DialogButton.dontSave, DialogButton.cancel], defaultButton: DialogButton.save },
                this.model.page,
            );

            if (confirmBt === DialogButton.dontSave) return true;
            if (confirmBt !== DialogButton.save) return false;
            if (!(await this.model.io.saveFile())) return false;
        }
    };
}
