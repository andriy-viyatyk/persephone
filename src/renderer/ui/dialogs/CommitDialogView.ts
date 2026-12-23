import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { InputView } from "../../uikit/Input/InputView";
import { TextareaView } from "../../uikit/Textarea/TextareaView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import {
    branchMissing,
    actionButtonLabelKey,
    type CommitDialogModel,
} from "../../api/dialogs/CommitDialog";
import { DialogButton, builtInDialogButtonLabel } from "../../api/dialogs/dialog-buttons";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Textarea/Textarea.css";

function commitButtons(model: CommitDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    const canCommit = !!state.message?.trim() && !branchMissing(state);
    const branchChanged = !!state.branch?.trim() && state.branch.trim() !== (state.originalBranch ?? "");
    return (state.buttons ?? ["Commit", "Cancel"]).map((button) => {
        const cancel = button === DialogButton.cancel;
        const key = cancel ? undefined : actionButtonLabelKey(button, branchChanged);
        const label = key ? t(key) : builtInDialogButtonLabel(button) ?? button;
        return {
            id: button,
            label,
            cancel,
            disabled: !cancel && (!canCommit || !!state.committing),
            onClick: cancel
                ? () => { void model.close(undefined); }
                : () => { void model.submit(button, label); },
        };
    });
}

export class CommitDialogView extends VanillaView<DialogViewProps> {
    private readonly model: CommitDialogModel;
    private readonly frame: DialogFrameView;
    private readonly branchInput: InputView;
    private readonly nameInput: InputView;
    private readonly emailInput: InputView;
    private readonly messageInput: TextareaView;

    public constructor(props: DialogViewProps) {
        const model = props.model as CommitDialogModel;
        const state = model.state.get();
        const branchInput = new InputView({
            name: "commit-branch",
            value: state.branch ?? "",
            onChange: model.setBranch,
            invalid: branchMissing(state),
            placeholder: t("dialogs.commitBranchPlaceholder"),
        });
        const nameInput = new InputView({
            name: "commit-author-name",
            value: state.name ?? "",
            onChange: model.setName,
            placeholder: t("dialogs.commitNamePlaceholder"),
        });
        const emailInput = new InputView({
            name: "commit-author-email",
            value: state.email ?? "",
            onChange: model.setEmail,
            placeholder: t("dialogs.commitEmailPlaceholder"),
        });
        const messageInput = new TextareaView({
            name: "commit-message",
            value: state.message ?? "",
            onChange: model.setMessage,
            placeholder: t("dialogs.commitMessagePlaceholder"),
            minHeight: 120,
            maxHeight: 300,
        });
        const bodyPanel = createPanelElement(
            { direction: "column", paddingX: "xxl", paddingTop: "xl", paddingBottom: "sm", gap: "md" },
            [
                createPanelElement(
                    { direction: "row", gap: "sm", align: "center" },
                    [
                        createTextElement(t("dialogs.commitBranchLabel"), { color: "light", nowrap: true }),
                        createPanelElement({ flex: 1 }, [branchInput.root]),
                    ],
                ),
                createPanelElement(
                    { direction: "row", gap: "sm", align: "center" },
                    [
                        createTextElement(t("dialogs.commitAuthorLabel"), { color: "light", nowrap: true }),
                        createPanelElement({ flex: 1 }, [nameInput.root]),
                        createPanelElement({ flex: 1 }, [emailInput.root]),
                    ],
                ),
                messageInput.root,
            ],
        );
        const frame = new DialogFrameView({
            name: "commit-dialog",
            title: state.title ?? t("dialogs.commitTitle"),
            icon: "git",
            width: 520,
            body: bodyPanel,
            views: [branchInput, nameInput, emailInput, messageInput],
            buttons: commitButtons(model),
            onCancel: () => { void model.close(undefined); },
            onKeyDown: model.handleKeyDown,
            initialFocus: () => messageInput.root,
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.branchInput = branchInput; // the inputs are owned by the frame
        this.nameInput = nameInput;
        this.emailInput = emailInput;
        this.messageInput = messageInput;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.branch ?? "", (branch) => {
            this.branchInput.update({
                name: "commit-branch",
                value: branch,
                onChange: this.model.setBranch,
                invalid: branchMissing({ branch, originalBranch: this.model.state.get().originalBranch }),
                placeholder: t("dialogs.commitBranchPlaceholder"),
            });
            this.frame.setButtons(commitButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.name ?? "", (name) => {
            this.nameInput.update({
                name: "commit-author-name",
                value: name,
                onChange: this.model.setName,
                placeholder: t("dialogs.commitNamePlaceholder"),
            });
        });
        this.bind(this.model.state, (state) => state.email ?? "", (email) => {
            this.emailInput.update({
                name: "commit-author-email",
                value: email,
                onChange: this.model.setEmail,
                placeholder: t("dialogs.commitEmailPlaceholder"),
            });
        });
        this.bind(this.model.state, (state) => state.message ?? "", (message) => {
            this.messageInput.update({
                name: "commit-message",
                value: message,
                onChange: this.model.setMessage,
                placeholder: t("dialogs.commitMessagePlaceholder"),
                minHeight: 120,
                maxHeight: 300,
            });
            this.frame.setButtons(commitButtons(this.model));
        });
        this.bind(this.model.state, (state) => state.buttons, () => this.frame.setButtons(commitButtons(this.model)));
        this.bind(this.model.state, (state) => state.committing ?? false, () => {
            this.frame.setButtons(commitButtons(this.model));
        });
    }
}
