import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { alertsBarModel } from "../../uikit/Notification/AlertsBar";
import { errMessage } from "../../../shared/utils";
import { showDialog } from "./dialogs-state";
import { isHiddenFromAgents, type DialogRaiser } from "./agent-visibility";
import { DialogButton, dialogButton, dialogButtonLabel, normalizeDialogButton, type DialogButtonInput } from "./dialog-buttons";

export const inputDialogId = Symbol("inputDialog");

export interface InputDialogProps {
    title?: string;
    message: string;
    value?: string;
    buttons?: DialogButtonInput[];
    selectAll?: boolean;
    defaultButton?: string;
    /** Allow Enter to submit an empty or whitespace-only value. */
    allowEmpty?: boolean;
    /** Optional radio button options rendered below the input field. */
    options?: string[];
    /** Initially selected option (must match one of `options`). */
    selectedOption?: string;
    /** Work run before this button closes the dialog. A thrown error is shown and the dialog stays open. */
    submit?: { button: string; run(value: string, isOpen: () => boolean): Promise<void> };
    /** Set by the model: why the last answer was refused. */
    error?: string;
    /** Set by the model while `submit` runs. */
    busy?: boolean;
}

const defaultInputDialogProps: InputDialogProps = {
    title: undefined,
    message: "",
    value: "",
    buttons: [dialogButton(DialogButton.ok), dialogButton(DialogButton.cancel)],
    selectAll: false,
    defaultButton: undefined,
};

export interface InputResult {
    value: string;
    button: string;
    buttonLabel: string;
    selectedOption?: string;
}

export class InputDialogModel extends TDialogModel<InputDialogProps, InputResult | undefined> {
    private running = false;
    /** Who raised this dialog, for the toast it may raise after it closed. */
    raiser: DialogRaiser;

    /** The single way a button answers. False: the dialog stays open, or was closed meanwhile. */
    press = async (buttonId: string): Promise<boolean> => {
        // Only the submit button waits for the running work. Any other button cancels, as Escape does.
        if (this.running) return buttonId === this.state.get().submit?.button ? false : this.close(undefined);
        const state = this.state.get();
        const selected = (state.buttons ?? []).map(normalizeDialogButton).find(({ id }) => id === buttonId);
        const value = state.value ?? "";
        const result: InputResult = {
            value,
            button: buttonId,
            buttonLabel: selected ? dialogButtonLabel(selected) : buttonId,
            selectedOption: state.selectedOption,
        };
        const submit = state.submit;
        if (!submit || buttonId !== submit.button || (!state.allowEmpty && !value.trim())) {
            return this.close(result);
        }
        this.running = true;
        this.state.update((s) => {
            s.busy = true;
            s.error = undefined;
        });
        try {
            await submit.run(value, () => this.isLive);
            return !this.isLive ? false : await this.close(result);
        } catch (error: unknown) {
            if (!this.isLive) void alertsBarModel.addAlert(errMessage(error), "warning", false, isHiddenFromAgents(this.raiser));
            else this.state.update((s) => { s.error = errMessage(error); });
            return false;
        } finally {
            this.running = false;
            this.state.update((s) => { s.busy = false; });
        }
    };

    /** Enter in the input. */
    submitDefault = (): void => {
        const state = this.state.get();
        if (!state.buttons?.length || (!state.allowEmpty && !state.value?.trim())) return;
        void this.press(state.defaultButton || normalizeDialogButton(state.buttons[0]).id);
    };

    setValue = (value: string) => {
        if (this.state.get().busy) return;
        this.state.update((s) => {
            s.value = value;
            s.error = undefined;
        });
    };

    setSelectedOption = (option: string) => {
        this.state.update((s) => {
            s.selectedOption = option;
        });
    };
}

export function showInputDialog(props: InputDialogProps, raiser?: DialogRaiser): Promise<InputResult | undefined> {
    const modelState = {
        ...defaultInputDialogProps,
        ...props,
    };
    modelState.buttons = modelState.buttons?.map(normalizeDialogButton);

    const model = new InputDialogModel(new TComponentState(modelState));
    model.raiser = raiser;
    return showDialog({
        viewId: inputDialogId,
        model,
        raiser,
    });
}
