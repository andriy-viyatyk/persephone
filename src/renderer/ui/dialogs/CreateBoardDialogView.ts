import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { fpJoin } from "../../core/utils/file-path";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { CreateBoardDialogModel } from "../../api/dialogs/CreateBoardDialog";
import { t } from "../../../shared/i18n/t";

function createBoardButtons(model: CreateBoardDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return [
        { id: "cancel", name: "create-board-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
        { id: "create", name: "create-board-submit", variant: "primary", label: t("dialogs.buttonCreate"),
          disabled: !state.folder.trim() || !state.name.trim() || state.creating,
          onClick: () => { void model.submit(); } },
    ];
}

export class CreateBoardDialogView extends VanillaView<DialogViewProps> {
    private readonly model: CreateBoardDialogModel;
    private readonly frame: DialogFrameView;
    private readonly folderInput: InputView;
    private readonly nameInput: InputView;
    private readonly statusElement: HTMLSpanElement;
    private readonly statusPanel: HTMLDivElement;

    public constructor(props: DialogViewProps) {
        const model = props.model as CreateBoardDialogModel;
        const state = model.state.get();
        const folderInput = new InputView({
            name: "create-board-folder",
            value: state.folder,
            invalid: !state.folder.trim(),
            placeholder: t("dialogs.createBoardLocationPlaceholder"),
            onChange: model.setFolder,
        });
        const nameInput = new InputView({
            name: "create-board-name",
            value: state.name,
            invalid: !state.name.trim(),
            placeholder: t("dialogs.createBoardNamePlaceholder"),
            onChange: model.setName,
        });
        const browseButton = new ButtonView({
            name: "create-board-browse",
            icon: "folder-open",
            onClick: () => { void model.browse(); },
            children: t("dialogs.createBoardBrowse"),
        });
        const folderRow = createPanelElement(
            { direction: "row", gap: "sm", align: "center" },
            [
                        createTextElement(t("dialogs.createBoardFolderLabel"), { color: "light", nowrap: true }),
                createPanelElement({ flex: 1 }, [folderInput.root]),
                browseButton.root,
            ],
        );
        const nameRow = createPanelElement(
            { direction: "row", gap: "sm", align: "center" },
            [
                        createTextElement(t("dialogs.createBoardNameLabel"), { color: "light", nowrap: true }),
                createPanelElement({ flex: 1 }, [nameInput.root]),
            ],
        );
        const statusElement = createTextElement("", { color: "light" });
        const statusPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingTop: "xl", paddingBottom: "sm", gap: "md" },
            [folderRow, nameRow],
        );
        if (state.folder.trim() && state.name.trim()) {
            statusElement.textContent = t("dialogs.createBoardLocationStatus", { path: fpJoin(state.folder.trim(), state.name.trim()) });
            statusPanel.append(statusElement);
        }

        const frame = new DialogFrameView({
            name: "create-board-dialog",
            title: state.title ?? t("dialogs.createBoardTitle"),
            icon: "board",
            width: 520,
            body: statusPanel,
            views: [folderInput, nameInput, browseButton],
            buttons: createBoardButtons(model),
            onCancel: () => { void model.close(undefined); },
            onSubmit: () => { void model.submit(); },
            initialFocus: () => (model.state.get().folder.trim() ? nameInput : folderInput)
                .root.querySelector<HTMLInputElement>("input"),
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.folderInput = folderInput; // owned by the frame
        this.nameInput = nameInput; // owned by the frame
        this.statusElement = statusElement;
        this.statusPanel = statusPanel;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.folder, (folder) => {
            this.folderInput.update({
                name: "create-board-folder",
                value: folder,
                invalid: !folder.trim(),
                placeholder: t("dialogs.createBoardLocationPlaceholder"),
                onChange: this.model.setFolder,
            });
            this.syncStatus();
            this.frame.setButtons(createBoardButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.name, (name) => {
            this.nameInput.update({
                name: "create-board-name",
                value: name,
                invalid: !name.trim(),
                placeholder: t("dialogs.createBoardNamePlaceholder"),
                onChange: this.model.setName,
            });
            this.syncStatus();
            this.frame.setButtons(createBoardButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.creating, () => {
            this.frame.setButtons(createBoardButtons(this.model));
        });
    }

    private syncStatus(): void {
        const state = this.model.state.get();
        const hasValues = !!state.folder.trim() && !!state.name.trim();
        if (hasValues) {
        this.statusElement.textContent = t("dialogs.createBoardLocationStatus", { path: fpJoin(state.folder.trim(), state.name.trim()) });
            if (this.statusElement.parentElement !== this.statusPanel) this.statusPanel.append(this.statusElement);
        } else {
            this.statusElement.remove();
        }
    }
}
