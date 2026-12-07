import { api } from "../../../ipc/renderer/api";
import type { BoardBranchEntry, BoardCheckoutRef, BoardCheckoutStatus, BoardCommitEntry, BoardReleaseEntry } from "../../../shared/board/board-checkout";
import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED } from "../../../shared/board/board-checkout";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import { errMessage } from "../../../shared/utils";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardInstallRegistry, type InstalledBoardEntry } from "../../api/boards/board-install-registry";
import { reconcileGitBoard, requireGitString, sameInstalledGitEntry } from "../../api/boards/board-git-install";
import { boardLifecycle } from "../../api/boards/board-lifecycle";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { TComponentState } from "../../core/state/state";
import { t } from "../../../shared/i18n/t";
import type { BoardOperationGuard } from "./BoardInfoSourceController";
import type { BoardPublishModel } from "./BoardPublishModel";

export type BoardSourceTab = "versions" | "branches" | "commits";
export type BoardSourceListState = "idle" | "loading" | "error";

export interface BoardSourceState {
    tab: BoardSourceTab;
    entry?: InstalledBoardEntry;
    status?: BoardCheckoutStatus;
    releases?: BoardReleaseEntry[];
    branches?: BoardBranchEntry[];
    commits?: BoardCommitEntry[];
    statusState: BoardSourceListState;
    releasesState: BoardSourceListState;
    branchesState: BoardSourceListState;
    commitsState: BoardSourceListState;
    busy: boolean;
    error?: string;
}

const initialState = (): BoardSourceState => ({
    tab: "versions", statusState: "idle", releasesState: "idle", branchesState: "idle",
    commitsState: "idle", busy: false,
});

/** Git-only, transient properties state. Registry, catalog, and lifecycle own all durable work. */
export class BoardSourceModel {
    readonly state = new TComponentState<BoardSourceState>(initialState());
    private generation = 0;
    private disposed = false;
    private refreshing?: Promise<void>;
    private registryUnsubscribe: () => void;
    private catalogUnsubscribe: () => void;
    private lastCatalogResult: unknown;
    private ownGuardSubscription?: () => void;
    publisher?: BoardPublishModel;

    constructor(private root: string, private readonly onChanged: () => Promise<void>, private readonly guard?: BoardOperationGuard) {
        if (guard) this.ownGuardSubscription = guard.state.subscribe((busy: boolean) => this.state.update((state) => { state.busy = busy; }), (state: { busy: boolean }) => state.busy);
        this.registryUnsubscribe = boardInstallRegistry.subscribeInstalled(() => {
            const current = this.state.get().entry;
            if (!current || !sameInstalledGitEntry(boardInstallRegistry.getByRoot(this.root), current)) this.scheduleRefresh();
        });
        this.catalogUnsubscribe = boardGitCatalog.subscribe(() => {
            const source = this.state.get().entry?.source;
            const result = source ? boardGitCatalog.get(source)?.result : undefined;
            if (result !== this.lastCatalogResult) {
                this.lastCatalogResult = result;
                this.scheduleRefresh();
            }
        });
    }

    async load(): Promise<void> {
        await this.refreshEntry(true);
    }

    async selectTab(tab: BoardSourceTab): Promise<void> {
        if (this.disposed) return;
        this.state.update((state) => { state.tab = tab; });
        if (tab === "versions") await this.loadReleases(false);
        else if (tab === "commits") await this.loadCommits(false);
        else await this.loadBranches(true);
    }

    async refreshStatus(fromRegistryEvent = false): Promise<void> {
        const entry = this.state.get().entry;
        if (!entry?.source || !entry.commit || !entry.treeHash) return;
        const generation = this.generation;
        this.state.update((state) => { state.statusState = "loading"; state.error = undefined; });
        try {
            let current = entry;
            let status = await this.readStatus(current);
            if (!this.isCurrent(generation)) return;
            if (status.commit !== current.commit || status.treeHash !== current.treeHash) {
                if (fromRegistryEvent) {
                    this.state.update((state) => { state.status = status; state.statusState = "idle"; });
                    return;
                }
                current = await reconcileGitBoard(current);
                if (!this.isCurrent(generation)) return;
                status = await this.readStatus(current);
                if (!this.isCurrent(generation)) return;
            }
            const registryEntry = await this.currentRegistryEntry(fromRegistryEvent);
            if (!this.isCurrent(generation)) return;
            if (!sameInstalledGitEntry(registryEntry, current)) {
                await this.refreshEntry(false);
                return;
            }
            this.state.update((state) => {
                state.entry = current;
                state.status = status;
                state.statusState = "idle";
            });
            if (current.commit !== entry.commit || current.treeHash !== entry.treeHash) await this.onChanged();
        } catch (error) {
            if (this.isCurrent(generation)) this.state.update((state) => {
                state.statusState = "error";
                state.error = errMessage(error, t("board.sourceStatusFailed"));
            });
        }
    }

    async switchTo(ref: BoardCheckoutRef): Promise<boolean> {
        const entry = this.state.get().entry;
        if (!entry?.source || this.state.get().busy || this.disposed) return false;
        const release = this.guard?.acquire();
        if (this.guard && !release) return false;
        if (!this.guard) this.setBusy(true);
        const target = ref.kind === "release" ? t("board.sourceTargetRelease", { version: ref.version })
            : ref.kind === "branch" ? t("board.sourceTargetBranch", { name: ref.name })
                : t("board.sourceTargetCommit", { commit: ref.commit.slice(0, 8) });
        try {
            const choice = await showConfirmationDialog({
                title: t("board.sourceSwitchTitle"),
                message: t("board.sourceSwitchConfirmation", { target, permissions: t("board.sourcePermissionReview") }),
                buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
            });
            if (choice !== DialogButton.yes || this.disposed) return false;
            const sources = await api.listBoardCatalogSources();
            if (!sources.some((source) => source.key === entry.source && source.enabled)) return false;
            const current = await this.currentRegistryEntry();
            if (!sameInstalledGitEntry(current, entry)) return false;
            const ok = await boardLifecycle.switchGitBoard(entry.root, ref);
            if (ok) await this.afterMutation();
            return ok;
        } catch (error) {
            this.reportError(error);
            return false;
        } finally { release?.(); if (!this.guard) this.setBusy(false); }
    }

    async backToLatestRelease(): Promise<boolean> {
        const entry = this.state.get().entry;
        if (!entry?.source || this.state.get().busy || this.disposed) return false;
        if (!boardGitCatalog.getSource(entry.source)?.enabled) return false;
        const catalog = boardGitCatalog.get(entry.source);
        const offer = selectBoardOffer({ id: entry.id, version: entry.version, sourceKey: entry.source,
            isDefault: boardGitCatalog.getSource(entry.source)?.isDefault }, catalog, undefined,
            boardGitCatalog.getSource(entry.source)?.enabled ?? false);
        if (offer?.target.kind !== "git" || offer.target.release.id !== entry.id) return false;
        const release = offer.target.release;
        const target = { kind: "release", version: release.version, expectedCommit: release.commit } as const;
        return this.switchTo({ kind: "release", version: target.version, expectedCommit: target.expectedCommit });
    }

    async discard(): Promise<boolean> {
        const entry = this.state.get().entry;
        const status = this.state.get().status;
        if (!entry?.source || !status || this.state.get().busy || this.disposed
            || (status.modified.length === 0 && status.deleted.length === 0)) return false;
        const release = this.guard?.acquire();
        if (this.guard && !release) return false;
        if (!this.guard) this.setBusy(true);
        try {
            const choice = await showConfirmationDialog({
                title: t("board.sourceDiscardTitle"),
                message: t("board.sourceDiscardConfirmation"),
                buttons: [dialogButton(DialogButton.yes), dialogButton(DialogButton.cancel)],
            });
            if (choice !== DialogButton.yes || this.disposed) return false;
            const ok = await boardLifecycle.discardGitBoardChanges(entry.root);
            if (ok) await this.afterMutation();
            return ok;
        } catch (error) {
            this.reportError(error);
            return false;
        } finally { release?.(); if (!this.guard) this.setBusy(false); }
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
        this.registryUnsubscribe();
        this.catalogUnsubscribe();
        this.ownGuardSubscription?.();
    }

    private async afterMutation(): Promise<void> {
        await this.onChanged();
        await this.refreshEntry(true);
    }

    private async refreshEntry(loadLists: boolean, fromRegistryEvent = false): Promise<void> {
        if (this.disposed) return;
        const generation = ++this.generation;
        if (!fromRegistryEvent) await boardInstallRegistry.load();
        const entry = boardInstallRegistry.getByRoot(this.root);
        if (!this.isCurrent(generation)) return;
        if (!entry?.source) {
            this.state.update((state) => {
                state.entry = undefined;
                state.status = undefined;
                state.releases = undefined;
                state.branches = undefined;
                state.commits = undefined;
                state.statusState = "idle";
                state.releasesState = "idle";
                state.branchesState = "idle";
                state.commitsState = "idle";
                state.error = undefined;
            });
            return;
        }
        this.state.update((state) => { state.entry = entry; });
        const jobs: Promise<void>[] = [this.refreshStatus(fromRegistryEvent)];
        // Also retry when a newer refresh discarded an earlier load (generation guard), so the Versions list never stays empty.
        if (loadLists || this.state.get().releasesState !== "idle" || !this.state.get().releases) jobs.push(this.loadReleases(false));
        if (loadLists && this.state.get().tab === "commits") jobs.push(this.loadCommits(false));
        if (loadLists && this.state.get().tab === "branches") jobs.push(this.loadBranches(false));
        await Promise.all(jobs);
    }

    private async currentRegistryEntry(fromRegistryEvent = false): Promise<InstalledBoardEntry | undefined> {
        if (!fromRegistryEvent) await boardInstallRegistry.load();
        return boardInstallRegistry.getByRoot(this.root);
    }

    private async readStatus(entry: InstalledBoardEntry): Promise<BoardCheckoutStatus> {
        return api.getGitBoardStatus({ sourceKey: requireGitString(entry.source), boardId: entry.id, root: entry.root,
            commit: requireGitString(entry.commit), treeHash: requireGitString(entry.treeHash) });
    }

    private async loadReleases(force: boolean): Promise<void> {
        const entry = this.state.get().entry;
        if (!entry?.source || (!force && this.state.get().releasesState === "idle" && this.state.get().releases)) return;
        const generation = this.generation;
        this.state.update((state) => { state.releasesState = "loading"; state.error = undefined; });
        try {
            const releases = await api.listGitBoardReleases(entry.source, entry.id);
            if (this.isCurrent(generation)) this.state.update((state) => { state.releases = releases; state.releasesState = "idle"; });
        } catch (error) { this.setListError("releasesState", error, generation); }
    }

    private async loadBranches(force: boolean): Promise<void> {
        const entry = this.state.get().entry;
        if (!entry?.source || (!force && this.state.get().branchesState === "idle" && this.state.get().branches)) return;
        const generation = this.generation;
        this.state.update((state) => { state.branchesState = "loading"; state.error = undefined; });
        try {
            const branches = await api.listGitBoardBranches({ sourceKey: entry.source, boardId: entry.id, root: entry.root });
            if (this.isCurrent(generation)) this.state.update((state) => { state.branches = branches; state.branchesState = "idle"; });
        } catch (error) { this.setListError("branchesState", error, generation); }
    }

    private async loadCommits(force: boolean): Promise<void> {
        const entry = this.state.get().entry;
        if (!entry?.source || (!force && this.state.get().commitsState === "idle" && this.state.get().commits)) return;
        const generation = this.generation;
        this.state.update((state) => { state.commitsState = "loading"; state.error = undefined; });
        try {
            const commits = await api.listGitBoardCommits({ sourceKey: entry.source, boardId: entry.id, root: entry.root });
            if (this.isCurrent(generation)) this.state.update((state) => { state.commits = commits; state.commitsState = "idle"; });
        } catch (error) { this.setListError("commitsState", error, generation); }
    }

    private setListError(key: "releasesState" | "branchesState" | "commitsState", error: unknown, generation: number): void {
        if (!this.isCurrent(generation)) return;
        this.state.update((state) => { state[key] = "error"; state.error = errMessage(error, t("board.sourceListFailed")); });
    }

    private scheduleRefresh(): void {
        if (this.disposed || this.refreshing) return;
        this.refreshing = Promise.resolve().then(() => this.refreshEntry(false, true)).finally(() => { this.refreshing = undefined; });
    }

    private isCurrent(generation: number): boolean { return !this.disposed && generation === this.generation; }
    private setBusy(busy: boolean): void { this.state.update((state) => { state.busy = busy; }); }
    private reportError(error: unknown): void {
        const code = typeof error === "object" && error !== null && "code" in error
            ? (error as { code?: unknown }).code : undefined;
        const message = code === BOARD_LOCAL_CHANGES ? t("board.gitTrackedChanges")
            : code === BOARD_INCOMPATIBLE ? t("board.gitIncompatibleTarget")
                : code === BOARD_TARGET_MOVED ? t("board.gitTargetMoved")
                    : errMessage(error, t("board.sourceActionFailed"));
        this.state.update((state) => { state.error = message; });
    }
}
