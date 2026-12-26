import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { CreateBoardVarsStorageDialogModel } from "../../api/dialogs/CreateBoardVarsStorageDialog";
import { t } from "../../../shared/i18n/t";

function createStorageButtons(model: CreateBoardVarsStorageDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return [
        { id: "cancel", name: "create-board-vars-storage-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
        { id: "create", name: "create-board-vars-storage-submit", variant: "primary", label: t("dialogs.buttonCreate"),
          disabled: !state.path.trim() || state.creating, onClick: () => { void model.submit(); } },
    ];
}

export class CreateBoardVarsStorageDialogView extends VanillaView<DialogViewProps> {
    private readonly model: CreateBoardVarsStorageDialogModel;
    private readonly frame: DialogFrameView;
    private readonly pathInput: InputView;

    public constructor(props: DialogViewProps) {
        const model = props.model as CreateBoardVarsStorageDialogModel;
        const state = model.state.get();
        const pathInput = new InputView({
            name: "create-board-vars-storage-path",
            value: state.path,
            invalid: !state.path.trim(),
            placeholder: t("dialogs.createBoardVarsPlaceholder"),
            onChange: model.setPath,
        });
        const browseButton = new ButtonView({
            name: "create-board-vars-storage-browse",
            icon: "folder-open",
            onClick: () => { void model.browse(); },
            children: t("dialogs.createBoardBrowse"),
        });
        const bodyPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingTop: "xl", paddingBottom: "sm", gap: "md" },
            [
                createTextElement(
                    t("dialogs.createBoardVarsExplanation"),
                    { color: "light" },
                ),
                createPanelElement(
                    { direction: "row", gap: "sm", align: "center" },
                    [
                        createTextElement(t("dialogs.createBoardVarsPathLabel"), { color: "light", nowrap: true }),
                        createPanelElement({ flex: 1 }, [pathInput.root]),
                        browseButton.root,
                    ],
                ),
            ],
        );
        const frame = new DialogFrameView({
            name: "create-board-vars-storage-dialog",
            title: t("dialogs.createBoardVarsTitle"),
            icon: "lock",
            width: 520,
            body: bodyPanel,
            views: [pathInput, browseButton],
            buttons: createStorageButtons(model),
            onCancel: () => { void model.close(undefined); },
            onSubmit: () => { void model.submit(); },
            initialFocus: () => pathInput.root.querySelector<HTMLInputElement>("input"),
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.pathInput = pathInput; // owned by the frame
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.path, (path) => {
            this.pathInput.update({
                name: "create-board-vars-storage-path",
                value: path,
                invalid: !path.trim(),
                placeholder: t("dialogs.createBoardVarsPlaceholder"),
                onChange: this.model.setPath,
            });
            this.frame.setButtons(createStorageButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.creating, () => {
            this.frame.setButtons(createStorageButtons(this.model));
        });
    }
}
