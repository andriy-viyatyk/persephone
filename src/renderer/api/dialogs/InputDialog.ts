import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { isDialogSubmitKey } from "../../uikit/Dialog/dialog-keys";
import { alertsBarModel } from "../../uikit/Notification/AlertsBar";
import { errMessage } from "../../../shared/utils";
import { showDialog } from "./dialogs-state";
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

class InputDialogModel extends TDialogModel<InputDialogProps, InputResult | undefined> {
    private closed = false;
    private running = false;

    constructor(state: TComponentState<InputDialogProps>) {
        super(state);
        const close = this.close;
        this.close = (result) => {
            this.closed = true;
            return close(result);
        };
    }

    /** The single way a button answers. False: the dialog stays open, or was closed meanwhile. */
    press = async (buttonId: string): Promise<boolean> => {
        if (this.running) return false;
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
            await submit.run(value, () => !this.closed);
            return this.closed ? false : await this.close(result);
        } catch (error: unknown) {
            if (this.closed) void alertsBarModel.addAlert(errMessage(error), "warning");
            else this.state.update((s) => { s.error = errMessage(error); });
            return false;
        } finally {
            this.running = false;
            this.state.update((s) => { s.busy = false; });
        }
    };

    handleKeyDown = (e: KeyboardEvent) => {
        if (isDialogSubmitKey(e)) {
            e.preventDefault();
            const state = this.state.get();
            if (!state.buttons || state.buttons.length === 0 || (!state.allowEmpty && !state.value?.trim())) {
                return;
            }
            const buttons = (state.buttons ?? []).map(normalizeDialogButton);
            const defBt = state.defaultButton || buttons[0]?.id || DialogButton.ok;
            void this.press(defBt);
        }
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

export function showInputDialog(props: InputDialogProps) {
    const modelState = {
        ...defaultInputDialogProps,
        ...props,
    };
    modelState.buttons = modelState.buttons?.map(normalizeDialogButton);

    const model = new InputDialogModel(new TComponentState(modelState));
    return showDialog({
        viewId: inputDialogId,
        model,
    }) as Promise<InputResult | undefined>;
}
