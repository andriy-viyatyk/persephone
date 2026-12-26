import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { DialogFrameView } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import type { AddRepositoryDialogModel } from "./AddRepositoryDialog";
import "../../uikit/Input/Input.css";

export class AddRepositoryDialogView extends VanillaView<DialogViewProps> {
    private readonly model: AddRepositoryDialogModel;
    private readonly frame: DialogFrameView;
    private readonly form: HTMLFormElement;
    private readonly inputs: InputView[];
    private readonly submit: ButtonView;
    private readonly cancel: ButtonView;
    private readonly status: HTMLDivElement;
    constructor(props: DialogViewProps) {
        const model = props.model as AddRepositoryDialogModel;
        const repository = model.state.get().repositories;
        const inputs = [
            new InputView({
                name: "board-catalog-url",
                value: "",
                onChange: repository.setUrl,
            }),
            new InputView({
                name: "board-catalog-branch",
                value: "main",
                onChange: repository.setBranch,
            }),
            new InputView({
                name: "board-catalog-name",
                value: "",
                onChange: repository.setName,
            }),
        ];
        const submit = new ButtonView({
            name: "board-catalog-add",
            type: "submit",
            variant: "primary",
            children: t("settings.boardCatalogAdd"),
        });
        const cancel = new ButtonView({
            name: "repositories-add-cancel",
            children: t("common.cancel"),
            onClick: model.closeDialog,
        });
        const form = document.createElement("form");
        form.dataset.type = "repositories-add-form";
        const labels = [t("settings.boardCatalogUrlLabel"), t("settings.boardCatalogBranchLabel"), t("settings.boardCatalogNameLabel")];
        inputs.forEach((input, index) => {
            const label = document.createElement("label");
            label.textContent = labels[index];
            label.append(input.root);
            form.append(label);
        });
        const status = document.createElement("div");
        status.dataset.name = "board-catalog-error";
        const buttons = createPanelElement({
            direction: "row",
            gap: "sm",
        });
        buttons.dataset.part = "dialog-actions";
        buttons.append(submit.root, cancel.root);
        form.append(status, buttons);
        const frame = new DialogFrameView({
            name: "add-repository-dialog",
            title: t("tools.addRepositoryTitle"),
            width: 550,
            body: form,
            views: [...inputs, submit, cancel],
            onCancel: model.closeDialog,
            cancelOnBackdrop: true,
            // Without this the frame focuses the dialog: the buttons are in the body, so there is no `cancel` button.
            initialFocus: () => inputs[0].root.querySelector<HTMLInputElement>("input"),
        });
        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.form = form;
        this.status = status;
        this.inputs = inputs; // the views are owned by the frame
        this.submit = submit;
        this.cancel = cancel;
    }
    protected onMount(): void {
        const repository = this.model.state.get().repositories;
        const form = this.form;
        this.frame.mount();
        this.listen(form, "submit", (event) => {
            event.preventDefault();
            const focused = document.activeElement instanceof HTMLElement && form.contains(document.activeElement) ? document.activeElement : undefined;
            void this.model.submit().then((added) => {
                if (!added && !this.isDisposed && focused?.isConnected) focused.focus();
            });
        });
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
