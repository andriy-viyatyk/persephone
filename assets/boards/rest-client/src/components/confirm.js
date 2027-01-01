import { Dialog } from "../../lib/ui-kit/core.js";
import { t } from "../i18n.js";

/** Asks before something is deleted. `view` is "main" or "requests" and ends the names of the dialog's parts. */
export function confirmDelete(question, view) {
    return new Promise(resolve => {
        let isSure = false;
        const dialog = new Dialog({
            title: question,
            buttons: [
                { label: t("confirm.delete"), variant: "danger", name: `confirm-ok-${view}`, onClick: () => { isSure = true; } },
                { label: t("confirm.cancel"), name: `confirm-cancel-${view}` },
            ],
            onClose: () => {
                resolve(isSure);
                dialog.dispose();
            },
        });
        dialog.root.dataset.name = `confirm-dialog-${view}`;
        dialog.open();
    });
}
