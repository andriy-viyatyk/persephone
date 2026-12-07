import type { BoardCheckoutRef, BoardReleaseEntry } from "../../../../shared/board/board-checkout";
import { isPinnedBoardRef } from "../../../../shared/board/board-checkout";
import { ButtonView } from "../../../uikit/Button/ButtonView";
import { ProgressBarView } from "../../../uikit/ProgressBar/ProgressBarView";
import { createPanelElement, type PanelStyleProps } from "../../../uikit/Panel/panel-style";
import { createTextElement as text } from "../../../uikit/Text/text-style";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { t, untranslated } from "../../../../shared/i18n/t";
import { boardGitCatalog } from "../../../api/boards/board-git-catalog";
import { selectBoardOffer } from "../../../../shared/board/board-offer";
import type { BoardSourceModel, BoardSourceState, BoardSourceTab } from "../BoardSourceModel";
import "./BoardSourceSection.css";
import "../../../uikit/Button/Button.css";
import "../../../uikit/Panel/Panel.css";
import "../../../uikit/ProgressBar/ProgressBar.css";
import "../../../uikit/Text/Text.css";
import { showBoardPublishDialog } from "../BoardPublishDialog";

function panel(props: PanelStyleProps, ...children: Node[]): HTMLDivElement {
    return createPanelElement(props, children);
}

export class BoardSourceSectionView extends VanillaView<{ model: BoardSourceModel }> {
    private readonly dynamicChildren: VanillaView<unknown>[] = [];

    public constructor(props: { model: BoardSourceModel }) {
        super(props, panel({ direction: "column", gap: "sm", align: "stretch" }));
        this.root.dataset.type = "board-info-source";
    }

    protected onMount(): void {
        this.own(this.props.model.state.subscribe(() => this.render(this.props.model.state.get())));
        this.render(this.props.model.state.get());
    }

    protected onDispose(): void { this.clearChildren(); }

    private render(state: BoardSourceState): void {
        this.clearChildren();
        this.root.replaceChildren();
        const header = panel({ direction: "column", gap: "xs", align: "stretch" });
        const entry = state.entry;
        if (entry) {
            let refLabel: string;
            let ref: BoardCheckoutRef;
            if (entry.branch) {
                ref = { kind: "branch", name: entry.branch };
                refLabel = t("board.sourceBranchAt", { name: entry.branch, commit: (entry.commit ?? "").slice(0, 8) });
            } else if (entry.tag) {
                ref = { kind: "release", version: entry.version, expectedCommit: entry.commit };
                refLabel = t("board.sourceReleaseRef", { version: entry.version });
            } else {
                ref = { kind: "commit", commit: entry.commit ?? "" };
                refLabel = t("board.sourceCommitRef", { commit: (entry.commit ?? "").slice(0, 8) });
            }
            header.append(text(refLabel, { size: "sm", bold: true }));
            if (isPinnedBoardRef(ref)) header.append(text(t("board.sourceUnreleased"), { size: "sm", color: "warning" }));
        }
        if (state.statusState === "loading" || (state.statusState === "idle" && !state.status)) {
            this.addProgress(header, "board-info-source-status-loading");
            header.append(text(t("board.sourceLoading"), { size: "sm", color: "light" }));
        }
        else if (state.statusState === "error") {
            header.append(text(state.error ?? t("board.sourceStatusFailed"), { size: "sm", color: "danger" }));
            this.addButton(header, { name: "board-info-source-retry", size: "sm", variant: "link", disabled: state.busy,
                ...(state.busy ? { title: t("board.sourceBusy") } : {}),
                children: t("menus.retry"), onClick: () => void this.props.model.refreshStatus() });
        } else if (state.status) {
            const total = state.status.modified.length + state.status.deleted.length + state.status.untracked.length;
            header.append(text(t("board.sourceLocalChangeCount", { count: total }), { size: "sm", color: total ? "warning" : "light" }));
        }
        if (state.error && state.statusState !== "error") header.append(text(state.error, { size: "sm", color: "danger" }));
        this.root.append(header);
        this.renderTabs(state);
        if (state.tab === "versions") this.renderReleases(state);
        else if (state.tab === "branches") this.renderBranches(state);
        else this.renderCommits(state);
        this.renderActions(state);
        this.renderChanges(state);
    }

    private renderTabs(state: BoardSourceState): void {
        const tabs = panel({ direction: "row", gap: "xs", align: "center" });
        const labels: Array<[BoardSourceTab, string, string]> = [
            ["versions", "board-info-source-versions", t("board.versions")],
            ["branches", "board-info-source-branches", t("board.sourceBranches")],
            ["commits", "board-info-source-commits", t("board.sourceCommits")],
        ];
        for (const [tab, name, label] of labels) {
            const button = this.addButton(tabs, { name, size: "sm", variant: state.tab === tab ? "primary" : "link",
                children: label, "aria-pressed": state.tab === tab,
                onClick: () => void this.props.model.selectTab(tab) });
            button.root.dataset.selected = state.tab === tab ? "" : undefined;
        }
        this.root.append(tabs);
    }

    private renderReleases(state: BoardSourceState): void {
        const list = panel({ direction: "column", gap: "xs", align: "stretch" });
        list.dataset.name = "board-info-source-release-list";
        if (state.releasesState === "loading" || (state.releasesState === "idle" && !state.releases)) {
            this.addProgress(list, "board-info-source-releases-loading");
            list.append(text(t("board.sourceLoading"), { size: "sm", color: "light" }));
        }
        else if (state.releasesState === "error") this.renderListError(list, "releases", state.busy);
        else if (!state.releases?.length) list.append(text(t("board.sourceNoReleases"), { size: "sm", color: "light" }));
        else for (const release of state.releases) list.append(this.releaseRow(release, state));
        this.root.append(list);
    }

    private releaseRow(release: BoardReleaseEntry, state: BoardSourceState): HTMLElement {
        const entry = state.entry;
        const current = !!entry?.tag && entry.tag === release.tag && entry.commit === release.commit;
        const row = panel({ direction: "column", gap: "xs", align: "stretch", border: true, rounded: "sm", paddingX: "md", paddingY: "sm" });
        row.dataset.name = "board-info-source-release-row";
        const heading = panel({ direction: "row", align: "center", gap: "sm", wrap: true });
        heading.append(text(`${untranslated("v")}${release.version}`, { bold: true }));
        heading.append(text(release.date || t("board.sourceDateUnavailable"), { size: "sm", color: "light" }));
        if (release.prerelease) heading.append(text(t("board.sourcePrerelease"), { size: "sm", color: "warning" }));
        if (current) heading.append(text(t("board.currentVersion"), { size: "sm", color: "success" }));
        row.append(heading);
        if (release.subject) row.append(text(release.subject, { size: "sm" }));
        if (release.body) row.append(text(release.body, { size: "sm" }));
        if (release.error) row.append(text(release.error, { size: "sm", color: "danger" }));
        const disabled = state.busy || !!release.error || !release.treeHash;
        const reason = release.error ?? (!release.treeHash ? t("board.sourceReleaseUnavailable") : undefined);
        if (!current) this.addButton(row, { name: "board-info-source-release-switch", size: "sm", variant: "link",
            disabled, title: reason ?? (state.busy ? t("board.sourceBusy") : undefined), children: t("board.sourceSwitchToRelease"),
            onClick: () => void this.props.model.switchTo({ kind: "release", version: release.version, expectedCommit: release.commit }) });
        return row;
    }

    private renderBranches(state: BoardSourceState): void {
        const list = panel({ direction: "column", gap: "xs", align: "stretch" });
        list.dataset.name = "board-info-source-branch-list";
        if (state.branchesState === "loading" || (state.branchesState === "idle" && !state.branches)) {
            this.addProgress(list, "board-info-source-branches-loading");
            list.append(text(t("board.sourceLoading"), { size: "sm", color: "light" }));
        }
        else if (state.branchesState === "error") this.renderListError(list, "branches", state.busy);
        else if (!state.branches?.length) list.append(text(t("board.sourceNoBranches"), { size: "sm", color: "light" }));
        else for (const branch of state.branches) {
            const row = panel({ direction: "row", align: "center", gap: "sm", border: true, rounded: "sm", paddingX: "md", paddingY: "sm" });
            row.dataset.name = "board-info-source-branch-row";
            row.append(text(branch.name, { size: "sm" }), text(branch.commit.slice(0, 8), { size: "sm", color: "light" }));
            this.addButton(row, { name: "board-info-source-branch-switch", size: "sm", variant: "link", disabled: state.busy,
                ...(state.busy ? { title: t("board.sourceBusy") } : {}),
                children: t("board.sourceSwitch"), onClick: () => void this.props.model.switchTo({ kind: "branch", name: branch.name }) });
            list.append(row);
        }
        this.root.append(list);
    }

    private renderCommits(state: BoardSourceState): void {
        const list = panel({ direction: "column", gap: "xs", align: "stretch" });
        list.dataset.name = "board-info-source-commit-list";
        if (state.commitsState === "loading" || (state.commitsState === "idle" && !state.commits)) {
            this.addProgress(list, "board-info-source-commits-loading");
            list.append(text(t("board.sourceLoading"), { size: "sm", color: "light" }));
        }
        else if (state.commitsState === "error") this.renderListError(list, "commits", state.busy);
        else if (!state.commits?.length) list.append(text(t("board.sourceNoCommits"), { size: "sm", color: "light" }));
        else for (const commit of state.commits) {
            const row = panel({ direction: "row", align: "center", gap: "sm", border: true, rounded: "sm", paddingX: "md", paddingY: "sm" });
            row.dataset.name = "board-info-source-commit-row";
            const details = panel({ direction: "column", flex: 1, minWidth: 0, gap: "xs" });
            details.append(text(`${commit.commit.slice(0, 8)} · ${commit.date}`, { size: "sm", color: "light" }));
            details.append(text(commit.subject, { size: "sm" }));
            details.append(text(commit.author, { size: "sm", color: "light" }));
            row.append(details);
            this.addButton(row, { name: "board-info-source-commit-switch", size: "sm", variant: "link", disabled: state.busy,
                ...(state.busy ? { title: t("board.sourceBusy") } : {}),
                children: t("board.sourceSwitch"), onClick: () => void this.props.model.switchTo({ kind: "commit", commit: commit.commit }) });
            list.append(row);
        }
        this.root.append(list);
    }

    private renderListError(parent: HTMLElement, list: "releases" | "branches" | "commits", busy: boolean): void {
        const row = panel({ direction: "row", align: "center", gap: "sm" }, text(t("board.sourceListFailed"), { size: "sm", color: "danger" }));
        this.addButton(row, { name: "board-info-source-retry", size: "sm", variant: "link", disabled: busy,
            ...(busy ? { title: t("board.sourceBusy") } : {}), children: t("menus.retry"),
            onClick: () => list === "releases" ? void this.props.model.selectTab("versions")
                : list === "branches" ? void this.props.model.selectTab("branches") : void this.props.model.selectTab("commits") });
        parent.append(row);
    }

    private renderActions(state: BoardSourceState): void {
        const actions = panel({ direction: "row", align: "center", gap: "sm", wrap: true });
        const publisher = this.props.model.publisher;
        if (publisher) {
            this.addButton(actions, { name: "board-info-push", size: "sm", variant: "primary", disabled: state.busy,
                children: t("board.push"), onClick: () => { void showBoardPublishDialog(publisher, "push"); } });
            this.addButton(actions, { name: "board-info-release", size: "sm", variant: "primary", disabled: state.busy,
                children: t("board.release"), onClick: () => { void showBoardPublishDialog(publisher, "release"); } });
        }
        const pinned = !!state.entry && !!state.entry.commit && (state.entry.branch !== undefined || state.entry.tag === undefined);
        const catalog = state.entry?.source ? boardGitCatalog.get(state.entry.source) : undefined;
        const source = state.entry?.source ? boardGitCatalog.getSource(state.entry.source) : undefined;
        const latestOffer = state.entry && source ? selectBoardOffer({ id: state.entry.id, version: state.entry.version,
            sourceKey: source.key, isDefault: source.isDefault }, catalog, undefined, source.enabled) : undefined;
        const hasLatest = !!state.entry && latestOffer?.target.kind === "git" && latestOffer.target.release.id === state.entry.id;
        if (pinned) this.addButton(actions, { name: "board-info-source-back-latest", size: "sm", variant: "link", disabled: state.busy || !hasLatest,
            title: hasLatest ? t("board.sourceBackLatest") : t("board.sourceNoStableRelease"), children: t("board.sourceBackLatest"),
            onClick: () => void this.props.model.backToLatestRelease() });
        if (state.statusState === "idle" && state.status
            && (state.status.modified.length > 0 || state.status.deleted.length > 0)) {
            this.addButton(actions, { name: "board-info-source-discard", size: "sm", variant: "danger", disabled: state.busy,
                ...(state.busy ? { title: t("board.sourceBusy") } : {}),
                children: t("board.sourceDiscard"), onClick: () => void this.props.model.discard() });
        }
        if (state.busy) this.addProgress(actions, "board-info-source-action-loading");
        this.root.append(actions);
    }

    private renderChanges(state: BoardSourceState): void {
        if (state.statusState !== "idle" || !state.status) return;
        const groups: Array<[string, string[]]> = [
            [t("board.sourceModified"), state.status.modified],
            [t("board.sourceDeleted"), state.status.deleted],
            [t("board.sourceUntracked"), state.status.untracked],
        ];
        const section = panel({ direction: "column", gap: "sm", align: "stretch" });
        section.dataset.name = "board-info-source-changes";
        for (const [label, paths] of groups) {
            const list = panel({ direction: "column", gap: "xs", align: "stretch" });
            list.dataset.name = `board-info-source-change-category`;
            list.append(text(t("board.sourceFileCategoryCount", { category: label, count: paths.length }), { size: "sm", bold: true }));
            for (const path of paths) {
                const row = panel({ direction: "row", align: "center", gap: "sm" });
                row.dataset.name = "board-info-source-change-row";
                row.dataset.part = "change-row";
                row.append(text(path, { size: "sm" }));
                list.append(row);
            }
            section.append(list);
        }
        this.root.append(section);
    }

    private addProgress(parent: HTMLElement, name: string): void {
        const progress = this.child(new ProgressBarView({ name }));
        this.dynamicChildren.push(progress);
        parent.append(progress.root);
        progress.mount();
    }

    private addButton(parent: HTMLElement, props: ConstructorParameters<typeof ButtonView>[0]): ButtonView {
        const button = this.child(new ButtonView(props));
        this.dynamicChildren.push(button);
        parent.append(button.root);
        button.mount();
        return button;
    }

    private clearChildren(): void {
        for (const child of this.dynamicChildren.splice(0)) this.releaseChild(child);
    }
}
