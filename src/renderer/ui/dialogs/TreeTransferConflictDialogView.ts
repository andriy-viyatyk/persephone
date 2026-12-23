import { CheckboxView } from "../../uikit/Checkbox/CheckboxView";
import { DialogFrameView } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { TreeTransferConflictDialogModel } from "../../api/dialogs/TreeTransferConflictDialog";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Checkbox/Checkbox.css";

export class TreeTransferConflictDialogView extends VanillaView<DialogViewProps> {
    private readonly model: TreeTransferConflictDialogModel;
    private readonly frame: DialogFrameView;
    private readonly checkbox: CheckboxView;

    constructor(props: DialogViewProps) {
        const model = props.model as TreeTransferConflictDialogModel;
        const conflict = model.state.get().conflict;
        const checkbox = new CheckboxView({
            name: "tree-transfer-conflict-apply-all", checked: false,
            children: t("dialogs.treeTransferApplyToAll"), onChange: model.setApplyToAll,
        });
        const details = createTextElement(t("dialogs.treeTransferConflictDetails", {
            source: conflict.source.title, destination: conflict.destinationPath,
        }), { size: "sm" });
        const body = createPanelElement({ direction: "column", gap: "lg", padding: "xl" }, [details, checkbox.root]);
        const frame = new DialogFrameView({
            name: "tree-transfer-conflict-dialog",
            title: t("dialogs.treeTransferConflictTitle"),
            body,
            views: [checkbox],
            buttons: [
                { id: "overwrite", name: "tree-transfer-overwrite", label: t("dialogs.buttonOverwrite"), onClick: () => { void model.choose("overwrite"); } },
                { id: "keep-both", name: "tree-transfer-keep-both", label: t("dialogs.treeTransferKeepBoth"), onClick: () => { void model.choose("keep-both"); } },
                { id: "skip", name: "tree-transfer-skip", label: t("dialogs.treeTransferSkip"), onClick: () => { void model.choose("skip"); } },
                { id: "cancel", name: "tree-transfer-cancel", label: t("dialogs.buttonCancel"), cancel: true, onClick: model.cancel },
            ],
            onCancel: model.cancel,
            cancelOnBackdrop: true,
        });
        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.checkbox = checkbox; // owned by the frame
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.applyToAll, (checked) => this.checkbox.update({
            name: "tree-transfer-conflict-apply-all", checked,
            children: t("dialogs.treeTransferApplyToAll"), onChange: this.model.setApplyToAll,
        }));
    }
}
