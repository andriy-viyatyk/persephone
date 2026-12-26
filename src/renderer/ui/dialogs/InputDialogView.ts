import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { InputView } from "../../uikit/Input/InputView";
import { RadioGroupView } from "../../uikit/RadioGroup/RadioGroupView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { InputDialogModel } from "../../api/dialogs/InputDialog";
import "../../uikit/RadioGroup/RadioGroup.css";
import { dialogButtonLabel, type DialogButtonDefinition } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";

function frameButtons(model: InputDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return ((state.buttons ?? []) as DialogButtonDefinition[]).map((button) => ({
        id: button.id,
        label: dialogButtonLabel(button),
        disabled: Boolean(state.busy) && state.submit?.button === button.id,
        onClick: () => { void model.press(button.id); },
    }));
}

export class InputDialogView extends VanillaView<DialogViewProps> {
    private readonly model: InputDialogModel;
    private readonly frame: DialogFrameView;
    private readonly inputView: InputView;
    private readonly messageElement: HTMLSpanElement;
    private readonly inputPanel: HTMLDivElement;
    private errorElement: HTMLSpanElement | undefined;
    private readonly radioGroupView: RadioGroupView | undefined;

    public constructor(props: DialogViewProps) {
        const model = props.model as InputDialogModel;
        const state = model.state.get();
        const inputView = new InputView({
            name: "input-dialog-input",
            value: state.value ?? "",
            onChange: model.setValue,
        });
        const messageElement = createTextElement(state.message);
        const inputPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingTop: "xl", paddingBottom: "sm", gap: "md" },
            [messageElement, inputView.root],
        );

        let radioGroupView: RadioGroupView | undefined;
        let radioPanel: HTMLDivElement | undefined;
        if (state.options && state.options.length > 0) {
            radioGroupView = new RadioGroupView({
                name: "input-dialog-radio",
                orientation: "horizontal",
                wrap: true,
                items: state.options.map((value) => ({ value })),
                value: state.selectedOption ?? "",
                onChange: model.setSelectedOption,
            });
            radioPanel = createPanelElement(
                { paddingX: "xxl", paddingY: "sm" },
                [radioGroupView.root],
            );
        }

        const frame = new DialogFrameView({
            name: "input-dialog",
            title: state.title ?? t("dialogs.inputTitle"),
            icon: "confirm",
            minWidth: 340,
            maxWidth: 800,
            body: radioPanel ? [inputPanel, radioPanel] : inputPanel,
            views: radioGroupView ? [inputView, radioGroupView] : [inputView],
            buttons: frameButtons(model),
            onCancel: () => { void model.close(undefined); },
            onSubmit: model.submitDefault,
            initialFocus: () => inputView.root.querySelector<HTMLInputElement>("input"),
            selectInitial: () => model.state.get().selectAll,
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.inputView = inputView; // owned by the frame
        this.messageElement = messageElement;
        this.inputPanel = inputPanel;
        this.radioGroupView = radioGroupView; // owned by the frame
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.message, (message) => {
            this.messageElement.textContent = message;
        });
        this.bind(this.model.state, (state) => state.value ?? "", () => this.syncInput());
        this.bind(this.model.state, (state) => state.error ?? "", (error) => this.syncError(error));
        this.bind(this.model.state, (state) => state.busy ?? false, (busy) => {
            this.syncInput();
            this.frame.setButtons(frameButtons(this.model));
            // The pressed button is now disabled and would lose the focus; Escape must keep working meanwhile.
            if (busy) this.inputView.root.querySelector<HTMLInputElement>("input")?.focus();
        });
        this.bind(this.model.state, (state) => state.buttons, () => {
            this.frame.setButtons(frameButtons(this.model));
        });
        if (this.radioGroupView) {
            this.bind(this.model.state, (state) => state.selectedOption ?? "", (value) => {
                const current = this.model.state.get();
                this.radioGroupView?.update({
                    name: "input-dialog-radio",
                    orientation: "horizontal",
                    wrap: true,
                    items: (current.options ?? []).map((option) => ({ value: option })),
                    value,
                    onChange: this.model.setSelectedOption,
                });
            });
        }
    }

    private syncInput(): void {
        const state = this.model.state.get();
        this.inputView.update({
            name: "input-dialog-input",
            value: state.value ?? "",
            onChange: this.model.setValue,
            readOnly: state.busy,
        });
    }

    private syncError(error: string): void {
        if (!error) {
            this.errorElement?.remove();
            this.errorElement = undefined;
            return;
        }
        const created = !this.errorElement;
        if (!this.errorElement) {
            this.errorElement = createTextElement(error, { color: "error", size: "sm" });
            this.errorElement.dataset.name = "input-dialog-error";
            this.inputPanel.append(this.errorElement);
        }
        this.errorElement.textContent = error;
        // In a small window the body scrolls and the new line can be below the visible part.
        if (created) this.errorElement.scrollIntoView({ block: "nearest" });
    }
}
