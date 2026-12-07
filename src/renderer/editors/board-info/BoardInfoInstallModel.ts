import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { publishedBoardIdentity } from "../../../shared/board/published-catalog-projection";
import { BOARD_INCOMPATIBLE, BOARD_LOCAL_CHANGES, BOARD_TARGET_MOVED } from "../../../shared/board/board-checkout";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import { errMessage } from "../../../shared/utils";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardRegistry } from "../../api/boards/board-registry";
import { downloadBoard } from "../../api/boards/board-install";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { fs } from "../../api/fs";
import { ui } from "../../api/ui";
import type { TComponentState } from "../../core/state/state";
import { fpJoin } from "../../core/utils/file-path";
import { t } from "../../../shared/i18n/t";
import { installedBoardConflictMessage } from "../../api/boards/installed-board-conflict";
import { publishedBoards } from "../../api/boards/published-boards";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import type { BoardInfoEditorState, BoardInfoInstallStatus, InstallProgress } from "./BoardInfoEditorModel";

const DELETE_AND_CONTINUE = "Delete & continue";

export class BoardInfoInstallModel {
    private readonly activeDownloads = new Map<string, string>();
    private readonly cancelled = new Set<string>();

    constructor(
        private readonly state: TComponentState<BoardInfoEditorState>,
        private readonly ensureInstallDir: () => Promise<void>,
    ) {}

    recomputeMatches(source: { path: string; kind: "file" | "folder" }, fileName: string,
        catalogId?: string, sourceKey?: string): { matches: PublishedCatalogEntry[]; sourceKey?: string } {
        const matches = source.kind === "folder"
            ? publishedBoards.catalogBoardsForFolder(source.path)
            : publishedBoards.catalogBoardsForFile(fileName);
        const installed = catalogId ? boardInstallRegistry.getById(catalogId) : undefined;
        const preferred = sourceKey ?? (installed ? installed.source ?? boardGitCatalog.getDefaultKey() : undefined);
        const catalog = publishedBoards.getCatalog();
        const selected = catalogId ? catalog.find((board) => board.id === catalogId
            && (preferred ? board.sourceKey === preferred : true)) : undefined;
        if (catalogId && selected && !matches.some((board) => board.id === catalogId && board.sourceKey === selected.sourceKey)) {
            matches.push(selected);
        }
        return { matches, sourceKey: sourceKey ?? selected?.sourceKey };
    }

    installStateOf(entry: Pick<PublishedCatalogEntry, "id" | "sourceKey">): BoardInfoInstallStatus {
        const key = publishedBoardIdentity(entry.sourceKey, entry.id);
        const installUi = this.state.get().installUi[key];
        const candidate = boardInstallRegistry.getById(entry.id);
        const installedEntry = (candidate?.source ?? boardGitCatalog.getDefaultKey()) === entry.sourceKey ? candidate : undefined;
        if (candidate && !installedEntry) {
            const sourceKey = candidate.source ?? boardGitCatalog.getDefaultKey() ?? "";
            const sourceName = boardGitCatalog.getSource(sourceKey)?.displayName ?? sourceKey;
            return { installState: "error", conflict: true, error: t("board.installedIdConflict", { id: entry.id, source: sourceName }) };
        }
        let installState: BoardInfoInstallStatus["installState"] = "available";
        let root: string | undefined;
        if (installUi?.phase === "downloading" || installUi?.phase === "installing-git") installState = installUi.phase;
        else if (installedEntry) {
            root = installedEntry.root;
            installState = boardRegistry.isTrusted(root) ? "registered" : "downloaded";
        } else if (installUi?.phase === "error") installState = "error";
        return { installState, ...(root !== undefined ? { root } : {}),
            ...(installUi?.received !== undefined ? { received: installUi.received } : {}),
            ...(installUi?.total !== undefined ? { total: installUi.total } : {}),
            ...(installUi?.error !== undefined ? { error: installUi.error } : {}) };
    }

    async download(entry: PublishedCatalogEntry): Promise<void> {
        const conflict = await installedBoardConflictMessage(entry.id);
        if (conflict) {
            this.setInstallUi(entry, { phase: "error", error: conflict });
            return;
        }
        await this.ensureInstallDir();
        const dir = this.state.get().installDir;
        if (!dir) return;
        await boardGitCatalog.load();
        const source = boardGitCatalog.getSource(entry.sourceKey);
        const offer = selectBoardOffer({ ...entry, isDefault: source?.isDefault },
            boardGitCatalog.get(entry.sourceKey), undefined, source?.enabled ?? false);
        if (!source?.enabled || !offer) {
            this.setInstallUi(entry, { phase: "error", error: t("board.catalogSourceDisabled") });
            return;
        }
        const targetRoot = fpJoin(dir, entry.id);
        if (await fs.exists(targetRoot)) {
            const tracked = boardInstallRegistry.getByRoot(targetRoot);
            if (!tracked || tracked.id !== entry.id) {
                const choice = await showConfirmationDialog({
                    title: t("board.folderAlreadyExistsTitle"),
                    message: t("board.folderWillBeDeleted", { path: targetRoot }),
                    buttons: [dialogButton(DELETE_AND_CONTINUE), dialogButton(DialogButton.cancel)],
                });
                if (choice !== DELETE_AND_CONTINUE) return;
                const changedConflict = await installedBoardConflictMessage(entry.id);
                if (changedConflict) {
                    this.setInstallUi(entry, { phase: "error", error: changedConflict });
                    return;
                }
                const currentSource = await api.listBoardCatalogSources();
                if (!currentSource.some((item) => item.key === entry.sourceKey && item.enabled)) {
                    this.setInstallUi(entry, { phase: "error", error: t("board.publishSourceDisabled") });
                    return;
                }
                try { await fs.removeDir(targetRoot, true); }
                catch (error) {
                    this.setInstallUi(entry, { phase: "error", error: errMessage(error, t("board.failedDeleteExistingFolder")) });
                    return;
                }
            }
        }
        if (offer?.target.kind === "git") {
            const lateConflict = await installedBoardConflictMessage(entry.id);
            if (lateConflict) { this.setInstallUi(entry, { phase: "error", error: lateConflict }); return; }
            const enabled = await api.listBoardCatalogSources();
            if (!enabled.some((item) => item.key === entry.sourceKey && item.enabled)) {
                this.setInstallUi(entry, { phase: "error", error: t("board.catalogSourceDisabled") }); return;
            }
            this.setInstallUi(entry, { phase: "installing-git" });
            try {
                await ui.showProgress(downloadBoard(entry, dir), t("board.installingGitBoard", { version: offer.target.release.version }));
                this.clearInstallUi(entry);
            } catch (error) {
                const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
                const message = code === BOARD_LOCAL_CHANGES ? t("board.gitTrackedChanges")
                    : code === BOARD_INCOMPATIBLE ? t("board.gitIncompatibleTarget")
                        : code === BOARD_TARGET_MOVED ? t("board.gitTargetMoved")
                            : errMessage(error, t("board.downloadFailed"));
                this.setInstallUi(entry, { phase: "error", error: message });
            }
            return;
        }
        if (!entry.archive) {
            this.setInstallUi(entry, { phase: "error", error: t("board.gitVersionUnavailableInSource") });
            return;
        }
        const identity = publishedBoardIdentity(entry.sourceKey, entry.id);
        const lateConflict = await installedBoardConflictMessage(entry.id);
        if (lateConflict) { this.setInstallUi(entry, { phase: "error", error: lateConflict }); return; }
        const enabled = await api.listBoardCatalogSources();
        if (!enabled.some((item) => item.key === entry.sourceKey && item.enabled)) {
            this.setInstallUi(entry, { phase: "error", error: t("board.catalogSourceDisabled") }); return;
        }
        const installId = crypto.randomUUID();
        this.activeDownloads.set(identity, installId);
        this.setInstallUi(entry, { phase: "downloading", received: 0, total: entry.archive.size });
        const unsubscribe = rendererEvents.eBoardInstallProgress.subscribe((progress) => {
            if (progress.installId === installId) this.setInstallUi(entry, {
                phase: "downloading", received: progress.receivedBytes, total: progress.totalBytes,
            });
        });
        try {
            await downloadBoard(entry, dir, installId);
            this.clearInstallUi(entry);
        } catch (error) {
            if (this.cancelled.has(installId)) this.clearInstallUi(entry);
            else this.setInstallUi(entry, { phase: "error", error: errMessage(error, t("board.downloadFailed")) });
        } finally {
            unsubscribe();
            this.activeDownloads.delete(identity);
            this.cancelled.delete(installId);
        }
    }

    cancelDownload(entry: PublishedCatalogEntry): void {
        const installId = this.activeDownloads.get(publishedBoardIdentity(entry.sourceKey, entry.id));
        if (!installId) return;
        this.cancelled.add(installId);
        void api.cancelBoardDownload(installId);
    }

    async deleteDownload(entry: PublishedCatalogEntry): Promise<void> {
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getById(entry.id);
        if ((installed?.source ?? boardGitCatalog.getDefaultKey()) !== entry.sourceKey) return;
        const root = installed?.root;
        if (root && (await fs.exists(root))) {
            await boardInstallRegistry.load();
            const current = boardInstallRegistry.getById(entry.id);
            if (current?.root !== root || (current.source ?? boardGitCatalog.getDefaultKey()) !== entry.sourceKey) return;
            try { await fs.removeDir(root, true); }
            catch (error) { ui.notify(errMessage(error, t("api.failedToDeleteBoardFolder")), "error"); return; }
        }
        await boardInstallRegistry.remove(entry.id);
        this.clearInstallUi(entry);
    }

    setInstallUi(entry: Pick<PublishedCatalogEntry, "id" | "sourceKey">, progress: InstallProgress): void {
        const key = publishedBoardIdentity(entry.sourceKey, entry.id);
        this.state.update((state) => { state.installUi = { ...state.installUi, [key]: progress }; });
    }

    clearInstallUi(entry: Pick<PublishedCatalogEntry, "id" | "sourceKey">): void {
        const key = publishedBoardIdentity(entry.sourceKey, entry.id);
        this.state.update((state) => { const next = { ...state.installUi }; delete next[key]; state.installUi = next; });
    }
}
