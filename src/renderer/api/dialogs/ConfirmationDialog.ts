import { showDialog } from "./dialogs-state";
import type { DialogRaiser } from "./agent-visibility";
import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { DialogButton, dialogButton, normalizeDialogButton, type DialogButtonDefinition, type DialogButtonInput } from "./dialog-buttons";

export const confirmationDialogId = Symbol("confirmationDialog");

export interface ConfirmationDialogProps {
    title?: string;
    message: string;
    buttons?: DialogButtonInput[];
    /** Button that has keyboard focus on open; see `initialConfirmationButton`. */
    defaultButton?: string;
}

/** The button that has focus when a confirmation opens; undefined means no button. */
export function initialConfirmationButton(
    buttons: readonly DialogButtonDefinition[], defaultButton?: string,
): string | undefined {
    const has = (id: string) => buttons.some((button) => button.id === id);
    if (defaultButton && has(defaultButton)) return defaultButton;
    if (has(DialogButton.cancel)) return DialogButton.cancel;
    if (has(DialogButton.no)) return DialogButton.no;
    return buttons.length === 1 ? buttons[0].id : undefined;
}

const defaultConfirmationDialogProps: ConfirmationDialogProps = {
    title: undefined,
    message: "",
    buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
};

export function showConfirmationDialog(props: ConfirmationDialogProps, raiser?: DialogRaiser): Promise<string | undefined> {
    const modelState = {
        ...defaultConfirmationDialogProps,
        ...props,
    };

    modelState.buttons = modelState.buttons?.map(normalizeDialogButton);

    const model = new TDialogModel<ConfirmationDialogProps, string>(new TComponentState(modelState));
    return showDialog({
        viewId: confirmationDialogId,
        model,
        raiser,
    });
}
