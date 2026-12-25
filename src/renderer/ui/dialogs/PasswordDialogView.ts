import { DialogFrameView } from "../../uikit/Dialog/DialogFrameView";
import { InputView } from "../../uikit/Input/InputView";
import { LabelView } from "../../uikit/Label/LabelView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { PasswordDialogModel } from "../../api/dialogs/PasswordDialog";
import { t } from "../../../shared/i18n/t";

export class PasswordDialogView extends VanillaView<DialogViewProps> {
    private readonly model: PasswordDialogModel;
    private readonly frame: DialogFrameView;
    private readonly passwordInput: InputView;
    private readonly confirmInput: InputView | undefined;
    private readonly bodyPanel: HTMLDivElement;
    private errorElement: HTMLSpanElement | undefined;

    public constructor(props: DialogViewProps) {
        const model = props.model as PasswordDialogModel;
        const state = model.state.get();
        const isDecrypt = state.mode === "decrypt";
        const passwordInput = new InputView({
            name: "password-dialog-password",
            type: "password",
            value: state.password,
            onChange: model.setPassword,
        });
        const passwordLabel = new LabelView({ children: t("dialogs.passwordLabel") });
        const passwordPanel = createPanelElement(
            { direction: "column", gap: "xs" },
            [passwordLabel.root, passwordInput.root],
        );

        let confirmInput: InputView | undefined;
        let confirmLabel: LabelView | undefined;
        let confirmPanel: HTMLDivElement | undefined;
        if (!isDecrypt) {
            confirmInput = new InputView({
                name: "password-dialog-confirm",
                type: "password",
                value: state.confirm,
                onChange: model.setConfirm,
            });
            confirmLabel = new LabelView({ children: t("dialogs.confirmPasswordLabel") });
            confirmPanel = createPanelElement(
                { direction: "column", gap: "xs" },
                [confirmLabel.root, confirmInput.root],
            );
        }

        const bodyChildren: Node[] = [];
        if (state.message) bodyChildren.push(createTextElement(state.message, { color: "light" }));
        bodyChildren.push(passwordPanel);
        if (confirmPanel) bodyChildren.push(confirmPanel);
        const errorElement = state.error
            ? createTextElement(state.error, { color: "error", size: "sm" })
            : undefined;
        if (errorElement) bodyChildren.push(errorElement);
        const bodyPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingY: "xl", gap: "md" },
            bodyChildren,
        );
        const frame = new DialogFrameView({
            name: "password-dialog",
            title: isDecrypt
                ? t("dialogs.passwordTitleDecrypt")
                : state.mode === "change" ? t("dialogs.passwordTitleChange") : t("dialogs.passwordTitleEncrypt"),
            icon: "lock",
            minWidth: 340,
            maxWidth: 500,
            body: bodyPanel,
            views: [passwordLabel, passwordInput, ...(confirmInput && confirmLabel ? [confirmLabel, confirmInput] : [])],
            buttons: [
                {
                    id: "submit",
                    name: "password-submit",
                    variant: "primary",
                    label: isDecrypt
                        ? t("dialogs.passwordDecrypt")
                        : state.mode === "change" ? t("dialogs.passwordChange") : t("dialogs.passwordEncrypt"),
                    onClick: model.submit,
                },
                {
                    id: "cancel",
                    name: "password-cancel",
                    cancel: true,
                    label: t("dialogs.buttonCancel"),
                    onClick: () => { void model.close(undefined); },
                },
            ],
            onCancel: () => { void model.close(undefined); },
            onSubmit: model.submit,
            initialFocus: () => passwordInput.root.querySelector<HTMLInputElement>("input"),
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.passwordInput = passwordInput; // owned by the frame
        this.confirmInput = confirmInput; // owned by the frame
        this.bodyPanel = bodyPanel;
        this.errorElement = errorElement;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.password, (password) => {
            this.passwordInput.update({
                name: "password-dialog-password",
                type: "password",
                value: password,
                onChange: this.model.setPassword,
            });
        });
        this.bind(this.model.state, (state) => state.confirm, (confirm) => {
            this.confirmInput?.update({
                name: "password-dialog-confirm",
                type: "password",
                value: confirm,
                onChange: this.model.setConfirm,
            });
        });
        this.bind(this.model.state, (state) => state.error, (error) => {
            this.syncError(error);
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
            this.bodyPanel.append(this.errorElement);
        }
        this.errorElement.textContent = error === "password-empty"
            ? t("dialogs.passwordEmpty")
            : error === "password-mismatch"
                ? t("dialogs.passwordMismatch")
                : error;
        // In a small window the body scrolls and the new line can be below the visible part.
        if (created) this.errorElement.scrollIntoView({ block: "nearest" });
    }
}
