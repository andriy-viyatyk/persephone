/**
 * Board install orchestration. Turns a catalog entry into an
 * installed-but-untrusted board on disk: download (main, streamed + sha256-verified) →
 * extract (single-pass, zip-slip-guarded) → validate it is a real board → record in the
 * install registry. Trusts NOTHING — registration is a separate consent step
 *. `updateBoard` reinstalls an existing board in place via a
 * temp-extract + folder swap so a failed download never destroys a working board.
 */
import { api } from "../../../ipc/renderer/api";
import { fs } from "../fs";
import { archiveService } from "../archive-service";
import { fpJoin, fpDirname } from "../../core/utils/file-path";
import { readBoardManifest } from "./board-manifest-io";
import { PublishedBoardArchive, PublishedBoardInfo } from "../../../ipc/api-param-types";
import { boardInstallRegistry } from "./board-install-registry";
import { boardRegistry } from "./board-registry";
import { invalidateBoardDisplayText } from "./board-display-text";
import { customEditorRegistry } from "./custom-editor-registry";
import { assertContained } from "./board-install-path";
import { boardLifecycle } from "./board-lifecycle";
import { boardGitCatalog } from "./board-git-catalog";
import { selectBoardOffer } from "../../../shared/board/board-offer";
import { installGitBoardRelease } from "./board-git-install";
import { adoptDefaultSource } from "./board-git-adoption";
import { t } from "../../../shared/i18n/t";

function newInstallId(): string {
    return crypto.randomUUID();
}

/**
 * Defense-in-depth path-containment guard: refuse any install/staging path that resolves outside
 * its intended parent folder. The catalog `id` is already charset-validated in the main service
 * (`isSafeBoardId`), so this should never trip in practice — but building a filesystem path from a
 * network-supplied `id` warrants a second, local barrier regardless of who the caller is.
 */
/**
 * Download → verify → extract → validate → record a board into `<targetParentDir>/<id>`.
 * Returns the install root. Trusts NOTHING (registration is a separate step). Throws on
 * checksum/network/extract failure, or if the target folder already holds a DIFFERENT board.
 */
export async function downloadBoard(
    entry: PublishedBoardInfo,
    targetParentDir: string,
    installId: string = newInstallId(),
    forceZip = false,
): Promise<string> {
    const root = fpJoin(targetParentDir, entry.id);
    assertContained(targetParentDir, root);

    await boardGitCatalog.load();
    await boardInstallRegistry.load();
    let installed = boardInstallRegistry.getByRoot(root);
    const sourceKey = installed?.source ?? boardGitCatalog.getDefaultKey();
    const offer = selectBoardOffer(entry, sourceKey ? boardGitCatalog.get(sourceKey) : undefined, installed);
    const selectedTarget = installed?.source ? offer?.update : offer?.target;
    if (!forceZip && installed?.source && !selectedTarget) return root;
    if (!forceZip && selectedTarget?.kind === "git") {
        if (installed && !installed.source) {
            const result = boardGitCatalog.get(selectedTarget.sourceKey)?.result;
            if (result) {
                await adoptDefaultSource(result);
                await boardInstallRegistry.load();
                installed = boardInstallRegistry.getByRoot(root);
            }
        }
        if (installed?.source) {
            const ok = await boardLifecycle.switchGitBoard(root, selectedTarget.ref);
            if (!ok) throw new Error(t("board.gitInstallCancelledOrFailed"));
            return root;
        }
        if (installed) {
            const ok = await boardLifecycle.installVersion({ root, id: entry.id, name: entry.name,
                archive: entry.archive, version: entry.version, minAppVersion: entry.minAppVersion });
            if (!ok) throw new Error(t("board.gitInstallCancelledOrFailed"));
            return root;
        }
        if (await fs.exists(root)) throw new Error(t("board.gitTargetFolderExists", { path: root }));
        await installGitBoardRelease({ sourceKey: selectedTarget.sourceKey, boardId: entry.id, root,
            version: selectedTarget.release.version, expectedCommit: selectedTarget.release.commit, tag: selectedTarget.release.tag });
        await boardRegistry.reload();
        await customEditorRegistry.refresh();
        return root;
    }

    if (await fs.exists(root)) {
        const existing = boardInstallRegistry.getByRoot(root);
        if (!existing || existing.id !== entry.id) {
            throw new Error(`Target folder already exists: ${root}`);
        }
        if (existing.source) throw new Error(t("api.gitBoardZipUpdateRefused"));
        // Same board re-installed into its own root → treat as an update (swap).
        const ok = await boardLifecycle.installVersion({ root, id: entry.id, name: entry.name,
            archive: entry.archive, version: entry.version, minAppVersion: entry.minAppVersion });
        if (!ok) throw new Error(t("board.gitInstallCancelledOrFailed"));
        return root;
    }

    // `installId` may be supplied by the caller (Board Info editor) so it can correlate
    // `eBoardInstallProgress` events for the progress bar; otherwise minted here.
    const tempZip = await api.downloadBoardArchive({
        installId,
        url: entry.archive.url,
        sha256: entry.archive.sha256,
        size: entry.archive.size,
    });
    try {
        await archiveService.extractTo(tempZip, root);
        const manifest = await readBoardManifest(root);
        if (!manifest) {
            // `root` is the extracted DIRECTORY — remove it recursively (fs.delete only unlinks
            // a file), else a leftover invalid folder would block the next download attempt.
            await fs.removeDir(root, true);
            throw new Error("Downloaded archive is not a valid board (no board-manifest.json).");
        }
        await boardInstallRegistry.record({
            id: entry.id,
            root,
            version: entry.version,
            installedAt: Date.now(),
        });
        return root;
    } finally {
        // Remove the downloaded ZIP after extraction (success or failure) — no scratch
        // file lingers in <userData>/data/boards-downloads.
        try { await fs.delete(tempZip); } catch { /* cleanup best-effort */ }
    }
}

/**
 * Update/reinstall an already-installed board in place via a temp-extract + folder swap,
 * so a failed download never destroys the working board. Runs under the board's EXISTING
 * trust (same root). The open-pages / busy precondition + close-pages dialog is 
 * responsibility (wired in the caller); this function performs the swap only.
 *
 * `opts.preSwap` is re-checked immediately before the swap (after the download completes) —
 *  passes an idle re-check so a page reopened mid-download aborts the swap with the
 * working board left untouched.
 */
export async function updateBoard(
    entry: PublishedBoardInfo,
    opts?: { preSwap?: () => Promise<boolean> },
): Promise<string> {
    return installVersion(entry.id, entry.archive, entry.version, opts);
}

/**
 * Rename a folder a just-stopped process was using. Windows can report the process gone a moment
 * before it releases the folder, so EBUSY / EPERM are retried briefly (about 3 s in total).
 */
export async function renameReleasedFolder(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            await fs.rename(from, to);
            return;
        } catch (err) {
            const code = (err as { code?: unknown })?.code;
            if ((code !== "EBUSY" && code !== "EPERM") || attempt >= 15) throw err;
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }
}

/**
 * Install a SPECIFIC published version's archive into an already-installed board's existing root,
 * via the same temp-extract + folder-swap as an update — update, rollback, or
 * forward). Runs under the board's EXISTING trust (same root); trust and pins are untouched. The
 * install registry is updated to the version actually installed, so "update available" reappears
 * correctly after a rollback.
 *
 * `opts.preSwap` is re-checked immediately before the swap (after the download completes) so a page
 * reopened mid-download aborts the swap with the working board left untouched.
 */
export async function installVersion(
    id: string,
    archive: PublishedBoardArchive,
    version: string,
    opts?: { preSwap?: () => Promise<boolean> },
): Promise<string> {
    const existing = boardInstallRegistry.getById(id);
    if (!existing) throw new Error(`Board not installed: ${id}`);
    const root = existing.root;
    const parent = fpDirname(root);

    const installId = newInstallId();
    const stagingDir = fpJoin(parent, `.${id}.staging-${installId}`);
    const backupDir = fpJoin(parent, `.${id}.old-${installId}`);
    assertContained(parent, stagingDir);
    assertContained(parent, backupDir);

    const tempZip = await api.downloadBoardArchive({
        installId,
        url: archive.url,
        sha256: archive.sha256,
        size: archive.size,
    });
    try {
        await archiveService.extractTo(tempZip, stagingDir);
        const manifest = await readBoardManifest(stagingDir);
        if (!manifest) {
            throw new Error("Downloaded archive is not a valid board (no board-manifest.json).");
        }

        // Re-check the precondition right before the swap (a page may have reopened during
        // the download). Aborting here leaves the working board untouched (staging is reaped
        // in `finally`).
        if (opts?.preSwap && !(await opts.preSwap())) {
            throw new Error("Board was reopened during the update — aborted (nothing changed).");
        }

        // A running module service holds the folder as its cwd, which makes Windows refuse the
        // rename (EBUSY). Stop it; the board's next request starts it again from the new files.
        await api.stopModuleService(root);

        // Swap: move old aside, move staging in; roll back on failure.
        await renameReleasedFolder(root, backupDir);
        try {
            await fs.rename(stagingDir, root);
        } catch (swapErr) {
            await fs.rename(backupDir, root); // restore the working board
            throw swapErr;
        }
        // `backupDir` is the old board DIRECTORY — remove it recursively (`fs.delete` only
        // unlinks a file, which would silently leave `.<id>.old-*` folders piling up).
        await fs.removeDir(backupDir, true);

        await boardInstallRegistry.record({
            id,
            root,
            version,
            installedAt: Date.now(),
        });
        invalidateBoardDisplayText(root);
        await boardRegistry.reload();
        await customEditorRegistry.refresh();
        return root;
    } finally {
        // Reap any staging dir left behind (failed/aborted swap; a successful swap already
        // renamed it to `root`). It is a directory — `removeDir`, not `delete`.
        try { await fs.removeDir(stagingDir, true); } catch { /* best-effort */ }
        try { await fs.delete(tempZip); } catch { /* best-effort */ }
    }
}
