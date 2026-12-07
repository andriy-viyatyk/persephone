import type { DialogViewProps } from "../../../api/dialogs/dialog-view-registry";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { DialogContentView } from "../../../uikit/Dialog/DialogContentView";
import { DialogView } from "../../../uikit/Dialog/DialogView";
import { CheckboxView } from "../../../uikit/Checkbox/CheckboxView";
import { InputView } from "../../../uikit/Input/InputView";
import { TextareaView } from "../../../uikit/Textarea/TextareaView";
import { SelectView } from "../../../uikit/Select/SelectView";
import type { IListBoxItem } from "../../../uikit/ListBox/types";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import type { BoardPublishDialogModel } from "../BoardPublishDialog";
import { t } from "../../../../shared/i18n/t";
import { openExternal } from "../../../api/shell/shell-calls";
import "../../../uikit/Button/Button.css";
import "../../../uikit/Checkbox/Checkbox.css";
import "../../../uikit/Dialog/Dialog.css";
import "../../../uikit/Input/Input.css";
import "../../../uikit/Select/Select.css";
import "../../../uikit/Textarea/Textarea.css";
import "./BoardPublishDialog.css";

export class BoardPublishDialogView extends VanillaView<DialogViewProps> {
    private readonly dialogModel: BoardPublishDialogModel;
    private content?: DialogContentView;
    private dialog?: DialogView;
    private readonly dynamicChildren: VanillaView<unknown>[] = [];

    constructor(props: DialogViewProps) {
        const dialogModel = props.model as BoardPublishDialogModel;
        const shell = new DialogView({ name: "board-publish-dialog", children: document.createElement("div"),
            onEscape: dialogModel.closeDialog, onBackdropClick: dialogModel.closeDialog });
        super(props, shell.root);
        this.dialogModel = dialogModel;
        this.dialog = this.child(shell);
    }

    protected onMount(): void {
        this.own(this.dialogModel.state.get().publisher.state.subscribe(() => this.render()));
        this.render();
        this.dialog?.mount();
    }

    private render(): void {
        const active = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement)
            ? document.activeElement.dataset.name : undefined;
        const selection = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
            ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : undefined;
        this.clearDynamicChildren();
        const publisher = this.dialogModel.state.get().publisher;
        const state = publisher.state.get();
        const body = createPanelElement({ direction: "column", gap: "md", padding: "lg" });
        if (state.action === "publish") {
            const sourceSelect = new SelectView<IListBoxItem>({ name: "board-publish-source",
                items: state.sources.map((source) => ({ value: source.key, label: source.label })),
                value: state.sources.find((source) => source.key === state.sourceKey)
                    ? { value: state.sourceKey, label: state.sources.find((source) => source.key === state.sourceKey)?.label ?? "" } : null,
                disabled: state.busy || state.loading, onChange: (item) => { void publisher.selectSource(String(item.value)); },
            });
            body.append(this.addControl(sourceSelect).root);
            if (state.sources.length === 0) body.append(createTextElement(t("board.publishNoSources"), { size: "sm", color: "warning" }));
            body.append(createTextElement(t("board.publishFixedPath", { path: publisher.catalogPath ?? "" }), { size: "sm" }));
        }
        if (state.loading) body.append(createTextElement(t("board.publishLoading"), { size: "sm", color: "light" }));
        if (state.action !== "publish" && state.files.length) {
            body.append(createTextElement(t("board.publishLocalChanges", { count: state.files.length }), { size: "sm" }));
        }
        const files = createPanelElement({ direction: "column", gap: "xs" });
        for (const file of state.files) {
            const row = document.createElement("label"); row.dataset.name = "board-publish-file-row"; row.className = "board-publish-file-row";
            const checkbox = new CheckboxView({ name: "board-publish-file", checked: state.selected.includes(file.path), disabled: state.busy,
                children: file.path, onChange: (checked) => publisher.setSelected(file.path, checked) });
            const label = document.createElement("span"); label.textContent = `${file.path}${file.kind === "directory" ? "/" : ""}`;
            row.append(this.addControl(checkbox).root, label); files.append(row);
        }
        if (state.files.length) body.append(files);
        if (state.action !== "publish") {
            const message = state.action === "release"
                ? new TextareaView({ name: "board-release-notes", value: state.notes, disabled: state.busy, placeholder: t("board.releaseNotesPlaceholder"), onChange: publisher.setNotes })
                : new InputView({ name: "board-push-message", value: state.message, disabled: state.busy, placeholder: t("board.pushMessagePlaceholder", { id: publisher.boardId ?? "" }), onChange: publisher.setMessage });
            body.append(this.addControl(message).root);
            if (state.action === "release") {
                const version = new InputView({ name: "board-release-version", value: state.version, placeholder: t("board.releaseVersionPlaceholder"), disabled: state.busy,
                    onChange: publisher.setVersion }); body.append(this.addControl(version).root);
                if (state.versionSuggestionInvalid) body.append(createTextElement(t("board.releaseCurrentVersionInvalid"), { size: "sm", color: "warning" }));
            }
        }
        const pullCheckbox = new CheckboxView({ name: "board-publish-pull-request", checked: state.pullRequest, disabled: state.busy,
            children: t("board.publishPullRequest"), onChange: publisher.setPullRequest }); body.append(this.addControl(pullCheckbox).root);
        if (state.identityRequired) {
            body.append(this.identityField("board-git-name", t("board.gitName"), state.identityName, publisher.setIdentityName));
            body.append(this.identityField("board-git-email", t("board.gitEmail"), state.identityEmail, publisher.setIdentityEmail));
            body.append(createTextElement(t("board.gitIdentityGlobalNotice"), { size: "sm", color: "light" }));
        }
        if (state.error) { const error = createTextElement(state.error, { size: "sm", color: "warning" }); error.dataset.name = "board-publish-error"; body.append(error); }
        if (state.outcome) {
            const outcome = state.outcome;
            const message = outcome.kind === "done" ? t("board.publishDone")
                : outcome.kind === "conflict" ? t("board.publishConflict", { remote: outcome.remote.join(", ") || t("board.none"), local: outcome.local.join(", ") || t("board.none") })
                    : outcome.kind === "refused" ? t("board.publishRefused")
                        : t("board.publishPullRequestCreated", { branch: outcome.branch, detail: outcome.url ?? outcome.reason ?? "" });
            const result = createTextElement(message, { size: "sm", color: outcome.kind === "done" ? "success" : "warning" });
            result.dataset.name = "board-publish-outcome"; body.append(result);
            const pullRequestUrl = outcome.kind === "pull-request" ? outcome.url : undefined;
            if (pullRequestUrl) {
                const link = new ButtonView({ name: "board-publish-open-pull-request", variant: "link", children: t("board.openPullRequest"),
                    onClick: () => { void openExternal(pullRequestUrl); } });
                body.append(this.addButton(link).root);
            }
            if (outcome.kind === "conflict") body.append(createTextElement(t("board.publishConflictGuidance"), { size: "sm" }));
            if (outcome.kind === "refused") {
                const retry = new ButtonView({ name: "board-publish-retry-pull-request", variant: "link", children: t("board.retryAsPullRequest"),
                    onClick: () => { publisher.setPullRequest(true); void publisher.submit(); } });
                body.append(this.addButton(retry).root);
            }
            if (state.action === "release" && outcome.kind === "pull-request") body.append(createTextElement(t("board.releasePullRequestGuidance", { version: state.version }), { size: "sm" }));
        }
        const controls = createPanelElement({ direction: "row", justify: "end", gap: "sm" });
        if (state.busy) {
            const progress = createTextElement(t("board.publishWorking"), { size: "sm", color: "light" });
            progress.dataset.name = "board-publish-progress"; controls.append(progress);
        }
        const cancel = new ButtonView({ name: "board-publish-cancel", children: t("dialogs.buttonCancel"), onClick: this.dialogModel.closeDialog });
        const submit = new ButtonView({ name: `board-info-${state.action}`, variant: "primary", disabled: state.busy || state.loading || (state.action === "publish" && !state.sourceKey),
            children: state.busy ? t("board.publishWorking") : state.identityRequired ? t("board.gitIdentitySaveRetry") : t(`board.${state.action}`),
            onClick: () => { void (state.identityRequired ? publisher.configureIdentityAndRetry() : publisher.submit()); } });
        const cancelView = this.addButton(cancel); const submitView = this.addButton(submit);
        controls.append(cancelView.root, submitView.root); body.append(controls);
        const content = new DialogContentView({ title: t(`board.${state.action}`), onClose: this.dialogModel.closeDialog,
            width: 650, maxHeight: "80vh", children: body });
        if (this.content) this.releaseChild(this.content);
        this.content = this.child(content);
        this.dialog?.root.replaceChildren(this.content.root);
        this.content.mount();
        if (active) {
            const next = this.root.querySelector<HTMLElement>(`[data-name="${active}"]`);
            next?.focus();
            if (selection && (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement)) {
                next.setSelectionRange(selection.start, selection.end);
            }
        }
    }

    private identityField(name: string, label: string, value: string, onChange: (value: string) => void): HTMLElement {
        const field = document.createElement("label"); field.className = "board-publish-field";
        const title = document.createElement("span"); title.textContent = label;
        const input = new InputView({ name, value, onChange }); field.append(title, this.addControl(input).root); return field;
    }

    private addButton(button: ButtonView): ButtonView {
        const child = this.child(button);
        this.dynamicChildren.push(child);
        child.mount();
        return child;
    }

    private addControl<T extends VanillaView<unknown>>(control: T): T {
        const child = this.child(control);
        this.dynamicChildren.push(child);
        child.mount();
        return child;
    }

    private clearDynamicChildren(): void {
        for (const child of this.dynamicChildren.splice(0)) this.releaseChild(child);
    }
}
