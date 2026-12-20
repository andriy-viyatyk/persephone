import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import { publishedBoardIdentity } from "../../../shared/board/published-catalog-projection";
import type { BoardOfferTarget } from "../../../shared/board/board-offer";
import { errMessage } from "../../../shared/utils";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardRegistry } from "../../api/boards/board-registry";
import { gitBoardErrorMessage } from "../../api/boards/board-git-errors";
import { boardVersionInstaller } from "../../api/boards/board-version-install";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { fs } from "../../api/fs";
import { ui } from "../../api/ui";
import type { TComponentState } from "../../core/state/state";
import { t } from "../../../shared/i18n/t";
import { installedIdConflictText } from "../../api/boards/installed-board-conflict";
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
        const preferred = this.preferredSourceKey(catalogId, sourceKey);
        const catalog = publishedBoards.getCatalog();
        const selected = catalogId ? catalog.find((board) => board.id === catalogId
            && (preferred ? board.sourceKey === preferred : true)) : undefined;
        if (catalogId && selected && (publishedBoards.isDiscoverable(selected) || boardInstallRegistry.getById(catalogId))
            && !matches.some((board) => board.id === catalogId && board.sourceKey === selected.sourceKey)) {
            matches.push(selected);
        }
        return { matches, sourceKey: sourceKey ?? selected?.sourceKey };
    }

    /** Explicit source, else the owning source of the installed board with this catalog id. */
    preferredSourceKey(catalogId: string | undefined, sourceKey?: string): string | undefined {
        const installed = catalogId ? boardInstallRegistry.getById(catalogId) : undefined;
        return sourceKey ?? boardGitCatalog.owningSourceKey(installed);
    }

    installStateOf(entry: Pick<PublishedCatalogEntry, "id" | "sourceKey">): BoardInfoInstallStatus {
        const key = publishedBoardIdentity(entry.sourceKey, entry.id);
        const installUi = this.state.get().installUi[key];
        const candidate = boardInstallRegistry.getById(entry.id);
        const installedEntry = boardGitCatalog.owningSourceKey(candidate) === entry.sourceKey ? candidate : undefined;
        if (candidate && !installedEntry) {
            return { installState: "error", conflict: true, error: installedIdConflictText(candidate) };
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
        await this.ensureInstallDir();
        const dir = this.state.get().installDir;
        if (!dir) return;
        const installId = crypto.randomUUID();
        const identity = publishedBoardIdentity(entry.sourceKey, entry.id);
        try {
            const root = await boardVersionInstaller.installLatest(entry, dir, {
                installId,
                confirmReplaceFolder: (path) => this.confirmReplaceFolder(path),
                track: (start, target) => this.track(entry, identity, installId, start, target),
            });
            if (root !== undefined) this.clearInstallUi(entry);
        } catch (error) {
            if (this.cancelled.has(installId)) this.clearInstallUi(entry);
            else this.setInstallUi(entry, { phase: "error", error: gitBoardErrorMessage(error, "board.downloadFailed") });
        } finally {
            this.activeDownloads.delete(identity);
            this.cancelled.delete(installId);
        }
    }

    private async confirmReplaceFolder(path: string): Promise<boolean> {
        const choice = await showConfirmationDialog({
            title: t("board.folderAlreadyExistsTitle"),
            message: t("board.folderWillBeDeleted", { path }),
            buttons: [dialogButton(DELETE_AND_CONTINUE), dialogButton(DialogButton.cancel)],
        });
        return choice === DELETE_AND_CONTINUE;
    }

    /** Show the install phase (Git progress toast, or ZIP download progress with cancel) around the actual work. */
    private async track<T>(entry: PublishedCatalogEntry, identity: string, installId: string,
        start: () => Promise<T>, target: BoardOfferTarget): Promise<T> {
        if (target.kind === "git") {
            this.setInstallUi(entry, { phase: "installing-git" });
            return ui.showProgress(start(), t("board.installingGitBoard", { version: target.release.version }));
        }
        this.activeDownloads.set(identity, installId);
        this.setInstallUi(entry, { phase: "downloading", received: 0, total: entry.archive?.size });
        const unsubscribe = rendererEvents.eBoardInstallProgress.subscribe((progress) => {
            if (progress.installId === installId) this.setInstallUi(entry, {
                phase: "downloading", received: progress.receivedBytes, total: progress.totalBytes,
            });
        });
        try { return await start(); }
        finally { unsubscribe(); }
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
        if (boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey) return;
        const root = installed?.root;
        if (root && (await fs.exists(root))) {
            await boardInstallRegistry.load();
            const current = boardInstallRegistry.getById(entry.id);
            if (current?.root !== root || boardGitCatalog.owningSourceKey(current) !== entry.sourceKey) return;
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
