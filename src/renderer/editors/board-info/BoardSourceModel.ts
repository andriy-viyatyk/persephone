import { api } from "../../../ipc/renderer/api";
import type { BoardBranchEntry, BoardCheckoutRef, BoardCheckoutStatus, BoardCommitEntry, BoardReleaseEntry } from "../../../shared/board/board-checkout";
import { installedBoardRef, isPinnedBoardRef } from "../../../shared/board/board-checkout";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import { errMessage } from "../../../shared/utils";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardInstallRegistry, requireGitCheckout, sameInstalledBoardEntry, type InstalledBoardEntry } from "../../api/boards/board-install-registry";
import { reconcileGitBoard } from "../../api/boards/board-git-install";
import { gitBoardErrorMessage } from "../../api/boards/board-git-errors";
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
    /** The ref the installed entry is on; undefined without an entry. */
    currentRef?: BoardCheckoutRef;
    /** The entry is on a branch or a bare commit (not on a release). */
    pinned: boolean;
    /** The newest stable release the owning source offers; undefined when the source is unknown or disabled, has no
     *  result, or offers no valid stable release. */
    latestRelease?: { version: string; commit: string };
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
    tab: "versions", pinned: false, statusState: "idle", releasesState: "idle", branchesState: "idle",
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
    private readonly guardUnsubscribe: () => void;
    publisher?: BoardPublishModel;

    constructor(private root: string, private readonly onChanged: () => Promise<void>, private readonly guard: BoardOperationGuard) {
        this.guardUnsubscribe = guard.state.subscribe((busy: boolean) => this.state.update((state) => { state.busy = busy; }), (state: { busy: boolean }) => state.busy);
        this.registryUnsubscribe = boardInstallRegistry.subscribeInstalled(() => {
            const current = this.state.get().entry;
            if (!current || !sameInstalledBoardEntry(boardInstallRegistry.getByRoot(this.root), current, { ignoreInstalledAt: true })) this.scheduleRefresh();
        });
        this.catalogUnsubscribe = boardGitCatalog.subscribe(() => {
            this.syncDerivedState();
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
            if (!sameInstalledBoardEntry(registryEntry, current, { ignoreInstalledAt: true })) {
                await this.refreshEntry(false);
                return;
            }
            this.state.update((state) => {
                state.entry = current;
                Object.assign(state, this.deriveEntryState(current));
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
        const release = this.guard.acquire();
        if (!release) return false;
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
            if (!await boardGitCatalog.confirmSourceEnabled(entry.source)) return false;
            const current = await this.currentRegistryEntry();
            if (!sameInstalledBoardEntry(current, entry, { ignoreInstalledAt: true })) return false;
            const ok = await boardLifecycle.switchGitBoard(entry.root, ref);
            if (ok) await this.afterMutation();
            return ok;
        } catch (error) {
            this.reportError(error);
            return false;
        } finally { release(); }
    }

    async backToLatestRelease(): Promise<boolean> {
        const { entry, busy, latestRelease } = this.state.get();
        if (!entry?.source || busy || this.disposed || !latestRelease) return false;
        return this.switchTo({ kind: "release", version: latestRelease.version, expectedCommit: latestRelease.commit });
    }

    async discard(): Promise<boolean> {
        const entry = this.state.get().entry;
        const status = this.state.get().status;
        if (!entry?.source || !status || this.state.get().busy || this.disposed
            || (status.modified.length === 0 && status.deleted.length === 0)) return false;
        const release = this.guard.acquire();
        if (!release) return false;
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
        } finally { release(); }
    }

    dispose(): void {
        this.disposed = true;
        this.generation++;
        this.registryUnsubscribe();
        this.catalogUnsubscribe();
        this.guardUnsubscribe();
    }

    private deriveEntryState(entry: InstalledBoardEntry | undefined): Pick<BoardSourceState, "currentRef" | "pinned" | "latestRelease"> {
        if (!entry?.source || !entry.commit) return { currentRef: undefined, pinned: false, latestRelease: undefined };
        const currentRef = installedBoardRef({ ...entry, commit: entry.commit });
        return { currentRef, pinned: isPinnedBoardRef(currentRef), latestRelease: this.latestReleaseOf(entry.source, entry) };
    }

    private latestReleaseOf(sourceKey: string, entry: InstalledBoardEntry): { version: string; commit: string } | undefined {
        const source = boardGitCatalog.getSource(sourceKey);
        if (!source?.enabled) return undefined;
        const offer = selectBoardOffer({ id: entry.id, version: entry.version, sourceKey, isDefault: source.isDefault },
            boardGitCatalog.get(sourceKey), undefined, true);
        if (offer?.target.kind !== "git" || offer.target.release.id !== entry.id) return undefined;
        const { version, commit } = offer.target.release;
        return { version, commit };
    }

    /** Source enabled/disabled or a new result changes the latest release without any registry change. */
    private syncDerivedState(): void {
        const state = this.state.get();
        const latest = this.deriveEntryState(state.entry).latestRelease;
        if (latest?.version === state.latestRelease?.version && latest?.commit === state.latestRelease?.commit) return;
        this.state.update((draft) => { draft.latestRelease = latest; });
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
                Object.assign(state, this.deriveEntryState(undefined));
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
        this.state.update((state) => { state.entry = entry; Object.assign(state, this.deriveEntryState(entry)); });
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
        const { source, commit, treeHash } = requireGitCheckout(entry);
        return api.getGitBoardStatus({ sourceKey: source, boardId: entry.id, root: entry.root, path: entry.path, commit, treeHash });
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
            const branches = await api.listGitBoardBranches({ sourceKey: entry.source, boardId: entry.id, root: entry.root, path: entry.path });
            if (this.isCurrent(generation)) this.state.update((state) => { state.branches = branches; state.branchesState = "idle"; });
        } catch (error) { this.setListError("branchesState", error, generation); }
    }

    private async loadCommits(force: boolean): Promise<void> {
        const entry = this.state.get().entry;
        if (!entry?.source || (!force && this.state.get().commitsState === "idle" && this.state.get().commits)) return;
        const generation = this.generation;
        this.state.update((state) => { state.commitsState = "loading"; state.error = undefined; });
        try {
            const commits = await api.listGitBoardCommits({ sourceKey: entry.source, boardId: entry.id, root: entry.root, path: entry.path });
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
    private reportError(error: unknown): void {
        this.state.update((state) => { state.error = gitBoardErrorMessage(error, "board.sourceActionFailed"); });
    }
}
