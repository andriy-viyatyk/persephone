import { TDialogModel } from "../../core/state/model";
import { DialogContentView } from "../../uikit/Dialog/DialogContentView";
import { DialogView } from "../../uikit/Dialog/DialogView";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { initialConfirmationButton, type ConfirmationDialogProps } from "../../api/dialogs/ConfirmationDialog";
import "../../uikit/Button/Button.css";
import "../../uikit/Dialog/Dialog.css";
import { dialogButtonLabel, type DialogButtonDefinition } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";

type ConfirmationDialogModel = TDialogModel<ConfirmationDialogProps, string>;

export class ConfirmationDialogView extends VanillaView<DialogViewProps> {
    private readonly model: ConfirmationDialogModel;
    private readonly dialogView: DialogView;
    private readonly contentView: DialogContentView;
    private readonly messageElement: HTMLSpanElement;
    private readonly buttonsPanel: HTMLDivElement;
    private readonly buttonViews = new Map<number, ButtonView>();

    public constructor(props: DialogViewProps) {
        const model = props.model as ConfirmationDialogModel;
        const state = model.state.get();
        const messageElement = createTextElement(state.message, { preWrap: true }); // lists of names come one per line
        const buttonsPanel = createPanelElement(
            { direction: "row", justify: "end", gap: "sm", padding: "md" },
            [],
        );
        const messagePanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingY: "xl" },
            [messageElement],
        );
        const contentChildren = document.createDocumentFragment();
        contentChildren.append(messagePanel, buttonsPanel);
        const contentView = new DialogContentView({
            title: state.title ?? t("dialogs.confirmationTitle"),
            icon: "confirm",
            onClose: () => model.close(undefined),
            minWidth: 300,
            maxWidth: 800,
            children: contentChildren,
        });
        const dialogView: DialogView = new DialogView({
            name: "confirmation-dialog",
            onEscape: () => { void model.close(undefined); },
            initialFocus: () => {
                const { buttons = [], defaultButton } = model.state.get();
                const list = buttons as DialogButtonDefinition[];
                const id = initialConfirmationButton(list, defaultButton);
                const index = list.findIndex((button) => button.id === id);
                return (buttonsPanel.children[index] as HTMLElement | undefined) ?? dialogView.root;
            },
            children: contentView.root,
        });

        super(props, dialogView.root);
        this.model = model;
        this.dialogView = this.child(dialogView);
        this.contentView = this.child(contentView);
        this.messageElement = messageElement;
        this.buttonsPanel = buttonsPanel;
    }

    protected onMount(): void {
        this.contentView.mount();
        // Button views are a changing collection; own their active set as one resource so
        // removed buttons do not remain in VanillaView's permanent child list.
        this.own(() => this.disposeButtons());
        this.syncButtons((this.model.state.get().buttons ?? []) as DialogButtonDefinition[]);
        this.dialogView.mount();
        this.bind(this.model.state, (state) => state.message, (message) => {
            this.messageElement.textContent = message;
        });
        this.bind(this.model.state, (state) => state.title, (title) => {
            this.contentView.setTitle(title ?? t("dialogs.confirmationTitle"));
        });
        this.bind(this.model.state, (state) => state.buttons ?? [], (buttons) => {
            this.syncButtons(buttons as DialogButtonDefinition[]);
        });
    }

    private syncButtons(buttons: DialogButtonDefinition[]): void {
        for (const [index, buttonView] of this.buttonViews) {
            if (index < buttons.length) continue;
            buttonView.dispose();
            buttonView.root.remove();
            this.buttonViews.delete(index);
        }

        buttons.forEach((button, index) => {
            let buttonView = this.buttonViews.get(index);
            if (!buttonView) {
                buttonView = new ButtonView({
                    onClick: () => this.model.close((this.model.state.get().buttons?.[index] as DialogButtonDefinition | undefined)?.id),
                    children: dialogButtonLabel(button),
                });
                buttonView.mount();
                this.buttonViews.set(index, buttonView);
            } else {
                buttonView.update({
                    onClick: () => this.model.close((this.model.state.get().buttons?.[index] as DialogButtonDefinition | undefined)?.id),
                    children: dialogButtonLabel(button),
                });
            }
            const currentChild = this.buttonsPanel.children[index];
            if (currentChild !== buttonView.root) {
                this.buttonsPanel.append(buttonView.root);
            }
        });
    }

    private disposeButtons(): void {
        for (const buttonView of this.buttonViews.values()) {
            buttonView.dispose();
            buttonView.root.remove();
        }
        this.buttonViews.clear();
    }
}
