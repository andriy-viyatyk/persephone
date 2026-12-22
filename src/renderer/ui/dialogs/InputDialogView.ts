import { TDialogModel } from "../../core/state/model";
import { focusAfterPaint } from "../../core/utils/scheduling";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { DialogContentView } from "../../uikit/Dialog/DialogContentView";
import { DialogView } from "../../uikit/Dialog/DialogView";
import { InputView } from "../../uikit/Input/InputView";
import { RadioGroupView } from "../../uikit/RadioGroup/RadioGroupView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { KeyedList } from "../../uikit/shared/keyed-list";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { InputDialogProps, InputResult } from "../../api/dialogs/InputDialog";
import "../../uikit/Button/Button.css";
import "../../uikit/Dialog/Dialog.css";
import "../../uikit/RadioGroup/RadioGroup.css";
import { dialogButtonLabel, type DialogButtonDefinition } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";

type InputDialogModel = TDialogModel<InputDialogProps, InputResult | undefined> & {
    handleKeyDown(event: KeyboardEvent): void;
    setValue(value: string): void;
    setSelectedOption(option: string): void;
    press(button: string): Promise<boolean>;
};

type DialogButtonViewItem = { index: number; button: DialogButtonDefinition };

export class InputDialogView extends VanillaView<DialogViewProps> {
    private readonly model: InputDialogModel;
    private readonly dialogView: DialogView;
    private readonly contentView: DialogContentView;
    private readonly inputView: InputView;
    private inputElement: HTMLInputElement | undefined;
    private readonly messageElement: HTMLSpanElement;
    private readonly buttonsPanel: HTMLDivElement;
    private readonly inputPanel: HTMLDivElement;
    private errorElement: HTMLSpanElement | undefined;
    private readonly radioGroupView: RadioGroupView | undefined;
    private readonly buttonList: KeyedList<DialogButtonViewItem, number, HTMLButtonElement>;
    private readonly buttonViews = new Map<HTMLButtonElement, ButtonView>();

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

        const buttonsPanel = createPanelElement(
            { direction: "row", justify: "end", gap: "sm", padding: "md" },
            [],
        );
        const contentChildren = document.createDocumentFragment();
        contentChildren.append(inputPanel);
        if (radioPanel) contentChildren.append(radioPanel);
        contentChildren.append(buttonsPanel);
        const contentView = new DialogContentView({
            title: state.title ?? t("dialogs.inputTitle"),
            icon: "confirm",
            onClose: () => { void model.close(undefined); },
            minWidth: 340,
            maxWidth: 800,
            children: contentChildren,
        });
        const dialogView = new DialogView({
            name: "input-dialog",
            autoFocus: false,
            onKeyDown: (event) => model.handleKeyDown(event),
            onEscape: () => { void model.close(undefined); },
            children: contentView.root,
        });

        super(props, dialogView.root);
        this.model = model;
        this.dialogView = this.child(dialogView);
        this.contentView = this.child(contentView);
        this.inputView = this.child(inputView);
        this.messageElement = messageElement;
        this.buttonsPanel = buttonsPanel;
        this.inputPanel = inputPanel;
        this.radioGroupView = radioGroupView ? this.child(radioGroupView) : undefined;
        this.buttonList = new KeyedList(this.buttonsPanel, {
            keyOf: (button) => button.index,
            create: (button) => {
                const view = new ButtonView(this.buttonProps(button.index, button.button));
                view.mount();
                this.buttonViews.set(view.root as HTMLButtonElement, view);
                return view.root as HTMLButtonElement;
            },
            update: (element, button) => {
                this.buttonViews.get(element)?.update(this.buttonProps(button.index, button.button));
            },
            remove: (element) => {
                this.buttonViews.get(element)?.dispose();
                this.buttonViews.delete(element);
            },
        });
    }

    protected onMount(): void {
        this.inputView.mount();
        this.inputElement = this.inputView.root.querySelector<HTMLInputElement>("input") ?? undefined;
        this.radioGroupView?.mount();
        this.contentView.mount();
        this.own(() => this.buttonList.dispose());
        this.syncButtons((this.model.state.get().buttons ?? []) as DialogButtonDefinition[]);
        this.dialogView.mount();
        this.bind(this.model.state, (state) => state.message, (message) => {
            this.messageElement.textContent = message;
        });
        this.bind(this.model.state, (state) => state.value ?? "", () => this.syncInput());
        this.bind(this.model.state, (state) => state.error ?? "", (error) => this.syncError(error));
        this.bind(this.model.state, (state) => state.busy ?? false, (busy) => {
            this.syncInput();
            this.syncButtons((this.model.state.get().buttons ?? []) as DialogButtonDefinition[]);
            // The pressed button is now disabled and would lose the focus; Escape must keep working meanwhile.
            if (busy) this.inputElement?.focus();
        });
        this.bind(this.model.state, (state) => state.buttons ?? [], (buttons) => {
            this.syncButtons(buttons as DialogButtonDefinition[]);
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
        this.own(focusAfterPaint(this.inputElement, {
            select: () => this.model.state.get().selectAll,
        }));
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
        if (!this.errorElement) {
            this.errorElement = createTextElement(error, { color: "error", size: "sm" });
            this.errorElement.dataset.name = "input-dialog-error";
            this.inputPanel.append(this.errorElement);
        }
        this.errorElement.textContent = error;
    }

    private syncButtons(buttons: DialogButtonDefinition[]): void {
        this.buttonList.update(buttons.map((button, index) => ({ button, index })));
    }

    private buttonProps(index: number, button: DialogButtonDefinition): ButtonViewProps {
        const state = this.model.state.get();
        return {
            disabled: Boolean(state.busy) && state.submit?.button === button.id,
            onClick: () => { void this.model.press(button.id); },
            children: dialogButtonLabel(button),
        };
    }
}
