import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { CheckboxView } from "../../uikit/Checkbox/CheckboxView";
import { InputView } from "../../uikit/Input/InputView";
import { LabelView } from "../../uikit/Label/LabelView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { LibrarySetupDialogModel } from "../../api/dialogs/LibrarySetupDialog";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Checkbox/Checkbox.css";
import "../../uikit/Input/Input.css";
import "../../uikit/Label/Label.css";

function librarySetupButtons(model: LibrarySetupDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return [
        { id: "link", name: "library-setup-link",
          label: state.linking ? t("dialogs.libraryLinking") : t("dialogs.libraryLink"),
          disabled: !state.folderPath.trim() || state.linking, onClick: () => { void model.link(); } },
        { id: "cancel", name: "library-setup-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
    ];
}

export class LibrarySetupDialogView extends VanillaView<DialogViewProps> {
    private readonly model: LibrarySetupDialogModel;
    private readonly frame: DialogFrameView;
    private readonly folderInput: InputView;
    private readonly copyExamplesCheckbox: CheckboxView;

    public constructor(props: DialogViewProps) {
        const model = props.model as LibrarySetupDialogModel;
        const state = model.state.get();
        const folderInput = new InputView({
            name: "library-setup-folder",
            value: state.folderPath,
            onChange: model.setFolderPath,
            placeholder: t("dialogs.libraryFolderPlaceholder"),
        });
        const browseButton = new ButtonView({
            name: "library-setup-browse",
            onClick: () => { void model.browse(); },
            children: t("dialogs.createBoardBrowse"),
        });
        const copyExamplesCheckbox = new CheckboxView({
            name: "library-setup-copy-examples",
            checked: state.copyExamples,
            onChange: model.setCopyExamples,
            children: t("dialogs.libraryCopyExamples"),
        });
        const folderLabel = new LabelView({ children: t("dialogs.libraryFolderLabel") });
        const bodyPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingY: "xl", gap: "lg" },
            [
                createPanelElement(
                    { direction: "column", gap: "xs" },
                    [
                        folderLabel.root,
                        createPanelElement(
                            { direction: "row", gap: "sm", align: "center" },
                            [createPanelElement({ flex: 1 }, [folderInput.root]), browseButton.root],
                        ),
                    ],
                ),
                createPanelElement(
                    { direction: "column", gap: "xs" },
                    [
                        copyExamplesCheckbox.root,
                        createPanelElement(
                            { paddingLeft: "xxl" },
                            [createTextElement(t("dialogs.libraryReassurance"), { size: "xs", color: "light" })],
                        ),
                    ],
                ),
            ],
        );
        const frame = new DialogFrameView({
            name: "library-setup-dialog",
            title: state.title ?? t("dialogs.libraryTitle"),
            icon: "folder-open",
            minWidth: 400,
            maxWidth: 600,
            body: bodyPanel,
            views: [folderInput, folderLabel, browseButton, copyExamplesCheckbox],
            buttons: librarySetupButtons(model),
            onCancel: () => { void model.close(undefined); },
            onSubmit: () => { void model.link(); },
            initialFocus: () => folderInput.root.querySelector<HTMLInputElement>("input"),
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.folderInput = folderInput; // owned by the frame
        this.copyExamplesCheckbox = copyExamplesCheckbox; // owned by the frame
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.folderPath, (folderPath) => {
            this.folderInput.update({
                name: "library-setup-folder",
                value: folderPath,
                onChange: this.model.setFolderPath,
                placeholder: t("dialogs.libraryFolderPlaceholder"),
            });
            this.frame.setButtons(librarySetupButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.copyExamples, (copyExamples) => {
            this.copyExamplesCheckbox.update({
                name: "library-setup-copy-examples",
                checked: copyExamples,
                onChange: this.model.setCopyExamples,
                children: t("dialogs.libraryCopyExamples"),
            });
        });
        this.bind(this.model.state, (state) => state.linking, () => {
            this.frame.setButtons(librarySetupButtons(this.model));
        });
    }
}
