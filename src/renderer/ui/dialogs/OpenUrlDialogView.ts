import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { TextareaView } from "../../uikit/Textarea/TextareaView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { OpenUrlDialogModel } from "../../api/dialogs/OpenUrlDialog";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Textarea/Textarea.css";

function openUrlButtons(model: OpenUrlDialogModel, value: string): DialogFrameButton[] {
    return [
        { id: "file", name: "open-url-file", side: "start", icon: "open-file",
          label: t("dialogs.openUrlFile"), onClick: model.openFile },
        { id: "cancel", name: "open-url-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
        { id: "open", name: "open-url-submit", label: t("dialogs.buttonOpen"),
          disabled: !value.trim(), onClick: model.submit },
    ];
}

export class OpenUrlDialogView extends VanillaView<DialogViewProps> {
    private readonly model: OpenUrlDialogModel;
    private readonly frame: DialogFrameView;
    private readonly textareaView: TextareaView;

    public constructor(props: DialogViewProps) {
        const model = props.model as OpenUrlDialogModel;
        const state = model.state.get();
        const textareaView = new TextareaView({
            name: "open-url-input",
            value: state.value,
            onChange: model.setValue,
            placeholder: t("dialogs.openUrlPlaceholder"),
            minHeight: 80,
            maxHeight: 300,
            size: "sm",
        });
        const inputPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingTop: "xl", paddingBottom: "sm" },
            [textareaView.root],
        );
        const frame = new DialogFrameView({
            name: "open-url-dialog",
            title: t("dialogs.openUrlTitle"),
            icon: "open-file",
            minWidth: 500,
            maxWidth: 800,
            body: inputPanel,
            views: [textareaView],
            buttons: openUrlButtons(model, state.value),
            onCancel: () => { void model.close(undefined); },
            onKeyDown: model.handleKeyDown,
            initialFocus: () => textareaView.root,
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.textareaView = textareaView; // owned by the frame
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.value, (value) => {
            this.textareaView.update({
                name: "open-url-input",
                value,
                onChange: this.model.setValue,
                placeholder: t("dialogs.openUrlPlaceholder"),
                minHeight: 80,
                maxHeight: 300,
                size: "sm",
            });
            this.frame.setButtons(openUrlButtons(this.model, value));
        });
    }
}
