import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { DialogView } from "../../uikit/Dialog/DialogView";
import { DialogContentView } from "../../uikit/Dialog/DialogContentView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import type { AddRepositoryDialogModel } from "./AddRepositoryDialog";
import "../../uikit/Dialog/Dialog.css";
import "../../uikit/Input/Input.css";

export class AddRepositoryDialogView extends VanillaView<DialogViewProps> {
    private readonly model: AddRepositoryDialogModel;
    private readonly dialog: DialogView;
    private readonly inputs: InputView[];
    private readonly submit: ButtonView;
    private readonly cancel: ButtonView;
    private readonly status = document.createElement("div");
    constructor(props: DialogViewProps) {
        const model = props.model as AddRepositoryDialogModel;
        const dialog = new DialogView({
            name: "add-repository-dialog",
            children: document.createElement("div"),
            autoFocus: true,
            onEscape: model.closeDialog,
            onBackdropClick: model.closeDialog,
        });
        super(props, dialog.root);
        this.model = model;
        this.dialog = this.child(dialog);
        const repository = model.state.get().repositories;
        this.inputs = [
            this.child(new InputView({
                name: "board-catalog-url",
                value: "",
                onChange: repository.setUrl,
            })),
            this.child(new InputView({
                name: "board-catalog-branch",
                value: "main",
                onChange: repository.setBranch,
            })),
            this.child(new InputView({
                name: "board-catalog-name",
                value: "",
                onChange: repository.setName,
            })),
        ];
        this.submit = this.child(new ButtonView({
            name: "board-catalog-add",
            type: "submit",
            variant: "primary",
            children: t("settings.boardCatalogAdd"),
        }));
        this.cancel = this.child(new ButtonView({
            name: "repositories-add-cancel",
            children: t("common.cancel"),
            onClick: model.closeDialog,
        }));
    }
    protected onMount(): void {
        const repository = this.model.state.get().repositories;
        const form = document.createElement("form");
        form.dataset.type = "repositories-add-form";
        const labels = [t("settings.boardCatalogUrlLabel"), t("settings.boardCatalogBranchLabel"), t("settings.boardCatalogNameLabel")];
        this.inputs.forEach((input, index) => {
            const label = document.createElement("label");
            label.textContent = labels[index];
            label.append(input.root);
            form.append(label);
            input.mount();
        });
        this.status.dataset.name = "board-catalog-error";
        form.append(this.status);
        const buttons = createPanelElement({
            direction: "row",
            gap: "sm",
        });
        buttons.append(this.submit.root, this.cancel.root);
        form.append(buttons);
        this.listen(form, "submit", (event) => {
            event.preventDefault();
            const focused = document.activeElement instanceof HTMLElement && form.contains(document.activeElement) ? document.activeElement : undefined;
            void this.model.submit().then((added) => {
                if (!added && !this.isDisposed && focused?.isConnected) focused.focus();
            });
        });
        const content = this.child(new DialogContentView({
            title: t("tools.addRepositoryTitle"),
            onClose: this.model.closeDialog,
            width: 550,
            children: form,
        }));
        this.dialog.root.replaceChildren(content.root);
        content.mount();
        this.submit.mount();
        this.cancel.mount();
        this.dialog.mount();
        this.own(repository.state.subscribe(() => this.render()));
        this.render();
    }
    private render(): void {
        const repository = this.model.state.get().repositories;
        const state = repository.state.get();
        const values = [state.url, state.branch, state.name];
        const names = ["url", "branch", "name"];
        const setters = [repository.setUrl, repository.setBranch, repository.setName];
        this.inputs.forEach((input, index) => input.update({
            name: `board-catalog-${names[index]}`,
            value: values[index],
            disabled: state.busy,
            onChange: setters[index],
        }));
        this.submit.update({
            name: "board-catalog-add",
            type: "submit",
            variant: "primary",
            children: t("settings.boardCatalogAdd"),
            disabled: state.busy,
        });
        this.cancel.update({
            name: "repositories-add-cancel",
            children: t("common.cancel"),
            disabled: state.busy,
            onClick: this.model.closeDialog,
        });
        this.status.textContent = state.statusTone === "error" ? state.status : "";
    }
}
