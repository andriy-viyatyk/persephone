import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "../../api/dialogs/dialogs-state";
import { registerDialogView } from "../../api/dialogs/dialog-view-registry";
import { BoardPublishModel, type BoardPublishAction } from "./BoardPublishModel";
import { CatalogPublishDialogView } from "../../components/catalog-publish/CatalogPublishDialogView";
import { CatalogPublishModel, type CatalogPublishOutcomeDisplay, type CatalogPublishPolicy } from "../../components/catalog-publish/CatalogPublishModel";
import { t } from "../../../shared/i18n/t";

export const boardPublishDialogId = Symbol("boardPublishDialog");

export class BoardPublishDialogModel extends TDialogModel<{ publisher: CatalogPublishModel }, void> {
    constructor(publisher: CatalogPublishModel) { super(new TComponentState({ publisher })); }
    closeDialog = (): void => { void this.close(undefined); };
}

registerDialogView(boardPublishDialogId, CatalogPublishDialogView);

function boardPolicy(coordinator: BoardPublishModel, action: BoardPublishAction): CatalogPublishPolicy {
    const state = () => coordinator.state.get();
    const actionName = () => state().action;
    return {
        get title() { return t(`board.${actionName()}`); },
        get kindLabel() { return t("board.boardKind"); },
        dataNamePrefix: "board-publish-",
        get submitLabel() { return state().identityRequired ? t("board.gitIdentitySaveRetry") : t(`board.${actionName()}`); },
        sourceSelectName: "board-publish-source",
        versionPrompt: t("board.releaseVersionPlaceholder"),
        noSourcesText: t("board.publishNoSources"),
        reviewSummaryText: (count: number) => t("board.publishLocalChanges", { count }),
        workingText: t("board.publishWorking"),
        identityNotice: t("board.gitIdentityGlobalNotice"),
        versionWarning: t("board.releaseCurrentVersionInvalid"),
        pushMessagePlaceholder: t("board.pushMessagePlaceholder", { id: coordinator.boardId ?? "" }),
        releaseNotesPlaceholder: t("board.releaseNotesPlaceholder"),
        get defaultPath() { return coordinator.catalogPath; },
        getState: () => {
            const current = state();
            return { action: current.action, sources: current.sources.map((source) => ({ key: source.key, label: source.label })),
                sourceKey: current.sourceKey, files: current.files, changed: current.changed, selected: current.selected, version: current.version,
                notes: current.notes, message: current.message, pullRequest: current.pullRequest, loading: current.loading,
                busy: current.busy, error: current.error, outcome: current.outcome, identityRequired: current.identityRequired,
                identityName: current.identityName, identityEmail: current.identityEmail, versionSuggestionInvalid: current.versionSuggestionInvalid };
        },
        subscribe: (listener) => coordinator.state.subscribe(listener),
        open: () => coordinator.open(action), selectSource: (key) => coordinator.selectSource(key),
        setSelected: (path, checked) => coordinator.setSelected(path, checked),
        setVersion: coordinator.setVersion, setNotes: coordinator.setNotes, setMessage: coordinator.setMessage,
        setPullRequest: coordinator.setPullRequest, setIdentityName: coordinator.setIdentityName, setIdentityEmail: coordinator.setIdentityEmail,
        submit: async () => { await coordinator.submit(); }, retryAsPullRequest: async () => { coordinator.setPullRequest(true); await coordinator.submit(); },
        configureIdentityAndRetry: () => coordinator.configureIdentityAndRetry(),
        dataNames: {
            dialog: "board-publish-dialog", file: "board-publish-file", version: "board-release-version", notes: "board-release-notes",
            message: "board-push-message", pullRequest: "board-publish-pull-request", error: "board-publish-error",
            outcome: "board-publish-outcome", cancel: "board-publish-cancel", progress: "board-publish-progress",
            submit: `board-info-${action}`, openPullRequest: "board-publish-open-pull-request", retry: "board-publish-retry-pull-request",
            gitName: "board-git-name", gitEmail: "board-git-email",
        },
        outcomeText: (outcome): CatalogPublishOutcomeDisplay => {
            const result = outcome as NonNullable<ReturnType<typeof state>["outcome"]>;
            if (!result) return { text: "", kind: "refused" };
            const display = result.kind === "done" ? t("board.publishDone")
                : result.kind === "conflict" ? t("board.publishConflict", { remote: result.remote.join(", ") || t("board.none"), local: result.local.join(", ") || t("board.none") })
                    : result.kind === "refused" ? t("board.publishRefused")
                        : t("board.publishPullRequestCreated", { branch: result.branch, detail: result.url ?? result.reason ?? "" });
            const url = result.kind === "pull-request" ? result.url : undefined;
            const notUpdated = result.kind === "pull-request" && result.manifestWarning
                ? t("board.publishManifestNotUpdated", { detail: result.manifestWarning, version: state().version }) : undefined;
            const guidance = result.kind === "conflict" ? t("board.publishConflictGuidance")
                : actionName() === "release" && result.kind === "pull-request"
                    ? [notUpdated, t("board.releasePullRequestGuidance", { version: state().version })].filter(Boolean).join(" ")
                    : notUpdated;
            return { text: display, kind: result.kind, url, guidance };
        },
    };
}

export async function showBoardPublishDialog(publisher: BoardPublishModel, action: BoardPublishAction): Promise<void> {
    if (!publisher.beginDialog()) return;
    const model = new BoardPublishDialogModel(new CatalogPublishModel(boardPolicy(publisher, action)));
    // showDialog installs its own model.onClose to settle the dialog, so end the publisher's dialog when it settles.
    const result = showDialog({ viewId: boardPublishDialogId, model });
    void publisher.open(action);
    try { await result; } finally { publisher.endDialog(); }
}
