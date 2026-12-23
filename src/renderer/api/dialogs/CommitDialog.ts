import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "./dialogs-state";
import { DialogButton } from "../../api/dialogs/dialog-buttons";

export const commitDialogId = Symbol("commitDialog");

export interface CommitDialogProps {
    title?: string;
    branch?: string;
    originalBranch?: string;
    message?: string;
    name?: string;
    email?: string;
    buttons?: string[];
    committing?: boolean;
}

/** A commit needs a branch name, except on a detached HEAD, where an empty name keeps it detached. */
export function branchMissing(state: Pick<CommitDialogProps, "branch" | "originalBranch">): boolean {
    return !!state.originalBranch && !state.branch?.trim();
}

export type CommitAction = (result: CommitResult) => Promise<boolean>;

const defaultCommitDialogProps: CommitDialogProps = {
    title: undefined,
    branch: undefined,
    message: "",
    name: "",
    email: "",
    buttons: [DialogButton.commit, DialogButton.cancel],
};

export interface CommitResult {
    message: string;
    name: string;
    email: string;
    branch: string;
    button: string;
    buttonLabel: string;
}

export class CommitDialogModel extends TDialogModel<CommitDialogProps, CommitResult | undefined> {
    onAction?: CommitAction;

    handleKeyDown = (event: KeyboardEvent) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            const state = this.state.get();
            const action = state.buttons?.find((button) => button !== DialogButton.cancel) ?? DialogButton.commit;
            void this.submit(action);
        }
    };

    setMessage = (value: string) => this.state.update((state) => { state.message = value; });
    setName = (value: string) => this.state.update((state) => { state.name = value; });
    setEmail = (value: string) => this.state.update((state) => { state.email = value; });
    setBranch = (value: string) => this.state.update((state) => { state.branch = value; });

    canClose = async (result?: CommitResult): Promise<boolean> => {
        if (!this.isLive) return false;
        if (!result || !this.onAction) return true;
        return this.onAction(result);
    };

    submit = async (button: string, buttonLabel = button) => {
        const state = this.state.get();
        if (state.committing || !state.message?.trim() || branchMissing(state)) return;
        this.state.update((draft) => { draft.committing = true; });
        const closed = await this.close({
            message: state.message ?? "",
            name: state.name ?? "",
            email: state.email ?? "",
            branch: state.branch ?? "",
            button,
            buttonLabel,
        });
        if (!this.isLive) return;
        if (!closed) this.state.update((draft) => { draft.committing = false; });
    };
}

/** The message of an action button that creates a branch first; otherwise the button keeps its own label. */
export function actionButtonLabelKey(button: string, branchChanged: boolean):
    "dialogs.commitCreateBranch" | "dialogs.commitPush" | undefined {
    if (!branchChanged) return undefined;
    if (button === DialogButton.commit) return "dialogs.commitCreateBranch";
    if (button === DialogButton.commitAndPush) return "dialogs.commitPush";
    return undefined;
}

export function showCommitDialog(
    props: CommitDialogProps & { onAction?: CommitAction },
): Promise<CommitResult | undefined> {
    const { onAction, ...rest } = props;
    const modelState = {
        ...defaultCommitDialogProps,
        ...rest,
        originalBranch: rest.branch,
    };

    const model = new CommitDialogModel(new TComponentState(modelState));
    model.onAction = onAction;
    return showDialog({
        viewId: commitDialogId,
        model,
    });
}
