import { TDialogModel } from "../../core/state/model";
import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { initialConfirmationButton, type ConfirmationDialogProps } from "../../api/dialogs/ConfirmationDialog";
import { dialogButtonLabel, type DialogButtonDefinition } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";

type ConfirmationDialogModel = TDialogModel<ConfirmationDialogProps, string>;

function frameButtons(model: ConfirmationDialogModel): DialogFrameButton[] {
    return ((model.state.get().buttons ?? []) as DialogButtonDefinition[]).map((button) => ({
        id: button.id,
        label: dialogButtonLabel(button),
        onClick: () => { void model.close(button.id); },
    }));
}

export class ConfirmationDialogView extends VanillaView<DialogViewProps> {
    private readonly model: ConfirmationDialogModel;
    private readonly frame: DialogFrameView;
    private readonly messageElement: HTMLSpanElement;

    public constructor(props: DialogViewProps) {
        const model = props.model as ConfirmationDialogModel;
        const state = model.state.get();
        const messageElement = createTextElement(state.message, { preWrap: true }); // lists of names come one per line
        const frame: DialogFrameView = new DialogFrameView({
            name: "confirmation-dialog",
            title: state.title ?? t("dialogs.confirmationTitle"),
            icon: "confirm",
            minWidth: 300,
            maxWidth: 800,
            body: createPanelElement({ direction: "column", paddingX: "xxl", paddingY: "xl" }, [messageElement]),
            buttons: frameButtons(model),
            onCancel: () => { void model.close(undefined); },
            initialFocus: () => {
                const { buttons = [], defaultButton } = model.state.get();
                const id = initialConfirmationButton(buttons as DialogButtonDefinition[], defaultButton);
                return id === undefined ? undefined : frame.button(id);
            },
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.messageElement = messageElement;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.message, (message) => {
            this.messageElement.textContent = message;
        });
        this.bind(this.model.state, (state) => state.title, (title) => {
            this.frame.setTitle(title ?? t("dialogs.confirmationTitle"));
        });
        this.bind(this.model.state, (state) => state.buttons, () => {
            this.frame.setButtons(frameButtons(this.model));
        });
    }
}
