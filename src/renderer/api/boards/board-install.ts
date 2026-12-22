/**
 * Board install orchestration. Turns a catalog entry into an
 * installed-but-untrusted board on disk: download (main, streamed + sha256-verified) →
 * extract (single-pass, zip-slip-guarded) → validate it is a real board → record in the
 * install registry. Trusts NOTHING — registration is a separate consent step
 *. `installVersion` reinstalls an existing board in place via a
 * temp-extract + folder swap so a failed download never destroys a working board.
 */
import { api } from "../../../ipc/renderer/api";
import { fs } from "../fs";
import { archiveService } from "../archive-service";
import { fpJoin, fpDirname } from "../../core/utils/file-path";
import { readBoardManifest } from "./board-manifest-io";
import { PublishedBoardArchive } from "../../../ipc/api-param-types";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import { boardInstallRegistry } from "./board-install-registry";
import { errMessage } from "../../../shared/utils";
import { afterInstalledBoardChanged } from "./installed-board-refresh";
import { assertContained } from "./board-install-path";
import { t } from "../../../shared/i18n/t";
import { installedBoardConflictMessage } from "./installed-board-conflict";

function newInstallId(): string {
    return crypto.randomUUID();
}

/**
 * Download → verify → extract → validate → record a board into `<targetParentDir>/<id>`.
 * Returns the install root. Trusts NOTHING (registration is a separate step). Throws on
 * checksum/network/extract failure, or if the target folder already holds a DIFFERENT board.
 */
export async function downloadZipBoard(
    entry: PublishedCatalogEntry,
    targetParentDir: string,
    installId: string = newInstallId(),
): Promise<string> {
    const root = fpJoin(targetParentDir, entry.id);
    assertContained(targetParentDir, root);

    if (!entry.archive) throw new Error(t("board.gitVersionUnavailableInSource"));
    if (await fs.exists(root)) throw new Error(`Target folder already exists: ${root}`);

    // `installId` may be supplied by the caller (Board Info editor) so it can correlate
    // `eBoardInstallProgress` events for the progress bar; otherwise minted here.
    const tempZip = await api.downloadBoardArchive({
        installId,
        url: entry.archive.url,
        sha256: entry.archive.sha256,
        size: entry.archive.size,
    });
    // Extract beside the target, so a failed or partial extract never leaves a folder at `root`.
    const staging = fpJoin(targetParentDir, `.${entry.id}.staging-${installId}`);
    try {
        const finalConflict = await installedBoardConflictMessage(entry.id);
        if (finalConflict) throw new Error(finalConflict);
        assertContained(targetParentDir, staging);
        await archiveService.extractTo(tempZip, staging);
        if (!await readBoardManifest(staging)) {
            throw new Error("Downloaded archive is not a valid board (no board-manifest.json).");
        }
        const lateConflict = await installedBoardConflictMessage(entry.id);
        if (lateConflict) throw new Error(lateConflict);
        if (await fs.exists(root)) throw new Error(`Target folder already exists: ${root}`);
        await renameReleasedFolder(staging, root);
        try {
            await boardInstallRegistry.record({
                id: entry.id,
                root,
                version: entry.version,
                installedAt: Date.now(),
            });
        } catch (error) {
            await fs.removeDir(root, true); // the folder this call just created
            throw error;
        }
        return root;
    } finally {
        try { await fs.removeDir(staging, true); } catch { /* cleanup best-effort */ }
        // Remove the downloaded ZIP after extraction (success or failure) — no scratch
        // file lingers in <userData>/data/boards-downloads.
        try { await fs.delete(tempZip); } catch { /* cleanup best-effort */ }
    }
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

/** Delete an old board folder in the background; a failure only leaves the folder behind. */
function removeBackup(backupDir: string): void {
    void fs.removeDir(backupDir, true).catch((error: unknown) =>
        console.warn(`Could not delete the board backup ${backupDir}: ${errMessage(error)}`));
}

/** Retry the backups an earlier update could not delete. Only beside a complete board: without a
 *  manifest at `root` a backup may be the only copy. */
async function removeOldBackups(id: string, root: string): Promise<void> {
    try {
        if (!await readBoardManifest(root)) return;
        const parent = fpDirname(root);
        const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const backupName = new RegExp(`^\\.${escapedId}\\.old-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);
        for (const item of await fs.listDirWithTypes(parent)) {
            if (item.isDirectory && backupName.test(item.name)) removeBackup(fpJoin(parent, item.name));
        }
    } catch (error) {
        console.warn(`Could not look for old board backups of ${id}: ${errMessage(error)}`);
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
    await boardInstallRegistry.load();
    const existing = boardInstallRegistry.getById(id);
    if (!existing) throw new Error(`Board not installed: ${id}`);
    const root = existing.root;
    const parent = fpDirname(root);

    const installId = newInstallId();
    const stagingDir = fpJoin(parent, `.${id}.staging-${installId}`);
    const backupDir = fpJoin(parent, `.${id}.old-${installId}`);
    assertContained(parent, stagingDir);
    assertContained(parent, backupDir);

    await removeOldBackups(id, root);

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

        // The swap and the record are one step; the record is rechecked against `existing` first.
        await boardInstallRegistry.recordWithFiles({ id, root, version, installedAt: Date.now() }, existing, {
            // Swap: move old aside, move staging in; roll back on failure.
            apply: async () => {
                await renameReleasedFolder(root, backupDir);
                try {
                    await fs.rename(stagingDir, root);
                } catch (swapErr) {
                    await fs.rename(backupDir, root); // restore the working board
                    throw swapErr;
                }
            },
            undo: async () => {
                await renameReleasedFolder(root, stagingDir);
                await fs.rename(backupDir, root);
            },
        });
        // `backupDir` is the old board DIRECTORY — remove it recursively (`fs.delete` only
        // unlinks a file). Not awaited: the update is done, and a locked file retries for long.
        removeBackup(backupDir);
        await afterInstalledBoardChanged(root);
        return root;
    } finally {
        // Reap any staging dir left behind (failed/aborted swap; a successful swap already
        // renamed it to `root`). It is a directory — `removeDir`, not `delete`.
        try { await fs.removeDir(stagingDir, true); } catch { /* best-effort */ }
        try { await fs.delete(tempZip); } catch { /* best-effort */ }
    }
}
