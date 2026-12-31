import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createDialogScrollBody, DialogContentView } from "../../uikit/Dialog/DialogContentView";
import { DialogView } from "../../uikit/Dialog/DialogView";
import { CheckboxView } from "../../uikit/Checkbox/CheckboxView";
import { InputView } from "../../uikit/Input/InputView";
import { Textarea } from "@persephone-ui/core";
import { nameElement } from "../../uikit/shared/name-element";
import { SelectView } from "../../uikit/Select/SelectView";
import type { IListBoxItem } from "../../uikit/ListBox/types";
import { VanillaView, type IMountableView } from "../../uikit/shared/vanilla-view";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import type { CatalogPublishDialogModel } from "./CatalogPublishDialog";
import { t } from "../../../shared/i18n/t";
import { openExternal } from "../../api/shell/shell-calls";
import { isHttpUrl } from "../../content/link-utils";
import "../../uikit/Dialog/Dialog.css";
import "../../uikit/Select/Select.css";
import "./CatalogPublishDialog.css";

const CHANGE_LABEL_KEYS = {
    modified: "board.publishFileModified",
    deleted: "board.publishFileDeleted",
    kept: "board.publishFileKept",
} as const;

/** One catalog review and operation dialog. Feature-specific behavior and copy come from its policy. */
export class CatalogPublishDialogView extends VanillaView<DialogViewProps> {
    private readonly dialogModel: CatalogPublishDialogModel;
    private dialog?: DialogView;
    private content?: DialogContentView;
    private readonly dynamicChildren: IMountableView[] = [];
    private renderedState?: string;
    private shownError?: string;
    private shownOutcome?: string;

    constructor(props: DialogViewProps) {
        const model = props.model as CatalogPublishDialogModel;
        const publisher = model.state.get().publisher;
        const shell: DialogView = new DialogView({ name: publisher.policy.dataNames.dialog, children: document.createElement("div"),
            onEscape: model.closeDialog, onBackdropClick: model.closeDialog,
            // Not the first field: the source Select opens its list on focus.
            initialFocus: () => shell.root.querySelector<HTMLElement>(`[data-name="${publisher.policy.dataNames.cancel}"]`) });
        super(props, shell.root);
        this.dialogModel = model;
        this.dialog = this.child(shell);
    }

    protected onMount(): void {
        const publisher = this.dialogModel.state.get().publisher;
        this.own(publisher.subscribe(() => this.render()));
        this.render();
        this.dialog?.mount();
    }

    private render(): void {
        // A rebuild would move the caret to the start of the notes, and the textarea already shows its own text.
        const rest = JSON.stringify({ ...this.dialogModel.state.get().publisher.policy.getState(), notes: undefined });
        if (this.content && rest === this.renderedState) return;
        this.renderedState = rest;
        // The name of an input or a checkbox is on the element around it.
        const activeControl = document.activeElement && this.root.contains(document.activeElement)
            ? document.activeElement.closest<HTMLElement>("[data-name]") : null;
        const active = activeControl && activeControl !== this.root ? activeControl.dataset.name : undefined;
        // Every file checkbox has the same name: remember which one of them it is.
        const activeIndex = active ? [...this.root.querySelectorAll(`[data-name="${active}"]`)].indexOf(activeControl as HTMLElement) : 0;
        const selection = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
            ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : undefined;
        const hadFocus = this.root.contains(document.activeElement);
        // The rebuild below would jump to the top.
        const scrollTop = this.content?.root.querySelector('[data-part="scroll-body"]')?.scrollTop ?? 0;
        this.clearChildren();
        const publisher = this.dialogModel.state.get().publisher;
        const policy = publisher.policy;
        const state = publisher.state;
        const action = state.action;
        const names = policy.dataNames;
        const body = createPanelElement({ direction: "column", gap: "md", padding: "lg" });

        if (action === "publish") {
            const select = new SelectView<IListBoxItem>({ name: policy.sourceSelectName,
                items: state.sources.map((source) => ({ value: source.key, label: source.label })),
                value: state.sources.find((source) => source.key === state.sourceKey)
                    ? { value: state.sourceKey, label: state.sources.find((source) => source.key === state.sourceKey)?.label ?? "" } : null,
                disabled: state.busy || state.loading, onChange: (item) => { void publisher.selectSource(String(item.value)); },
            });
            body.append(this.control(select).root);
            if (!state.sources.length && policy.noSourcesText) body.append(createTextElement(policy.noSourcesText, { size: "sm", color: "warning" }));
            if (policy.defaultPath) body.append(createTextElement(t("board.publishFixedPath", { path: policy.defaultPath }), { size: "sm" }));
        }
        if (state.loading) body.append(createTextElement(t("board.publishLoading"), { size: "sm", color: "light" }));
        if (action !== "publish" && state.files.length && policy.reviewSummaryText) {
            body.append(createTextElement(policy.reviewSummaryText(state.files.length), { size: "sm" }));
        }
        const files = createPanelElement({ direction: "column", gap: "xs" });
        for (const file of state.files) {
            const row = document.createElement("div");
            row.dataset.name = `${policy.dataNamePrefix}file-row`;
            if (policy.fileRowType) row.dataset.type = policy.fileRowType;
            row.className = "catalog-publish-file-row";
            const checkbox = new CheckboxView({ name: names.file, checked: state.selected.includes(file.path), disabled: state.busy,
                children: `${file.path}${file.kind === "directory" ? "/" : ""}`, onChange: (checked) => publisher.setSelected(file.path, checked) });
            row.append(this.control(checkbox).root);
            files.append(row);
        }
        if (state.files.length) body.append(files);
        if (action !== "publish" && state.changed?.length) {
            body.append(createTextElement(t("board.publishTrackedChanges", { count: state.changed.length }), { size: "sm" }));
            const changes = createPanelElement({ direction: "column", gap: "xs" });
            for (const entry of state.changed) {
                const row = document.createElement("div");
                row.dataset.name = `${policy.dataNamePrefix}changed-row`;
                row.dataset.type = "catalog-publish-changed-row";
                row.dataset.change = entry.change;
                row.className = "catalog-publish-changed-row";
                const label = document.createElement("span");
                label.textContent = entry.path;
                const change = createTextElement(t(CHANGE_LABEL_KEYS[entry.change]), { size: "sm", color: "light" });
                row.append(label, change);
                changes.append(row);
            }
            body.append(changes);
        }

        if (action === "push") {
            const message = new InputView({ name: names.message, value: state.message ?? "", disabled: state.busy,
                placeholder: policy.pushMessagePlaceholder ?? policy.versionPrompt, onChange: (value) => publisher.setMessage(value) });
            body.append(this.control(message).root);
        } else {
            const version = new InputView({ name: names.version, value: state.version, disabled: state.busy,
                placeholder: policy.versionPrompt, onChange: (value) => publisher.setVersion(value) });
            body.append(this.control(version).root);
            if (state.versionSuggestionInvalid && policy.versionWarning) body.append(createTextElement(policy.versionWarning, { size: "sm", color: "warning" }));
            if (action === "release") {
                const notes = nameElement(new Textarea({ value: state.notes, disabled: state.busy,
                    placeholder: policy.releaseNotesPlaceholder ?? policy.versionPrompt, onChange: (value) => publisher.setNotes(value) }), "textarea", names.notes);
                body.append(this.control(notes).root);
            }
        }
        const pullRequest = new CheckboxView({ name: names.pullRequest, checked: state.pullRequest, disabled: state.busy,
            children: t("board.publishPullRequest"), onChange: (checked) => publisher.setPullRequest(checked) });
        body.append(this.control(pullRequest).root);
        if (state.identityRequired) {
            body.append(this.identityField(names.gitName, t("board.gitName"), state.identityName ?? "", (value) => publisher.setIdentityName(value)));
            body.append(this.identityField(names.gitEmail, t("board.gitEmail"), state.identityEmail ?? "", (value) => publisher.setIdentityEmail(value)));
            if (policy.identityNotice) body.append(createTextElement(policy.identityNotice, { size: "sm", color: "light" }));
        }
        if (state.error) {
            const error = createTextElement(state.error, { size: "sm", color: "warning" });
            error.dataset.name = names.error;
            body.append(error);
        }
        if (state.outcome) {
            const outcome = policy.outcomeText(state.outcome);
            const result = createTextElement(outcome.text, { size: "sm", color: outcome.kind === "done" ? "success" : "warning" });
            result.dataset.name = names.outcome;
            body.append(result);
            if (outcome.url) {
                const link = new ButtonView({ name: names.openPullRequest, children: t("board.openPullRequest"), onClick: () => { const url = outcome.url as string; if (isHttpUrl(url)) void openExternal(url); } });
                body.append(this.button(link).root);
            }
            if (outcome.guidance) body.append(createTextElement(outcome.guidance, { size: "sm" }));
            if (outcome.kind === "refused") {
                const retry = new ButtonView({ name: names.retry, children: t("board.retryAsPullRequest"), onClick: () => { void publisher.retryAsPullRequest(); } });
                body.append(this.button(retry).root);
            }
        }
        const controls = createPanelElement({ direction: "row", justify: "end", gap: "sm" });
        if (policy.workingText && state.busy) {
            const progress = createTextElement(policy.workingText, { size: "sm", color: "light" });
            progress.dataset.name = names.progress;
            controls.append(progress);
        }
        const cancel = new ButtonView({ name: names.cancel, children: t("dialogs.buttonCancel"), disabled: state.busy, onClick: this.dialogModel.closeDialog });
        // What was sent is not sent again; "refused" and "conflict" can be tried again.
        const sent = state.outcome ? ["done", "pull-request"].includes(policy.outcomeText(state.outcome).kind) : false;
        const submit = new ButtonView({ name: names.submit, variant: "primary", disabled: state.busy || state.loading || sent || (action === "publish" && !state.sourceKey),
            children: state.busy ? t("board.publishWorking") : policy.submitLabel, onClick: () => { void (state.identityRequired ? publisher.configureIdentityAndRetry() : publisher.submit()); } });
        controls.append(this.button(cancel).root, this.button(submit).root);
        controls.dataset.part = "dialog-actions";
        body.append(controls);
        const content = new DialogContentView({ title: policy.title, onClose: this.dialogModel.closeDialog, width: 650, maxHeight: "80vh", children: createDialogScrollBody([body]) });
        if (this.content) this.releaseChild(this.content);
        this.content = this.child(content);
        this.dialog?.root.replaceChildren(this.content.root);
        this.content.mount();
        if (active) {
            const control = this.root.querySelectorAll<HTMLElement>(`[data-name="${active}"]`)[activeIndex];
            const next = control?.querySelector("input") ?? control;
            next?.focus();
            if (selection && (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement)) next.setSelectionRange(selection.start, selection.end);
        }
        // The focused control may now be gone or disabled; keep Escape and Tab inside the dialog.
        if (hadFocus && !this.root.contains(document.activeElement)) this.root.focus();
        // After the focus restore, which scrolls to the focused control.
        const scroll = this.root.querySelector('[data-part="scroll-body"]');
        if (scroll) scroll.scrollTop = scrollTop;
        const outcome = state.outcome ? JSON.stringify(state.outcome) : undefined;
        const news = state.error && state.error !== this.shownError ? names.error
            : outcome && outcome !== this.shownOutcome ? names.outcome : undefined;
        this.shownError = state.error;
        this.shownOutcome = outcome;
        if (news) this.root.querySelector(`[data-name="${news}"]`)?.scrollIntoView({ block: "nearest" });
    }

    private identityField(name: string, label: string, value: string, onChange: (value: string) => void): HTMLElement {
        const field = document.createElement("label"); field.className = "catalog-publish-field";
        const title = document.createElement("span"); title.textContent = label;
        const input = new InputView({ name, value, onChange }); field.append(title, this.control(input).root); return field;
    }
    private button(view: ButtonView): ButtonView { const child = this.track(view); child.mount(); return child; }
    private control<T extends IMountableView>(view: T): T { const child = this.track(view); child.mount(); return child; }
    private track<T extends IMountableView>(view: T): T { const child = this.child(view); this.dynamicChildren.push(child); return child; }
    private clearChildren(): void { for (const child of this.dynamicChildren.splice(0)) this.releaseChild(child); }
}
