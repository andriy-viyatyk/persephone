import { api } from "../../../ipc/renderer/api";
import type { PublishedBoardArchive } from "../../../ipc/api-param-types";
import { boardFolderRemoval } from "../../../shared/board/board-folder-removal";
import { BoardRoot } from "../../../shared/board/board-root";
import type { BoardCheckoutRef } from "../../../shared/board/board-checkout";
import { createLinkData } from "../../../shared/link-data";
import { errMessage } from "../../../shared/utils";
import { getActiveLocale } from "../../../shared/i18n/active-locale";
import { t } from "../../../shared/i18n/t";
import { encodePersephoneBoardLink } from "../../content/persephone-board-link";
import { fpBasename, fpDirname, fpJoin } from "../../core/utils/file-path";
import { app } from "../app";
import { editorCategories } from "../editor-categories";
import { fs } from "../fs";
import { pages } from "../pages";
import type { PageModel } from "../pages/PageModel";
import { ui } from "../ui";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { DialogButton } from "../dialogs/dialog-buttons";
import { boardInstallRegistry, requireGitCheckout, sameInstalledBoardEntry, type InstalledBoardEntry } from "./board-install-registry";
import { boardGitCatalog } from "./board-git-catalog";
import { boardRegistry } from "./board-registry";
import { asBoardHostEditor } from "./board-host-editor";
import { isBoardRootBusy } from "./busy-boards";
import { invalidateBoardDisplayText } from "./board-display-text";
import { installVersion, renameReleasedFolder } from "./board-install";
import { readBoardManifest } from "./board-manifest-io";
import { publishedBoardDisplayText } from "./published-board-display-text";
import { publishedBoards } from "./published-boards";
import { reconcileGitBoard, switchGitBoardFiles } from "./board-git-install";
import { afterInstalledBoardChanged } from "./installed-board-refresh";
import { knownGitBoardErrorMessage } from "./board-git-errors";
import { isCatalogCancel } from "../catalog/catalog-download-progress";

type IdleAction = "updating" | "deleting" | "removing";

const CLOSE_BOARD_AND_CONTINUE = "Close board & continue";

const BUSY_KEY = { updating: "api.boardBusyUpdating", deleting: "api.boardBusyDeleting", removing: "api.boardBusyRemoving" } as const;
const OPEN_KEY = { updating: "api.boardOpenUpdating", deleting: "api.boardOpenDeleting", removing: "api.boardOpenRemoving" } as const;

/**
 * Owns operations that stop using a board. Keep their guard, page release, service stop, disk,
 * trust, install-registry, and display-text steps in one place.
 */
class BoardLifecycle {
    /** Take the board at `root` off every page showing it (unsaved content-host changes still get
     *  their prompt). A page left with no editor at all closes; a page that keeps another editor
     *  (an Explorer panel, for example) stays open and shows its empty state. */
    async releasePages(root: string): Promise<boolean> {
        for (const page of pages.boardPageRouter.findPagesByBoardRoot(root)) {
            if (!(await releaseBoardFromPage(page))) return false;
            if (page.editors.length === 0) await page.close();
        }
        return true;
    }

    /** Remove trust. Local boards stay on disk. `consented`: the caller already holds the user's
     *  consent or the documented contract is "no dialog" (`app.boards.unregisterBoard`): no busy
     *  refusal, no page prompt. */
    async unregister(root: string, opts?: { consented?: boolean }): Promise<boolean> {
        await boardRegistry.load();
        if (boardRegistry.isBundled(root)) {
            throw new Error(`"${root}" is bundled with Persephone and cannot be unregistered. Disable it instead.`);
        }
        if (!(await this.release(root, "removing", opts?.consented === true))) return false;
        await api.stopModuleService(root);
        await boardRegistry.untrust(root); // this window's untrust makes editorCategories prune the pin
        invalidateBoardDisplayText(root);
        return true;
    }

    /** Before the folder at `root` is replaced: the busy refusal and "Close board & continue". */
    releaseForReplace(root: string): Promise<boolean> {
        return this.release(root, "updating", false);
    }

    /** The folder at `root` was replaced: the trust was given to the old files. */
    async forgetReplaced(root: string): Promise<void> {
        try {
            await boardRegistry.load();
            await boardRegistry.untrust(root);
            invalidateBoardDisplayText(root);
        } catch (error) {
            void ui.notify(errMessage(error), "warning");
        }
    }

    /** Delete a board folder. The caller has confirmed. A folder that is already gone skips steps 1-4. With
     *  `expected`, the answer was given for that record: another one refuses. */
    async delete(root: string, options?: { expected?: InstalledBoardEntry }): Promise<boolean> {
        await boardRegistry.load();
        if (boardRegistry.isBundled(root)) return false;
        await boardInstallRegistry.load();
        const installedBeforeDelete = boardInstallRegistry.getByRoot(root);
        if (options?.expected
            && !sameInstalledBoardEntry(installedBeforeDelete, options.expected, { ignoreInstalledAt: true })) return false;
        if (await fs.exists(root)) {
            // Nothing may hold the folder open: on Windows a live handle inside it makes the files delete but the
            // folder itself fail with ENOTEMPTY (US-1407).
            if (!(await this.release(root, "deleting", false))) return false;
            try {
                await api.stopModuleService(root);
                await boardInstallRegistry.load();
                const current = boardInstallRegistry.getByRoot(root);
                if (installedBeforeDelete
                    ? !sameInstalledBoardEntry(current, installedBeforeDelete, { ignoreInstalledAt: true })
                    : current !== undefined) return false;
                await fs.removeDir(root, true);
            } catch (err) {
                void ui.notify(errMessage(err, t("api.failedToDeleteBoardFolder")), "error");
                return false;
            }
        }
        await boardRegistry.untrust(root);
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getByRoot(root);
        if (installed) await boardInstallRegistry.remove(installed.id);
        // Last and best effort: the board is gone already, and a leftover index does no harm.
        await this.dropGitIndex(installedBeforeDelete);
        invalidateBoardDisplayText(root);
        return true;
    }

    /** Catalog uninstall. `boardFolderRemoval` says whether the folder goes, and the question names it.
     *  True means uninstalled, with or without the folder. */
    async uninstall(catalogId: string, fallbackName?: string): Promise<boolean> {
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getById(catalogId);
        if (!installed) throw new Error(`Board not installed: "${catalogId}"`);
        const catalogEntry = publishedBoards.entryForInstalled(installed);
        const manifest = await readBoardManifest(installed.root);
        const displayName = catalogEntry
            ? publishedBoardDisplayText(catalogEntry, getActiveLocale()).name
            : fallbackName ?? (manifest?.name?.trim() || fpBasename(installed.root));
        const removal = boardFolderRemoval(installed);
        const params = { name: displayName, path: installed.root };
        // Own words: "Remove" and "Delete" read alike, above all translated, and one of them deletes.
        const keepFolderButton = { id: "Keep folder", label: t("api.uninstallBoardKeepFolderButton") };
        const deleteFolderButton = { id: "Delete folder", label: t("api.uninstallBoardDeleteFolderButton"), danger: true };
        const question = removal === "delete"
            ? { message: t("api.deleteBoardConfirmation", params), title: t("api.deleteBoardTitle"),
                buttons: [DialogButton.delete] }
            : removal === "keep-published"
                ? { message: t("api.uninstallBoardKeepPublished", params), title: t("api.uninstallBoardTitle"),
                    buttons: [DialogButton.remove] }
                // Nothing proves an install: the app never picks deletion here, the user may.
                : { message: t("api.uninstallBoardKeepUnknown", params), title: t("api.uninstallBoardTitle"),
                    buttons: [keepFolderButton, deleteFolderButton] };
        // Not `ui.confirm`: it takes no button with its own label.
        const choice = await showConfirmationDialog({
            message: question.message,
            title: question.title,
            buttons: [...question.buttons, DialogButton.cancel],
        });
        if (choice === DialogButton.delete || choice === deleteFolderButton.id) {
            return this.delete(installed.root, { expected: installed });
        }
        if (choice === DialogButton.remove || choice === keepFolderButton.id) return this.keepFolder(installed);
        return false;
    }

    /** Uninstall that leaves the folder: its pages, service, trust, record and Git index go. */
    private async keepFolder(expected: InstalledBoardEntry): Promise<boolean> {
        const { root } = expected;
        await boardRegistry.load();
        if (!(await this.release(root, "removing", false))) return false;
        await api.stopModuleService(root);
        await boardInstallRegistry.load();
        if (!sameInstalledBoardEntry(boardInstallRegistry.getById(expected.id), expected,
            { ignoreInstalledAt: true })) return false;
        // Trust first: when the record write fails, the board is still recorded and Uninstall works again.
        await boardRegistry.untrust(root);
        await boardInstallRegistry.remove(expected.id);
        await this.dropGitIndex(expected);
        invalidateBoardDisplayText(root);
        return true;
    }

    private async dropGitIndex(entry: InstalledBoardEntry | undefined): Promise<void> {
        if (!entry?.source) return;
        try {
            await api.dropGitBoardIndex({ sourceKey: entry.source, boardId: entry.id, root: entry.root });
        } catch (error) { console.warn(`Could not drop the Git index of an uninstalled board: ${errMessage(error)}`); }
    }

    /** Rename the folder in place, carrying trust, pin, install record and open pages. Returns the new root. */
    async rename(boardRoot: string, newName: string): Promise<string> {
        await boardRegistry.load();
        if (boardRegistry.isBundled(boardRoot)) return boardRoot;
        if (isBoardRootBusy(boardRoot)) throw new Error("Cannot rename a board while it is running (busy). Stop it first.");
        const newRoot = fpJoin(fpDirname(boardRoot), newName);
        if (BoardRoot.from(newRoot).equals(boardRoot)) return boardRoot;
        if (await fs.exists(newRoot)) throw new Error(`Cannot rename: "${newRoot}" already exists.`);

        // Capture BEFORE the rename: both are looked up by the old root.
        await boardInstallRegistry.load();
        const installEntry = boardInstallRegistry.getByRoot(boardRoot);
        const matchingPages = pages.boardPageRouter.findPagesByBoardRoot(boardRoot);

        await api.stopModuleService(boardRoot);
        await boardInstallRegistry.load();
        const currentInstallEntry = boardInstallRegistry.getByRoot(boardRoot);
        if (installEntry ? !sameInstalledBoardEntry(currentInstallEntry, installEntry, { ignoreInstalledAt: true }) : currentInstallEntry !== undefined) {
            throw new Error(t("board.gitBoardChangedWhileRenaming"));
        }
        if (currentInstallEntry) {
            // One step, so no load() sees the old root without a manifest and drops the record.
            await boardInstallRegistry.recordWithFiles({ ...currentInstallEntry, root: newRoot }, currentInstallEntry, {
                apply: () => renameReleasedFolder(boardRoot, newRoot),
                undo: () => renameReleasedFolder(newRoot, boardRoot),
            });
        } else {
            await renameReleasedFolder(boardRoot, newRoot);
        }
        if (currentInstallEntry?.source) {
            // The index of the new root is built on the next status check.
            try {
                await api.dropGitBoardIndex({ sourceKey: currentInstallEntry.source, boardId: currentInstallEntry.id, root: boardRoot });
            } catch (error) { console.warn(`Could not drop the Git index of a renamed board: ${errMessage(error)}`); }
        }
        editorCategories.moveBoardRef(boardRoot, newRoot);
        // The record moves as it is: a rename grants nothing and a pending permission change stays pending.
        // Also drops a stale record of the new path.
        // The folder has its new name already, so a failure leaves the board untrusted there and the rename goes on.
        try {
            await boardRegistry.move(boardRoot, newRoot);
        } catch (error) {
            void ui.notify(errMessage(error), "warning");
        }
        invalidateBoardDisplayText(boardRoot);
        for (const page of matchingPages) {
            const host = asBoardHostEditor(page.mainEditor);
            if (!host?.boardRoot) continue;
            await app.events.openRawLink.sendAsync(createLinkData(encodePersephoneBoardLink(newRoot), {
                pageId: page.id,
                sourceId: "app-api",
                explorerRoot: fpDirname(newRoot),
            }));
        }
        return newRoot;
    }

    /** Swap an installed board to a specific published version (update, rollback, forward). Never throws (toasts). */
    async installVersion(args: {
        root: string; id: string; name: string; archive: PublishedBoardArchive; version: string; minAppVersion?: string;
    }): Promise<boolean> {
        await boardInstallRegistry.load();
        const installed = boardInstallRegistry.getById(args.id);
        if (installed?.source) {
            void ui.notify(t("api.gitBoardZipUpdateRefused"), "warning");
            return false;
        }
        if (!installed) return false;
        const sourceKey = boardGitCatalog.owningSourceKey(installed);
        if (!boardGitCatalog.isSourceEnabled(sourceKey)) return false;
        if (!publishedBoards.isCompatible(args.minAppVersion)) {
            void ui.notify(t("api.boardVersionRequiresApp", { version: args.minAppVersion! }), "warning");
            return false;
        }
        if (!(await this.release(args.root, "updating", false))) return false;
        await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
        if (!sameInstalledBoardEntry(boardInstallRegistry.getById(args.id), installed)
            || !boardGitCatalog.isSourceEnabled(sourceKey)) return false;
        const catalogEntry = publishedBoards.entryForInstalled(installed);
        const displayName = catalogEntry
            ? publishedBoardDisplayText(catalogEntry, getActiveLocale()).name
            : args.name;
        try {
            await ui.showProgress(
                installVersion(args.id, args.archive, args.version, { preSwap: async () => this.isIdle(args.root) }),
                t("api.installingBoard", { name: displayName, version: args.version }),
            );
            void ui.notify(t("api.boardInstalled", { name: displayName, version: args.version }), "success");
            return true;
        } catch (err) {
            void ui.notify(t("api.boardInstallFailed", { error: errMessage(err) }), "error");
            return false;
        }
    }

    async switchGitBoard(root: string, ref: BoardCheckoutRef): Promise<boolean> {
        await boardInstallRegistry.load();
        const original = boardInstallRegistry.getByRoot(root);
        if (!original?.source) return false;
        const entry = await reconcileGitBoard(original);
        if (!sameInstalledBoardEntry(boardInstallRegistry.getByRoot(root), entry, { ignoreInstalledAt: true })) return false;
        if (!(await this.release(root, "updating", false))) return false;
        await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
        if (!sameInstalledBoardEntry(boardInstallRegistry.getByRoot(root), entry)
            || !boardGitCatalog.isSourceEnabled(entry.source)) return false;
        try {
            await api.stopModuleService(root);
            await boardInstallRegistry.load();
            const current = boardInstallRegistry.getByRoot(root);
            if (!sameInstalledBoardEntry(current, entry, { ignoreInstalledAt: true }) || !boardGitCatalog.isSourceEnabled(entry.source)) return false;
            if (!this.isIdle(root)) return false;
            const catalogEntry = publishedBoards.getCatalog().find((board) => board.id === entry.id
                && board.sourceKey === entry.source);
            const displayName = catalogEntry
                ? publishedBoardDisplayText(catalogEntry, getActiveLocale()).name
                : entry.id;
            const installed = await switchGitBoardFiles(entry, ref, t("api.installingBoard", { name: displayName,
                version: ref.kind === "release" ? ref.version : t("board.unreleasedGitVersion") }));
            await afterInstalledBoardChanged(root);
            void ui.notify(t("api.boardInstalled", { name: displayName, version: installed.version }), "success");
            return true;
        } catch (error) {
            if (!isCatalogCancel(error)) this.notifyGitError(error);
            return false;
        }
    }

    async discardGitBoardChanges(root: string): Promise<boolean> {
        await boardInstallRegistry.load();
        const original = boardInstallRegistry.getByRoot(root);
        if (!original?.source) return false;
        const entry = await reconcileGitBoard(original);
        if (!sameInstalledBoardEntry(boardInstallRegistry.getByRoot(root), entry, { ignoreInstalledAt: true })) return false;
        if (!(await this.release(root, "updating", false))) return false;
        try {
            await api.stopModuleService(root);
            await boardInstallRegistry.load();
            const current = boardInstallRegistry.getByRoot(root);
            if (!sameInstalledBoardEntry(current, entry, { ignoreInstalledAt: true })) return false;
            if (!this.isIdle(root)) return false;
            const checkout = requireGitCheckout(entry);
            await ui.showProgress(api.discardGitBoardChanges({ sourceKey: checkout.source, boardId: entry.id,
                root, path: entry.path, commit: checkout.commit, treeHash: checkout.treeHash }), t("board.discardGitChangesProgress"));
            const reconciled = boardInstallRegistry.getByRoot(root);
            if (reconciled?.source) await reconcileGitBoard(reconciled);
            await afterInstalledBoardChanged(root);
            return true;
        } catch (error) {
            this.notifyGitError(error);
            return false;
        }
    }

    private notifyGitError(error: unknown): void {
        const known = knownGitBoardErrorMessage(error);
        if (known) void ui.notify(known, "warning");
        else void ui.notify(t("api.boardInstallFailed", { error: errMessage(error) }), "error");
    }

    /** Guard + page release (steps 1-2). `consented` skips the busy refusal and the page prompt. */
    private async release(root: string, action: IdleAction, consented: boolean): Promise<boolean> {
        if (!consented && isBoardRootBusy(root)) {
            void ui.notify(t(BUSY_KEY[action]), "warning");
            return false;
        }
        const matchingPages = pages.boardPageRouter.findPagesByBoardRoot(root);
        if (matchingPages.length && !consented) {
            const choice = await ui.confirm(t(OPEN_KEY[action], { count: matchingPages.length }), {
                title: t("api.boardOpenTitle"),
                buttons: [CLOSE_BOARD_AND_CONTINUE, DialogButton.cancel],
            });
            if (choice !== CLOSE_BOARD_AND_CONTINUE) return false;
        }
        for (const page of matchingPages) {
            if (!(await releaseBoardFromPage(page))) return false;
        }
        return true;
    }

    /** No service is busy with the board and no page shows it. */
    isIdle(root: string): boolean {
        return !isBoardRootBusy(root) && pages.boardPageRouter.findPagesByBoardRoot(root).length === 0;
    }
}

/**
 * Take the board off a page without closing the tab: confirm any unsaved content-host changes
 * (exactly what `page.close()` would have asked), then detach and dispose the board editor.
 * `detach` nulls the page's `mainEditorId`, so the tab stays open and renders the empty-page
 * state — the user keeps their tab and can reopen the board into it.
 *
 * Detaching explicitly rather than calling `setMainEditor(null)` is deliberate: that path only
 * disposes an old main that fails its survival criteria, and it skips `beforeNavigateAway` when
 * the new main is null — so a board declaring secondary views would still count as a panel
 * contributor and live on in the sidebar, webview and all. The whole point here is that nothing
 * of the board survives, because its folder is about to be renamed or deleted.
 *
 * Returns false only when the user cancels the unsaved-changes prompt.
 */
async function releaseBoardFromPage(page: PageModel): Promise<boolean> {
    const editor = page.mainEditor;
    if (!editor) return true;
    const pull = editor.contentHost?.remoteEdits.pull();
    if (pull) {
        await pull;
        if (page.mainEditor !== editor) return false;
    }
    if (editor.modified && !(await page.leave.ask(editor))) return false;
    page.detach(editor);
    await editor.dispose();
    return true;
}

export const boardLifecycle = new BoardLifecycle();
