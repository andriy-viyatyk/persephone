import { api } from "../../../ipc/renderer/api";
import type { BoardPublishFile, BoardPushRequest, BoardPushResult, BoardReleaseRequest, BoardReleaseResult, PublishGitBoardResult } from "../../../shared/board/board-publish";
import { BOARD_GIT_IDENTITY_MISSING, BOARD_ID_TAKEN, BOARD_PUBLISH_CONFLICT, BOARD_PUSH_REJECTED, BOARD_PUSH_REFUSED,
    proposeBoardCatalogPath, validateBoardReleaseVersion } from "../../../shared/board/board-publish";
import { boardDataIdFromRoot } from "../../../shared/board/board-data-id";
import { BoardRoot } from "../../../shared/board/board-root";
import { parseStrictSemVer } from "../../../shared/version-utils";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { TComponentState } from "../../core/state/state";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { listInstalledGitBoardPushFiles, publishLocalGitBoard, pushInstalledGitBoard, releaseInstalledGitBoard } from "../../api/boards/board-git-publish";
import type { BoardOperationGuard } from "./BoardInfoSourceController";

export type BoardPublishAction = "publish" | "push" | "release";
export interface BoardPublishState {
    action: BoardPublishAction;
    sources: Array<{ key: string; url: string; branch: string; label: string }>;
    sourceKey: string;
    files: BoardPublishFile[];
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

const initialState = (): BoardPublishState => ({ action: "publish", sources: [], sourceKey: "", files: [], selected: [],
    message: "", pullRequest: false, version: "", versionSuggestionInvalid: false, notes: "", busy: false, loading: false, identityRequired: false,
    identityName: "", identityEmail: "" });

export class BoardPublishModel {
    readonly state = new TComponentState<BoardPublishState>(initialState());
    private generation = 0;
    private disposed = false;
    private dialogOpen = false;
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
    endDialog(): void { this.dialogOpen = false; }

    async open(action: BoardPublishAction): Promise<void> {
        if (this.disposed || this.busy) return;
        const version = this.options.getManifestVersion();
        this.state.update((state) => {
            state.action = action; state.error = undefined; state.outcome = undefined; state.identityRequired = false;
            state.pullRequest = false; state.message = ""; state.notes = "";
            state.version = action === "release" ? this.nextPatch(version) : "";
            state.versionSuggestionInvalid = action === "release" && !parseStrictSemVer(version ?? "");
        });
        const generation = ++this.generation;
        this.state.update((state) => { state.loading = true; });
        try {
            if (action === "publish") {
                const sources = await api.listBoardCatalogSources();
                if (!this.current(generation)) return;
                const options = sources.filter((source) => source.enabled).map((source) => ({
                    ...source, label: `${source.displayName} (${source.url}, ${source.branch})`,
                }));
                this.state.update((state) => { state.sources = options; state.sourceKey = options[0]?.key ?? ""; });
                if (options[0]) await this.loadPublishFiles(options[0].key, generation);
            } else await this.loadPushFiles(generation);
        } catch (error) {
            if (this.current(generation)) this.state.update((state) => { state.error = errMessage(error, t("board.publishLoadFailed")); });
        } finally { if (this.current(generation)) this.state.update((state) => { state.loading = false; }); }
    }

    async selectSource(sourceKey: string): Promise<void> {
        const generation = ++this.generation;
        this.state.update((state) => { state.sourceKey = sourceKey; state.files = []; state.selected = []; state.error = undefined; state.loading = true; });
        try { await this.requireEnabledSource(sourceKey); await this.loadPublishFiles(sourceKey, generation); }
        catch (error) { if (this.current(generation)) this.state.update((state) => { state.error = errMessage(error, t("board.publishLoadFailed")); }); }
        finally { if (this.current(generation)) this.state.update((state) => { state.loading = false; }); }
    }

    async listPublishFiles(sourceKey: string): Promise<readonly BoardPublishFile[]> {
        if (this.mode !== "local" || !this.boardId || this.busy) throw new Error(t("board.publishUnavailable"));
        await this.requireEnabledSource(sourceKey);
        const files = await api.listBoardPublishFiles({ sourceKey, root: this.root, boardId: this.boardId });
        this.state.update((state) => { state.sourceKey = sourceKey; state.files = files.map((file) => ({ ...file }));
            state.selected = files.filter((file) => file.included).map((file) => file.path); });
        return files.map((file) => ({ ...file }));
    }

    async listPushFiles(): Promise<readonly BoardPublishFile[]> {
        if (this.mode !== "git" || this.busy) throw new Error(t("board.pushUnavailable"));
        await boardInstallRegistry.load();
        const entry = boardInstallRegistry.getByRoot(this.root);
        if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error("Git source metadata is incomplete.");
        const files = await listInstalledGitBoardPushFiles({ sourceKey: entry.source, boardId: entry.id, root: entry.root,
            commit: entry.commit, treeHash: entry.treeHash });
        this.state.update((state) => { state.files = files.map((file) => ({ ...file }));
            state.selected = files.filter((file) => file.included).map((file) => file.path); });
        return files.map((file) => ({ ...file }));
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
        return this.submit(true);
    }

    setSelected(path: string, checked: boolean): void {
        this.state.update((state) => { state.selected = checked ? [...new Set([...state.selected, path])] : state.selected.filter((value) => value !== path); });
    }
    setMessage(message: string): void { this.state.update((state) => { state.message = message; }); }
    setPullRequest(pullRequest: boolean): void { this.state.update((state) => { state.pullRequest = pullRequest; }); }
    setVersion(version: string): void { this.state.update((state) => { state.version = version; }); }
    setNotes(notes: string): void { this.state.update((state) => { state.notes = notes; }); }
    setIdentityName(identityName: string): void { this.state.update((state) => { state.identityName = identityName; }); }
    setIdentityEmail(identityEmail: string): void { this.state.update((state) => { state.identityEmail = identityEmail; }); }

    async submit(propagateError = false): Promise<PublishGitBoardResult | BoardPushResult | BoardReleaseResult | undefined> {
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
        try {
            if (state.action === "publish") await this.requireEnabledSource(state.sourceKey);
            let result: PublishGitBoardResult | BoardPushResult | BoardReleaseResult;
            if (state.action === "publish") {
                const catalogPath = this.catalogPath;
                if (!catalogPath) throw new Error(t("board.publishInvalidId"));
                result = await publishLocalGitBoard({ sourceKey: state.sourceKey, root: this.root, path: catalogPath, include: [...state.selected], pullRequest: state.pullRequest });
            } else {
                await boardInstallRegistry.load();
                const entry = boardInstallRegistry.getByRoot(this.root);
                if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error("Git source metadata is incomplete.");
                if (state.action === "push") {
                    const request: BoardPushRequest = { sourceKey: entry.source, boardId: entry.id, root: entry.root, commit: entry.commit,
                        treeHash: entry.treeHash, include: [...state.selected], pullRequest: state.pullRequest, message: state.message || undefined, branch: entry.branch };
                    result = await pushInstalledGitBoard(request);
                } else {
                    validateBoardReleaseVersion(this.options.getManifestVersion() ?? "", state.version);
                    const request: BoardReleaseRequest = { sourceKey: entry.source, boardId: entry.id, root: entry.root, commit: entry.commit,
                        treeHash: entry.treeHash, include: [...state.selected], pullRequest: state.pullRequest, branch: entry.branch,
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
            const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
            this.state.update((s) => {
                s.error = code === BOARD_ID_TAKEN ? t("board.publishBoardIdTaken")
                    : code === BOARD_PUBLISH_CONFLICT ? t("board.publishConflictError")
                        : code === BOARD_PUSH_REJECTED ? t("board.publishPushRejected")
                            : code === BOARD_PUSH_REFUSED ? t("board.publishPushRefused")
                                : code === BOARD_GIT_IDENTITY_MISSING ? t("board.publishIdentityMissing")
                                    : errMessage(error, t("board.publishActionFailed"));
                s.identityRequired = code === BOARD_GIT_IDENTITY_MISSING;
            });
            if (propagateError) throw error;
            return undefined;
        } finally { release(); }
    }

    async configureIdentityAndRetry(): Promise<void> {
        const state = this.state.get();
        try {
            await api.setGitIdentity({ name: state.identityName, email: state.identityEmail });
            this.state.update((s) => { s.identityRequired = false; s.error = undefined; });
            await this.submit();
        } catch (error) { this.state.update((s) => { s.error = errMessage(error, t("board.publishIdentityFailed")); }); }
    }

    dispose(): void { this.disposed = true; this.generation++; this.unsubscribeGuard(); }

    private async loadPublishFiles(sourceKey: string, generation: number): Promise<void> {
        await this.requireEnabledSource(sourceKey);
        const id = this.boardId;
        if (!id) throw new Error(t("board.publishInvalidId"));
        const files = await api.listBoardPublishFiles({ sourceKey, root: this.root, boardId: id });
        if (!this.current(generation)) return;
        this.state.update((state) => { state.files = files.map((file) => ({ ...file })); state.selected = files.filter((file) => file.included).map((file) => file.path); });
    }

    private async requireEnabledSource(sourceKey: string): Promise<void> {
        const sources = await api.listBoardCatalogSources();
        if (!sources.some((source) => source.key === sourceKey && source.enabled)) {
            throw new Error(t("board.publishSourceDisabled"));
        }
    }

    private async loadPushFiles(generation: number): Promise<void> {
        await boardInstallRegistry.load();
        const entry = boardInstallRegistry.getByRoot(this.root);
        if (!entry?.source || !entry.commit || !entry.treeHash) throw new Error("Git source metadata is incomplete.");
        const files = await listInstalledGitBoardPushFiles({ sourceKey: entry.source, boardId: entry.id, root: entry.root,
            commit: entry.commit, treeHash: entry.treeHash });
        if (!this.current(generation)) return;
        this.state.update((state) => { state.files = files.map((file) => ({ ...file })); state.selected = files.filter((file) => file.included).map((file) => file.path); });
    }

    private current(generation: number): boolean { return !this.disposed && generation === this.generation; }
    private nextPatch(current?: string): string {
        const parsed = current ? parseStrictSemVer(current) : undefined;
        if (!parsed) return "";
        const patch = BigInt(parsed.patch) + 1n;
        return `${parsed.major}.${parsed.minor}.${patch}`;
    }
}
