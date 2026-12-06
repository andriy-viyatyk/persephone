import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { PublishedBoardInfo } from "../../../ipc/api-param-types";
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
import type { BoardInfoEditorState, BoardInfoInstallStatus, InstallProgress } from "./BoardInfoEditorModel";

const DELETE_AND_CONTINUE = "Delete & continue";

export class BoardInfoInstallModel {
    private readonly activeDownloads = new Map<string, string>();
    private readonly cancelled = new Set<string>();

    constructor(
        private readonly state: TComponentState<BoardInfoEditorState>,
        private readonly ensureInstallDir: () => Promise<void>,
    ) {}

    installStateOf(entry: Pick<PublishedBoardInfo, "id">): BoardInfoInstallStatus {
        const installUi = this.state.get().installUi[entry.id];
        const installedEntry = boardInstallRegistry.getById(entry.id);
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

    async download(entry: PublishedBoardInfo): Promise<void> {
        await this.ensureInstallDir();
        const dir = this.state.get().installDir;
        if (!dir) return;
        await boardGitCatalog.load();
        const sourceKey = boardGitCatalog.getDefaultKey();
        const offer = sourceKey ? selectBoardOffer(entry, boardGitCatalog.get(sourceKey), undefined) : undefined;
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
                try { await fs.removeDir(targetRoot, true); }
                catch (error) {
                    this.setInstallUi(entry.id, { phase: "error", error: errMessage(error, t("board.failedDeleteExistingFolder")) });
                    return;
                }
            }
        }
        if (offer?.target.kind === "git") {
            this.setInstallUi(entry.id, { phase: "installing-git" });
            try {
                await ui.showProgress(downloadBoard(entry, dir), t("board.installingGitBoard", { version: offer.target.release.version }));
                this.clearInstallUi(entry.id);
            } catch (error) {
                const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
                const message = code === BOARD_LOCAL_CHANGES ? t("board.gitTrackedChanges")
                    : code === BOARD_INCOMPATIBLE ? t("board.gitIncompatibleTarget")
                        : code === BOARD_TARGET_MOVED ? t("board.gitTargetMoved")
                            : errMessage(error, t("board.downloadFailed"));
                this.setInstallUi(entry.id, { phase: "error", error: message });
            }
            return;
        }
        const installId = crypto.randomUUID();
        this.activeDownloads.set(entry.id, installId);
        this.setInstallUi(entry.id, { phase: "downloading", received: 0, total: entry.archive.size });
        const unsubscribe = rendererEvents.eBoardInstallProgress.subscribe((progress) => {
            if (progress.installId === installId) this.setInstallUi(entry.id, {
                phase: "downloading", received: progress.receivedBytes, total: progress.totalBytes,
            });
        });
        try {
            await downloadBoard(entry, dir, installId);
            this.clearInstallUi(entry.id);
        } catch (error) {
            if (this.cancelled.has(installId)) this.clearInstallUi(entry.id);
            else this.setInstallUi(entry.id, { phase: "error", error: errMessage(error, t("board.downloadFailed")) });
        } finally {
            unsubscribe();
            this.activeDownloads.delete(entry.id);
            this.cancelled.delete(installId);
        }
    }

    cancelDownload(entry: PublishedBoardInfo): void {
        const installId = this.activeDownloads.get(entry.id);
        if (!installId) return;
        this.cancelled.add(installId);
        void api.cancelBoardDownload(installId);
    }

    setInstallUi(id: string, progress: InstallProgress): void {
        this.state.update((state) => { state.installUi = { ...state.installUi, [id]: progress }; });
    }

    clearInstallUi(id: string): void {
        this.state.update((state) => { const next = { ...state.installUi }; delete next[id]; state.installUi = next; });
    }
}
