import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { InputView } from "../../uikit/Input/InputView";
import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import type { AddRepositoryDialogModel } from "./AddRepositoryDialog";

function addRepositoryButtons(model: AddRepositoryDialogModel, submit: () => void): DialogFrameButton[] {
    const { busy } = model.state.get().repositories.state.get();
    return [
        { id: "add", name: "board-catalog-add", variant: "primary", label: t("settings.boardCatalogAdd"), disabled: busy, onClick: submit },
        { id: "cancel", name: "repositories-add-cancel", label: t("common.cancel"), cancel: true, disabled: busy, onClick: model.closeDialog },
    ];
}

export class AddRepositoryDialogView extends VanillaView<DialogViewProps> {
    private readonly model: AddRepositoryDialogModel;
    private readonly frame: DialogFrameView;
    private readonly form: HTMLFormElement;
    private readonly inputs: InputView[];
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
        form.append(status);
        const frame = new DialogFrameView({
            name: "add-repository-dialog",
            title: t("tools.addRepositoryTitle"),
            width: 550,
            body: form,
            views: inputs,
            buttons: addRepositoryButtons(model, () => form.requestSubmit()),
            onCancel: model.closeDialog,
            onSubmit: () => form.requestSubmit(),
            initialFocus: () => inputs[0].root.querySelector<HTMLInputElement>("input"),
        });
        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.form = form;
        this.status = status;
        this.inputs = inputs; // the views are owned by the frame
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
        this.frame.setButtons(addRepositoryButtons(this.model, () => this.form.requestSubmit()));
        this.status.textContent = state.statusTone === "error" ? state.status : "";
    }
}
