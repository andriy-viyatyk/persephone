import type { CellContext } from "@persephone-ui/av-grid";
import { FileGridView } from "../../components/file-grid/FileGridView";
import type { FileGridProps, FileGridItem } from "../../components/file-grid/FileGrid";
import { gitStatusMarkup } from "../../components/git-tree/git-status-meta";
import { changePaths, resetDeletes } from "../../components/git-tree/git-change-paths";
import type { GitChangesState } from "../../components/git-tree/GitChangesModel";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { SpacerView } from "../../uikit/Spacer/SpacerView";
import { Splitter } from "@persephone-ui/core";
import { nameElement } from "../../uikit/shared/name-element";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import type { MenuItem } from "../../core/events/context-menu";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { showCommitDialog } from "../../api/dialogs/CommitDialog";
import type { GitFileChange } from "../../../ipc/git-ipc";
import { createGitReadErrorLine } from "../../components/git-tree/git-read-error-line";
import { t } from "../../../shared/i18n/t";
import { GitTreeEditorModel } from "./GitTreeEditorModel";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";
import "../../uikit/Spacer/Spacer.css";

export interface GitChangesViewProps {
    model: GitTreeEditorModel;
}

/** Native working-tree status body for the merged Git secondary view. */
export class GitChangesView extends VanillaView<GitChangesViewProps> {
    private model: GitTreeEditorModel;
    private layoutHost: HTMLDivElement | undefined;
    private unavailableHost: HTMLDivElement | undefined;
    private stagedPanel: HTMLDivElement | undefined;
    private unstagedGrid: FileGridView | undefined;
    private stagedGrid: FileGridView | undefined;
    private commitButton: ButtonView | undefined;
    private stageButton: IconButtonView | undefined;
    private unstageButton: IconButtonView | undefined;
    private branch: string | undefined;
    private selUnstaged: GitFileChange[] = [];
    private selStaged: GitFileChange[] = [];
    private readonly errorLine = createGitReadErrorLine("git-changes-error");

    public constructor(props: GitChangesViewProps) {
        super(props, createPanelElement({
            name: "git-changes",
            direction: "column",
            flex: true,
            overflow: "hidden",
            width: "100%",
        }));
        this.model = props.model;
    }

    protected onMount(): void {
        const state = this.model.changes.state.get();
        this.unavailableHost = createPanelElement({ padding: "md" }, [
            createTextElement(t("git.gitUnavailable"), { color: "light" }),
        ]);
        this.layoutHost = createPanelElement({
            direction: "column",
            flex: true,
            overflow: "hidden",
            width: "100%",
        });
        this.root.append(this.unavailableHost, this.layoutHost);

        const unstagedPanel = createPanelElement({
            name: "git-changes-unstaged",
            direction: "column",
            flex: true,
            overflow: "hidden",
            minHeight: 60,
        });
        this.stagedPanel = createPanelElement({
            name: "git-changes-staged",
            direction: "column",
            overflow: "hidden",
            flex: "0 0 50%",
        });
        const stagedToolbar = createPanelElement({
            name: "git-changes-toolbar",
            direction: "row",
            align: "center",
            paddingX: "xs",
            paddingY: "xs",
            gap: "sm",
            shrink: false,
        });
        const stagedGridHost = createPanelElement({
            direction: "column",
            flex: true,
            height: 0,
            overflow: "hidden",
        });

        this.commitButton = this.child(new ButtonView(this.commitButtonProps(state.staged.length)));
        const toolbarSpacer = this.child(new SpacerView({}));
        this.stageButton = this.child(new IconButtonView(this.stageButtonProps()));
        this.unstageButton = this.child(new IconButtonView(this.unstageButtonProps()));
        stagedToolbar.append(
            this.commitButton.root,
            toolbarSpacer.root,
            this.stageButton.root,
            this.unstageButton.root,
        );

        this.unstagedGrid = this.child(new FileGridView(this.gridProps("unstaged", state.unstaged)));
        this.stagedGrid = this.child(new FileGridView(this.gridProps("staged", state.staged)));
        unstagedPanel.append(this.unstagedGrid.root);
        stagedGridHost.append(this.stagedGrid.root);

        const splitter = nameElement(this.child(new Splitter({ size: "50%", resizes: "after" })), "splitter", "git-changes-splitter");
        this.stagedPanel.append(stagedToolbar, stagedGridHost);
        this.layoutHost.append(this.errorLine.element, unstagedPanel, splitter.root, this.stagedPanel);

        this.commitButton.mount();
        toolbarSpacer.mount();
        this.stageButton.mount();
        this.unstageButton.mount();
        this.unstagedGrid.mount();
        this.stagedGrid.mount();
        splitter.mount();

        this.bind(
            this.model.changes.state,
            (changes) => ({
                unstaged: changes.unstaged,
                staged: changes.staged,
                gitOk: changes.gitOk,
                branch: changes.branch,
                error: changes.error,
            }),
            this.applyState,
        );
    }

    protected onUpdate(props: GitChangesViewProps): void {
        this.model = props.model;
        this.applyState(this.snapshot());
    }

    protected onDispose(): void {
        this.layoutHost = undefined;
        this.unavailableHost = undefined;
        this.stagedPanel = undefined;
        this.unstagedGrid = undefined;
        this.stagedGrid = undefined;
        this.commitButton = undefined;
        this.stageButton = undefined;
        this.unstageButton = undefined;
    }

    private snapshot(): Pick<GitChangesState, "unstaged" | "staged" | "gitOk" | "branch" | "error"> {
        const state = this.model.changes.state.get();
        return {
            unstaged: state.unstaged,
            staged: state.staged,
            gitOk: state.gitOk,
            branch: state.branch,
            error: state.error,
        };
    }

    private readonly applyState = (state: Pick<GitChangesState, "unstaged" | "staged" | "gitOk" | "branch" | "error">): void => {
        this.branch = state.branch;
        this.errorLine.set(state.error);
        this.unstagedGrid?.update(this.gridProps("unstaged", state.unstaged));
        this.stagedGrid?.update(this.gridProps("staged", state.staged));
        this.updateControls(state.staged.length);
        this.setUnavailable(!state.gitOk);
    };

    private setUnavailable(unavailable: boolean): void {
        if (!this.unavailableHost || !this.layoutHost) return;
        this.unavailableHost.hidden = !unavailable;
        this.unavailableHost.style.display = unavailable ? "" : "none";
        this.layoutHost.hidden = unavailable;
        this.layoutHost.style.display = unavailable ? "none" : "";
    }

    private gridProps(
        listKind: "unstaged" | "staged",
        changes: GitFileChange[],
    ): FileGridProps {
        const changeMap = new Map(changes.map((change) => [change.path, change]));
        const label = t(listKind === "unstaged" ? "git.unstaged" : "git.staged");
        const moveIcon = createIconElement(
            listKind === "unstaged" ? "filter-arrow-down" : "filter-arrow-up",
        );
        return {
            name: `git-changes-${listKind}`,
            label,
            items: changes.map((change) => ({
                filePath: change.path,
                title: change.path,
                status: change.status,
            })),
            onClick: (item) => {
                const change = changeMap.get(item.filePath);
                if (change) this.model.openChangeDiff(change, listKind);
            },
            onDoubleClick: (item) => {
                const change = changeMap.get(item.filePath);
                if (change) this.move(listKind, [change]);
            },
            onSelectionChange: (items) => this.setSelection(listKind, items, changeMap),
            getTrailing: (cell: CellContext<FileGridItem>) => {
                const change = changeMap.get(cell.row.filePath);
                return change ? gitStatusMarkup(change.status) : "";
            },
            getContextMenuItems: (selectedItems) => {
                const selected = selectedItems
                    .map((item) => changeMap.get(item.filePath))
                    .filter((change): change is GitFileChange => !!change);
                if (!selected.length) return [];
                const count = selected.length;
                const items: MenuItem[] = [{
                    id: listKind === "unstaged" ? "stage-files" : "unstage-files",
                    label: t(listKind === "unstaged" ? "git.stageFiles" : "git.unstageFiles", { count }),
                    icon: moveIcon,
                    onClick: () => this.move(listKind, selected),
                }];
                if (listKind === "unstaged") {
                    items.push({
                        id: "reset-files",
                        label: t("git.resetFiles", { count }),
                        icon: createIconElement("delete"),
                        startGroup: true,
                        onClick: () => void this.reset(selected),
                    });
                }
                return items;
            },
            compact: true,
        };
    }

    private setSelection(
        listKind: "unstaged" | "staged",
        items: FileGridItem[],
        changeMap: Map<string, GitFileChange>,
    ): void {
        const changes = items
            .map((item) => changeMap.get(item.filePath))
            .filter((change): change is GitFileChange => !!change);
        if (listKind === "unstaged") this.selUnstaged = changes;
        else this.selStaged = changes;
        this.updateControls(this.model.changes.state.get().staged.length);
    }

    private readonly move = (listKind: "unstaged" | "staged", changes: GitFileChange[]): void => {
        if (!changes.length) return;
        const paths = changePaths(changes, listKind === "unstaged" ? "stage" : "unstage");
        if (listKind === "unstaged") void this.model.changes.stagePaths(paths);
        else void this.model.changes.unstagePaths(paths);
    };

    private readonly reset = async (changes: GitFileChange[]): Promise<void> => {
        if (!changes.length) return;
        const count = changes.length;
        const deletes = changes.some(resetDeletes);
        const choice = await showConfirmationDialog({
            title: t("git.resetChangesTitle"),
            message: t(deletes ? "git.resetUntrackedConfirmation" : "git.resetTrackedConfirmation", { count }),
            buttons: [dialogButton(DialogButton.reset), dialogButton(DialogButton.cancel)],
        });
        if (choice === DialogButton.reset) void this.model.changes.resetChanges(changes);
    };

    private readonly doCommit = async (): Promise<void> => {
        const identity = await this.model.changes.getIdentity();
        const branch = this.branch;
        await showCommitDialog({
            branch,
            name: identity.name,
            email: identity.email,
            buttons: [DialogButton.commit, DialogButton.commitAndPush, DialogButton.cancel],
            onAction: async (result) => {
                if (result.button !== DialogButton.commit && result.button !== DialogButton.commitAndPush) return false;
                const committed = await this.model.changes.commit(
                    result.message,
                    { name: result.name, email: result.email },
                    result.branch,
                    branch,
                );
                if (!committed) return false;
                if (result.button === DialogButton.commitAndPush) await this.model.branches.push();
                return true;
            },
        });
    };

    private commitButtonProps(stagedCount: number): Parameters<ButtonView["update"]>[0] {
        return {
            name: "git-commit",
            disabled: stagedCount === 0,
            onClick: this.doCommit,
            children: t("dialogs.buttonCommit"),
        };
    }

    private stageButtonProps(): Parameters<IconButtonView["update"]>[0] {
        return {
            name: "git-stage",
            size: "small",
            title: t("git.stageSelected"),
            icon: "filter-arrow-down",
            disabled: !this.selUnstaged.length,
            onClick: () => this.move("unstaged", this.selUnstaged),
        };
    }

    private unstageButtonProps(): Parameters<IconButtonView["update"]>[0] {
        return {
            name: "git-unstage",
            size: "small",
            title: t("git.unstageSelected"),
            icon: "filter-arrow-up",
            disabled: !this.selStaged.length,
            onClick: () => this.move("staged", this.selStaged),
        };
    }

    private updateControls(stagedCount: number): void {
        this.commitButton?.update(this.commitButtonProps(stagedCount));
        this.stageButton?.update(this.stageButtonProps());
        this.unstageButton?.update(this.unstageButtonProps());
    }

}
