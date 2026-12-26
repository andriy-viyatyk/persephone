import { api } from "../../../ipc/renderer/api";
import type { BoardPublishFile, BoardPushRequest, BoardPushResult, BoardReleaseRequest, BoardReleaseResult, PublishGitBoardResult } from "../../../shared/board/board-publish";
import { CATALOG_REVIEW_STALE, keepUnticked, suggestedReleaseVersion, type CatalogChangedFile } from "../../../shared/catalog/catalog-publish";
import { BOARD_GIT_IDENTITY_MISSING,
    proposeBoardCatalogPath, validateBoardReleaseVersion } from "../../../shared/board/board-publish";
import { boardDataIdFromRoot } from "../../../shared/board/board-data-id";
import { BoardRoot } from "../../../shared/board/board-root";
import { parseStrictSemVer } from "../../../shared/version-utils";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { isCoded } from "../../../shared/coded-error";
import { TComponentState } from "../../core/state/state";
import { boardInstallRegistry, requireGitCheckout, type GitCheckoutFields, type InstalledBoardEntry } from "../../api/boards/board-install-registry";
import { gitBoardErrorMessage } from "../../api/boards/board-git-errors";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { reviewInstalledGitBoardPush, publishLocalGitBoard, pushInstalledGitBoard, releaseInstalledGitBoard } from "../../api/boards/board-git-publish";
import type { BoardOperationGuard } from "./BoardInfoSourceController";

export type BoardPublishAction = "publish" | "push" | "release";
export interface BoardPublishState {
    action: BoardPublishAction;
    sources: Array<{ key: string; url: string; branch: string; label: string }>;
    sourceKey: string;
    files: BoardPublishFile[];
    changed: CatalogChangedFile[];
    selected: string[];
    message: string;
    pullRequest: boolean;
    version: string;
    versionSuggestionInvalid: boolean;
    notes: string;
    busy: boolean;
    loading: boolean;
    error?: string;
    outcome?: PublishGitBoardResult | BoardPushResult | BoardReleaseResult;
    identityRequired: boolean;
    identityName: string;
    identityEmail: string;
}

export interface BoardPublishModelOptions {
    root: string;
    mode: "local" | "git";
    guard: BoardOperationGuard;
    onChanged: () => Promise<void>;
    getManifestVersion: () => string | undefined;
}

const initialState = (): BoardPublishState => ({ action: "publish", sources: [], sourceKey: "", files: [], changed: [], selected: [],
    message: "", pullRequest: false, version: "", versionSuggestionInvalid: false, notes: "", busy: false, loading: false, identityRequired: false,
    identityName: "", identityEmail: "" });

export class BoardPublishModel {
    readonly state = new TComponentState<BoardPublishState>(initialState());
    private generation = 0;
    private disposed = false;
    private dialogOpen = false;
    private disposeWhenDialogEnds = false;
    private readonly unsubscribeGuard: () => void;

    constructor(private readonly options: BoardPublishModelOptions) {
        this.unsubscribeGuard = options.guard.state.subscribe((busy: boolean) => this.state.update((state) => { state.busy = busy; }), (state: { busy: boolean }) => state.busy);
    }

    get root(): string { return this.options.root; }
    get mode(): "local" | "git" { return this.options.mode; }
    get boardId(): string | undefined { return boardDataIdFromRoot(BoardRoot.from(this.root)); }
    get catalogPath(): string | undefined { return this.boardId ? proposeBoardCatalogPath(this.boardId) : undefined; }
    get busy(): boolean { return this.options.guard.busy; }
    beginDialog(): boolean { if (this.dialogOpen || this.disposed || this.busy) return false; this.dialogOpen = true; return true; }
    endDialog(): void {
        this.dialogOpen = false;
        if (this.disposeWhenDialogEnds) this.dispose();
    }

    async open(action: BoardPublishAction): Promise<void> {
        if (this.disposed || this.busy) return;
        const version = this.options.getManifestVersion();
        this.state.update((state) => {
            state.action = action; state.changed = []; state.error = undefined; state.outcome = undefined; state.identityRequired = false;
            state.pullRequest = false; state.message = ""; state.notes = "";
            state.version = "";
            state.versionSuggestionInvalid = action === "release" && !parseStrictSemVer(version ?? "");
        });
        const generation = ++this.generation;
        this.state.update((state) => { state.loading = true; });
        try {
            if (action === "publish") {
                await boardGitCatalog.load();
                if (!this.current(generation)) return;
                const options = boardGitCatalog.getEnabledSources().map((source) => ({
                    ...source, label: `${source.displayName} (${source.url}, ${source.branch})`,
                }));
                this.state.update((state) => { state.sources = options; state.sourceKey = options[0]?.key ?? ""; });
                if (options[0]) await this.loadFiles({ kind: "publish", sourceKey: options[0].key }, generation);
            } else {
                if (action === "release" && parseStrictSemVer(version ?? "")) {
                    const { entry } = await this.requireGitEntry();
                    if (!this.current(generation)) return;
                    this.state.update((state) => { state.version = suggestedReleaseVersion(version, entry.version); });
                }
                await this.loadFiles({ kind: "push" }, generation);
            }
        } catch (error) {
            if (this.current(generation)) this.state.update((state) => { state.error = gitBoardErrorMessage(error, "board.publishLoadFailed"); });
        } finally { if (this.current(generation)) this.state.update((state) => { state.loading = false; }); }
    }

    async selectSource(sourceKey: string): Promise<void> {
        const generation = ++this.generation;
        this.state.update((state) => { state.sourceKey = sourceKey; state.files = []; state.changed = []; state.selected = []; state.error = undefined; state.loading = true; });
        try { await this.loadFiles({ kind: "publish", sourceKey }, generation); }
        catch (error) { if (this.current(generation)) this.state.update((state) => { state.error = gitBoardErrorMessage(error, "board.publishLoadFailed"); }); }
        finally { if (this.current(generation)) this.state.update((state) => { state.loading = false; }); }
    }

    async listPublishFiles(sourceKey: string): Promise<readonly BoardPublishFile[]> {
        if (this.mode !== "local" || !this.boardId || this.busy) throw new Error(t("board.publishUnavailable"));
        return (await this.loadFiles({ kind: "publish", sourceKey })) ?? [];
    }

    async listPushFiles(): Promise<readonly BoardPublishFile[]> {
        if (this.mode !== "git" || this.busy) throw new Error(t("board.pushUnavailable"));
        return (await this.loadFiles({ kind: "push" })) ?? [];
    }

    async listPushChanges(): Promise<readonly CatalogChangedFile[]> {
        if (this.mode !== "git" || this.busy) throw new Error(t("board.pushUnavailable"));
        await this.loadFiles({ kind: "push" });
        return this.state.get().changed.map((entry) => ({ ...entry }));
    }

    async runFacade(action: BoardPublishAction, options: { sourceKey?: string; include: string[]; message?: string; pullRequest?: boolean; version?: string; notes?: string }): Promise<PublishGitBoardResult | BoardPushResult | BoardReleaseResult | undefined> {
        if (action === "publish" && this.mode !== "local" || action !== "publish" && this.mode !== "git") throw new Error(t("board.publishUnavailable"));
        if (this.busy) throw new Error(t("board.sourceBusy"));
        this.state.update((state) => {
            state.action = action;
            if (options.sourceKey !== undefined) state.sourceKey = options.sourceKey;
            state.selected = [...options.include];
            state.message = options.message ?? "";
            state.pullRequest = options.pullRequest ?? false;
            state.version = options.version ?? state.version;
            state.notes = options.notes ?? "";
        });
        return this.submit(true, true);
    }

    setSelected(path: string, checked: boolean): void {
        this.state.update((state) => { state.selected = checked ? [...new Set([...state.selected, path])] : state.selected.filter((value) => value !== path); });
    }
    // Bound fields: the dialog view passes these straight to its inputs as onChange callbacks.
    readonly setMessage = (message: string): void => { this.state.update((state) => { state.message = message; }); };
    readonly setPullRequest = (pullRequest: boolean): void => { this.state.update((state) => { state.pullRequest = pullRequest; }); };
    readonly setVersion = (version: string): void => { this.state.update((state) => { state.version = version; }); };
    readonly setNotes = (notes: string): void => { this.state.update((state) => { state.notes = notes; }); };
    readonly setIdentityName = (identityName: string): void => { this.state.update((state) => { state.identityName = identityName; }); };
    readonly setIdentityEmail = (identityEmail: string): void => { this.state.update((state) => { state.identityEmail = identityEmail; }); };

    /** `fromFacade`: no list was shown to the caller, so no reviewed list is sent. */
    async submit(propagateError = false, fromFacade = false): Promise<PublishGitBoardResult | BoardPushResult | BoardReleaseResult | undefined> {
        if (this.disposed || this.busy) {
            if (propagateError) throw new Error(t("board.sourceBusy"));
            return undefined;
        }
        const release = this.options.guard.acquire();
        if (!release) {
            if (propagateError) throw new Error(t("board.sourceBusy"));
            return undefined;
        }
        const state = this.state.get();
        const id = this.boardId;
        if (!id) { release(); this.state.update((s) => { s.error = t("board.publishInvalidId"); }); return undefined; }
        this.state.update((s) => { s.error = undefined; s.outcome = undefined; });
        const reviewed = fromFacade ? undefined : [...state.changed];
        try {
            if (state.action === "publish") await this.requireEnabledSource(state.sourceKey);
            let result: PublishGitBoardResult | BoardPushResult | BoardReleaseResult;
            if (state.action === "publish") {
                const catalogPath = this.catalogPath;
                if (!catalogPath) throw new Error(t("board.publishInvalidId"));
                result = await publishLocalGitBoard({ sourceKey: state.sourceKey, root: this.root, path: catalogPath, include: [...state.selected], pullRequest: state.pullRequest });
            } else {
                const { entry, source, commit, treeHash } = await this.requireGitEntry();
                if (state.action === "push") {
                    const request: BoardPushRequest = { sourceKey: source, boardId: entry.id, root: entry.root, commit,
                        treeHash, include: [...state.selected], reviewed, pullRequest: state.pullRequest, message: state.message || undefined, branch: entry.branch };
                    result = await pushInstalledGitBoard(request);
                } else {
                    validateBoardReleaseVersion(this.options.getManifestVersion() ?? "", state.version);
                    const request: BoardReleaseRequest = { sourceKey: source, boardId: entry.id, root: entry.root, commit,
                        treeHash, include: [...state.selected], reviewed, pullRequest: state.pullRequest, branch: entry.branch,
                        version: state.version, notes: state.notes || undefined };
                    result = await releaseInstalledGitBoard(request);
                }
            }
            if (this.disposed) return result;
            this.state.update((s) => { s.outcome = result; s.identityRequired = false; });
            if (result.kind === "done") await this.options.onChanged();
            return result;
        } catch (error) {
            if (this.disposed) return undefined;
            if (isCoded(error) && error.code === CATALOG_REVIEW_STALE) await this.reloadStaleReview();
            else this.state.update((s) => {
                s.error = gitBoardErrorMessage(error, "board.publishActionFailed");
                s.identityRequired = isCoded(error) && error.code === BOARD_GIT_IDENTITY_MISSING;
            });
            if (propagateError) throw error;
            return undefined;
        } finally { release(); }
    }

    /** Show the current files again; what the user had unticked stays unticked. */
    private async reloadStaleReview(): Promise<void> {
        const before = this.state.get();
        const generation = this.generation;
        this.state.update((state) => { state.loading = true; });
        try {
            await this.loadFiles({ kind: "push" }, generation);
            if (this.current(generation)) this.state.update((state) => {
                state.selected = keepUnticked(before, state.selected);
                state.error = t("board.publishReviewStale");
            });
        } catch (error) {
            if (this.current(generation)) this.state.update((state) => { state.error = gitBoardErrorMessage(error, "board.publishLoadFailed"); });
        } finally { if (this.current(generation)) this.state.update((state) => { state.loading = false; }); }
    }

    async configureIdentityAndRetry(): Promise<void> {
        const state = this.state.get();
        try {
            await api.setGitIdentity({ name: state.identityName, email: state.identityEmail });
            this.state.update((s) => { s.identityRequired = false; s.error = undefined; });
            await this.submit();
        } catch (error) { this.state.update((s) => { s.error = errMessage(error, t("board.publishIdentityFailed")); }); }
    }

    /**
     * An open dialog keeps using this model, so disposal waits until it closes. A first Publish records the board
     * as catalog-installed, and the Board Info controller then swaps this local-mode model for a git-mode one while
     * the dialog still waits for the outcome; disposing at once left the dialog on "Working…" with no result.
     */
    dispose(): void {
        if (this.dialogOpen) { this.disposeWhenDialogEnds = true; return; }
        this.disposed = true; this.generation++; this.unsubscribeGuard();
    }

    /** Read the publish (local board, one source) or push (installed Git board) file list into state. A caller that can be
     *  superseded passes its generation and the state is left alone when it is stale. Returns copies. */
    private async loadFiles(request: { kind: "publish"; sourceKey: string } | { kind: "push" }, generation?: number): Promise<BoardPublishFile[] | undefined> {
        let files: BoardPublishFile[];
        let changed: CatalogChangedFile[] = [];
        if (request.kind === "publish") {
            await this.requireEnabledSource(request.sourceKey);
            const id = this.boardId;
            if (!id) throw new Error(t("board.publishInvalidId"));
            files = await api.listBoardPublishFiles({ sourceKey: request.sourceKey, root: this.root, boardId: id });
        } else {
            const { entry, source, commit, treeHash } = await this.requireGitEntry();
            ({ files, changed } = await reviewInstalledGitBoardPush({ sourceKey: source, boardId: entry.id, root: entry.root, commit, treeHash }));
        }
        if (generation !== undefined && !this.current(generation)) return undefined;
        this.state.update((state) => {
            if (request.kind === "publish") state.sourceKey = request.sourceKey;
            state.files = files.map((file) => ({ ...file }));
            state.changed = changed.map((entry) => ({ ...entry }));
            state.selected = files.filter((file) => file.included).map((file) => file.path);
        });
        return files.map((file) => ({ ...file }));
    }

    private async requireEnabledSource(sourceKey: string): Promise<void> {
        if (!await boardGitCatalog.confirmSourceEnabled(sourceKey)) throw new Error(t("board.publishSourceDisabled"));
    }

    private async requireGitEntry(): Promise<{ entry: InstalledBoardEntry } & GitCheckoutFields> {
        await boardInstallRegistry.load();
        const entry = boardInstallRegistry.getByRoot(this.root);
        if (!entry) throw new Error(t("board.gitMetadataInvalid"));
        return { entry, ...requireGitCheckout(entry) };
    }

    private current(generation: number): boolean { return !this.disposed && generation === this.generation; }
}
