import { showDialog } from "./dialogs-state";
import type { DialogRaiser } from "./agent-visibility";
import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";

export const passwordDialogId = Symbol("passwordDialog");

export interface PasswordDialogProps {
    mode: "encrypt" | "decrypt" | "change";
    /** Optional explanatory text shown above the password field. */
    message?: string;
}

export interface PasswordDialogState extends PasswordDialogProps {
    password: string;
    confirm: string;
    error: string;
}

const defaultPasswordDialogProps: PasswordDialogState = {
    mode: "decrypt",
    password: "",
    confirm: "",
    error: "",
};

export class PasswordDialogModel extends TDialogModel<PasswordDialogState, string> {
    setPassword = (password: string) => {
        this.state.update((state) => { state.password = password; state.error = ""; });
    };

    setConfirm = (confirm: string) => {
        this.state.update((state) => { state.confirm = confirm; state.error = ""; });
    };

    setError = (error: string) => {
        this.state.update((state) => { state.error = error; });
    };

    submit = () => {
        const { password, confirm, mode } = this.state.get();
        if (!password) {
            this.setError("password-empty");
            return;
        }
        if (mode !== "decrypt" && password !== confirm) {
            this.setError("password-mismatch");
            return;
        }
        void this.close(password);
    };
}

export function showPasswordDialog(
    props?: Partial<PasswordDialogProps>,
    raiser?: DialogRaiser,
): Promise<string | undefined> {
    const modelState = {
        ...defaultPasswordDialogProps,
        ...props,
    };

    const model = new PasswordDialogModel(new TComponentState(modelState));
    return showDialog({
        viewId: passwordDialogId,
        model,
        raiser,
    });
}
