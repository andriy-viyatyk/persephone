const path = require("path");
const nodefs = require("fs");
// No asar patch: an .asar is a file. Loaded at run time, because the bundler does not know this Electron module.
const originalFs = require("module").createRequire(process.execPath)("original-fs") as typeof import("fs");

import { decodeBuffer, encodeString, type CodecDiagnostic } from "../core/utils/text-encoding";
import { api } from "../../ipc/renderer/api";
import type { CommonFolder } from "../../ipc/api-param-types";
import type { IFileSystem, ITextFile, IFileStat, IDirEntry, IFsWatchBatch } from "./types/fs";
import { isArchivePath, parseArchivePath, isAsarFile, isAsarPath, isCaseOnlyNameChange, fpNormalizeForCompare } from "../core/utils/file-path";
import { t } from "../../shared/i18n/t";
import { archiveService } from "./archive-service";
import { beginPathMove, completePathMove, subscribe } from "./path-watch";
import { onDataPath, readDataPath, writeDataPath } from "./data-files";
import { writeFileAtomic } from "../../shared/node/durable-file";

const reportFsCodecFailure: CodecDiagnostic = (kind, encoding, error) => {
    if (kind === "provided") console.warn(`Failed to decode with provided encoding ${encoding}:`, error);
    else if (kind === "detected") console.warn(`Failed to decode with ${encoding}:`, error);
    else console.error(`Failed to encode with ${encoding}, falling back to UTF-8:`, error);
};

class FileSystem implements IFileSystem {
    watch(filePath: string, callback: (batch: IFsWatchBatch) => void, options?: { recursive?: boolean; debounceMs?: number }): () => void {
        let disposed = false;
        let unsubscribe: (() => void) | undefined;
        queueMicrotask(() => {
            if (disposed) return;
            if (isArchivePath(filePath) || isAsarPath(filePath) || isAsarFile(filePath)) {
                callback({ changes: [], ended: "error" });
                return;
            }
            let recoverRemoved = false;
            try { recoverRemoved = nodefs.statSync(filePath).isDirectory(); } catch { /* subscribe reports the error */ }
            unsubscribe = subscribe(filePath, batch => { if (!disposed) callback(batch); }, {
                // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Diagnostic label.
                ...options, recoverRemoved, label: "script",
            });
        });
        return () => { disposed = true; unsubscribe?.(); };
    }
    // ── Init state ────────────────────────────────────────────────────

    private _windowIndex: number | null = null;
    private _dataPath: string | null = null;
    private _cachePath: string | null = null;
    private _cacheMiscPath: string | null = null;
    private _initPromise: Promise<void>;

    constructor() {
        this._initPromise = this._init();
    }

    wait = async (): Promise<void> => {
        await this._initPromise;
    };

    private _init = async (): Promise<void> => {
        const userData = await api.getCommonFolder("userData");
        this._windowIndex = await api.getWindowIndex();
        this._dataPath = path.join(userData, "data");
        this._cachePath = path.join(this._dataPath, "cache");
        this._cacheMiscPath = path.join(this._dataPath, "cache-misc");
        console.log("dataPath:", this._dataPath);
    };

    // ── Private sync file I/O (from nodeUtils) ───────────────────────

    private _loadStringFile(filePath: string, encoding?: string): ITextFile {
        const buffer = nodefs.readFileSync(filePath);
        return decodeBuffer(buffer, encoding, reportFsCodecFailure);
    }

    private _saveStringFile(
        filePath: string,
        content: string,
        encoding?: string
    ): void {
        const buffer = encodeString(content, encoding, reportFsCodecFailure);
        nodefs.writeFileSync(filePath, buffer);
    }

    fileExistsSync(filePath: string): boolean {
        try {
            nodefs.accessSync(filePath, nodefs.constants.F_OK);
            return true;
        } catch (err) {
            return false;
        }
    }

    /** The path on disk that `filePath` leads to, with every link resolved. Throws when it cannot be resolved. */
    realPath(filePath: string): string {
        return nodefs.realpathSync.native(filePath);
    }

    /** A missing file is done already; anything else that leaves the item there is an error. */
    private _unlinkFile(filePath: string): void {
        try {
            nodefs.unlinkSync(filePath);
        } catch (err) {
            if (this._isAbsent(filePath)) return;
            throw err;
        }
    }

    private _isAbsent(filePath: string): boolean {
        try {
            nodefs.lstatSync(filePath);
            return false;
        } catch (error: unknown) {
            const code = (error as NodeJS.ErrnoException).code;
            return code === "ENOENT" || code === "ENOTDIR";
        }
    }

    private _ensureDir(dirPath: string): void {
        try {
            nodefs.mkdirSync(dirPath, { recursive: true });
        } catch (err) {
            // Some roots refuse mkdir although they are folders.
            try {
                if (nodefs.statSync(dirPath).isDirectory()) return;
            } catch { /* not there */ }
            throw err;
        }
    }

    private _listDirFiles(dirPath: string, pattern?: string | RegExp): string[] {
        if (!this.fileExistsSync(dirPath)) {
            return [];
        }

        const files: string[] = nodefs.readdirSync(dirPath);

        if (!pattern) {
            return files;
        }

        if (typeof pattern === "string") {
            return files.filter(
                (file: string) =>
                    path.extname(file).toLowerCase() === pattern.toLowerCase()
            );
        }

        return files.filter((file: string) => pattern.test(file));
    }

    // ── Internal async helpers (from filesModel) ─────────────────────

    private async _prepareFile(filePath: string, defaultContent: string): Promise<void> {
        await this.wait();
        await onDataPath(filePath, async () => {
            if (!this.fileExistsSync(filePath)) {
                await writeFileAtomic(filePath, encodeString(defaultContent, undefined, reportFsCodecFailure));
            }
        });
    }

    private async _removeFile(filePath: string): Promise<void> {
        await this.wait();
        await onDataPath(filePath, async () => { this._unlinkFile(filePath); });
    }

    /** A data file: atomic write, in order per file. */
    private async _saveData(filePath: string, content: string): Promise<void> {
        await writeDataPath(filePath, encodeString(content, undefined, reportFsCodecFailure));
    }

    private async _getData(filePath: string): Promise<string | undefined> {
        const buffer = await readDataPath(filePath);
        return buffer && decodeBuffer(buffer, undefined, reportFsCodecFailure).content;
    }

    // ── IFileSystem — File I/O ────────────────────────────────────────

    async read(filePath: string, encoding?: string): Promise<string> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            const buffer = await archiveService.readFile(archivePath, innerPath);
            return decodeBuffer(buffer, encoding, reportFsCodecFailure).content;
        }
        return this._loadStringFile(filePath, encoding).content;
    }

    async readFile(filePath: string, encoding?: string): Promise<ITextFile> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            const buffer = await archiveService.readFile(archivePath, innerPath);
            return decodeBuffer(buffer, encoding, reportFsCodecFailure);
        }
        return this._loadStringFile(filePath, encoding);
    }

    async readBinary(filePath: string): Promise<Buffer> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            return archiveService.readFile(archivePath, innerPath);
        }
        return nodefs.readFileSync(filePath);
    }

    async write(filePath: string, content: string, encoding?: string): Promise<void> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            const buffer = encodeString(content, encoding, reportFsCodecFailure);
            await archiveService.writeFile(archivePath, innerPath, buffer);
            return;
        }
        this._ensureDir(path.dirname(filePath));
        this._saveStringFile(filePath, content, encoding);
    }

    async append(filePath: string, text: string): Promise<void> {
        this._ensureDir(path.dirname(filePath));
        // Async append: this is called from `did-fail-load` (board load failures,
        // which can fire in bursts) — a sync write would block the renderer in
        // exactly the scenario where responsiveness matters most.
        await nodefs.promises.appendFile(filePath, text, "utf-8");
    }

    async writeBinary(filePath: string, data: Buffer): Promise<void> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            await archiveService.writeFile(archivePath, innerPath, data);
            return;
        }
        this._ensureDir(path.dirname(filePath));
        nodefs.writeFileSync(filePath, data);
    }

    async exists(filePath: string): Promise<boolean> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            return archiveService.exists(archivePath, innerPath);
        }
        // For .asar paths, use statSync which Electron patches reliably
        if (isAsarFile(filePath) || isAsarPath(filePath)) {
            try {
                nodefs.statSync(filePath);
                return true;
            } catch {
                return false;
            }
        }
        return this.fileExistsSync(filePath);
    }

    async delete(filePath: string): Promise<void> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            await archiveService.deleteFile(archivePath, innerPath);
            return;
        }
        this._unlinkFile(filePath);
    }

    // ── IFileSystem — File management ───────────────────────────────────

    /** Replaces an existing target unless `noReplace` (local paths only; not part of the script API). */
    async rename(oldPath: string, newPath: string, options?: { noReplace?: boolean }): Promise<void> {
        if (isArchivePath(oldPath)) {
            const oldParsed = parseArchivePath(oldPath);
            const newParsed = parseArchivePath(newPath);
            await archiveService.renameFile(oldParsed.archivePath, oldParsed.innerPath, newParsed.innerPath);
            return;
        }
        const moveId = await beginPathMove(oldPath, newPath);
        let succeeded = false;
        try {
            // Directly before the rename, after the await: nothing else of ours runs in between.
            if (options?.noReplace && oldPath !== newPath) this._assertRenameTargetFree(oldPath, newPath);
            nodefs.renameSync(oldPath, newPath);
            succeeded = true;
        } finally {
            await completePathMove(moveId, succeeded);
        }
    }

    private _assertRenameTargetFree(oldPath: string, newPath: string): void {
        try {
            nodefs.lstatSync(newPath);
        } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            throw error;
        }
        const newName = path.basename(newPath);
        // Case-only rename: the lookup found the item itself only if no entry has exactly the new spelling.
        if (fpNormalizeForCompare(path.dirname(oldPath)) === fpNormalizeForCompare(path.dirname(newPath))
            && isCaseOnlyNameChange(path.basename(oldPath), newName)
            && !nodefs.readdirSync(path.dirname(newPath)).includes(newName)) return;
        throw new Error(t("menus.nameAlreadyExists", { name: newName }));
    }

    async stat(filePath: string): Promise<IFileStat> {
        if (isArchivePath(filePath)) {
            const { archivePath, innerPath } = parseArchivePath(filePath);
            return archiveService.stat(archivePath, innerPath);
        }
        try {
            const stats = nodefs.statSync(filePath);
            return {
                size: stats.size,
                mtime: stats.mtime.getTime(),
                exists: true,
                // Electron patches fs to treat .asar files as directories — override back to file
                isDirectory: stats.isDirectory() && !filePath.endsWith(".asar"),
            };
        } catch {
            return { size: 0, mtime: 0, exists: false, isDirectory: false };
        }
    }

    async copyFile(srcPath: string, destPath: string): Promise<void> {
        this._ensureDir(path.dirname(destPath));
        nodefs.copyFileSync(srcPath, destPath);
    }

    // ── IFileSystem — Directory operations ──────────────────────────────

    async listDir(dirPath: string, pattern?: string | RegExp): Promise<string[]> {
        if (isArchivePath(dirPath)) {
            const { archivePath, innerPath } = parseArchivePath(dirPath);
            const entries = await archiveService.listDir(archivePath, innerPath);
            const names = entries.map((e) => e.name);
            if (!pattern) return names;
            if (typeof pattern === "string") {
                return names.filter((name) =>
                    path.extname(name).toLowerCase() === pattern.toLowerCase()
                );
            }
            return names.filter((name) => pattern.test(name));
        }
        return this._listDirFiles(dirPath, pattern);
    }

    async mkdir(dirPath: string): Promise<void> {
        if (isArchivePath(dirPath)) {
            const { archivePath, innerPath } = parseArchivePath(dirPath);
            await archiveService.mkdir(archivePath, innerPath);
            return;
        }
        this._ensureDir(dirPath);
    }

    async listDirWithTypes(dirPath: string): Promise<IDirEntry[]> {
        if (isArchivePath(dirPath)) {
            const { archivePath, innerPath } = parseArchivePath(dirPath);
            return archiveService.listDir(archivePath, innerPath);
        }
        // Skip fileExistsSync for .asar paths — Electron's fs patching handles
        // .asar transparently, but accessSync may not work correctly on virtual dirs
        if (!isAsarFile(dirPath) && !isAsarPath(dirPath) && !this.fileExistsSync(dirPath)) {
            return [];
        }
        // `nodefs` is untyped (loaded via require to bypass Electron's fs-asar patch);
        // annotate the result so dirent has a real type.
        type Dirent = import("fs").Dirent;
        const entries = nodefs.readdirSync(dirPath, { withFileTypes: true }) as Dirent[];
        return entries.map((dirent) => ({
            name: dirent.name,
            // Electron patches fs to treat .asar files as directories — override back to file
            isDirectory: dirent.isDirectory() && !dirent.name.endsWith(".asar"),
            isLink: dirent.isSymbolicLink(),
        }));
    }

    async removeDir(dirPath: string, recursive?: boolean): Promise<void> {
        // The name rule does not look at a share: a real folder named like "data.zip!old" there is found here.
        if (isArchivePath(dirPath) && !originalFs.existsSync(dirPath)) {
            const { archivePath, innerPath } = parseArchivePath(dirPath);
            await archiveService.removeDir(archivePath, innerPath);
            return;
        }
        // `maxRetries` matters on Windows. Deleting a file that some process still has a
        // handle on succeeds but only marks it for deletion — the name survives until the
        // last handle closes. A recursive remove therefore reports every child deleted and
        // then fails the final `rmdir` with ENOTEMPTY, leaving an empty folder behind.
        // Observed deleting an OPEN board folder, where a child under `scripts/` was still
        // in that state; it was gone a moment later. Retrying past the window is exactly
        // what Node's retry options exist for, and they are a no-op elsewhere.
        // Electron's patched `rm` fails on a folder that holds an `.asar` file.
        await originalFs.promises.rm(dirPath, {
            recursive: !!recursive,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
        });
    }

    // ── IFileSystem — Path resolution ─────────────────────────────────

    resolveDataPath(relativePath: string): string {
        const resolved = relativePath.replace(
            "{windowIndex}",
            String(this._windowIndex)
        );
        return path.join(this._dataPath, resolved);
    }

    resolveCachePath(relativePath: string): string {
        return path.join(this._cachePath, relativePath);
    }

    async commonFolder(name: string): Promise<string> {
        return api.getCommonFolder(name as CommonFolder);
    }

    // ── IFileSystem — Dialogs ─────────────────────────────────────────

    async showOpenDialog(options?: {
        title?: string;
        defaultPath?: string;
        filters?: { name: string; extensions: string[] }[];
        multiSelect?: boolean;
    }): Promise<string[] | null> {
        const result = await api.showOpenFileDialog({
            title: options?.title,
            defaultPath: options?.defaultPath,
            filters: options?.filters,
            multiSelections: options?.multiSelect,
        });
        return result ?? null;
    }

    async showSaveDialog(options?: {
        title?: string;
        defaultPath?: string;
        filters?: { name: string; extensions: string[] }[];
    }): Promise<string | null> {
        const result = await api.showSaveFileDialog({
            title: options?.title,
            defaultPath: options?.defaultPath,
            filters: options?.filters,
        });
        return result ?? null;
    }

    async showFolderDialog(options?: {
        title?: string;
        defaultPath?: string;
    }): Promise<string[] | null> {
        const result = await api.showOpenFolderDialog({
            title: options?.title,
            defaultPath: options?.defaultPath,
        });
        return result ?? null;
    }

    // ── IFileSystem — OS integration ──────────────────────────────────

    showInExplorer(filePath: string): void {
        api.showItemInFolder(filePath);
    }

    showFolder(folderPath: string): void {
        api.showFolder(folderPath);
    }

    // ── Data file operations ──────────────────────────────────────────

    dataFileName = async (fileName: string): Promise<string> => {
        await this.wait();
        return path.join(
            this._dataPath,
            fileName.replace("{windowIndex}", String(this._windowIndex))
        );
    };

    getDataFile = async (fileName: string): Promise<string | undefined> =>
        await this._getData(await this.dataFileName(fileName));

    saveDataFile = async (fileName: string, content: string): Promise<void> =>
        await this._saveData(await this.dataFileName(fileName), content);

    deleteDataFile = async (fileName: string): Promise<void> =>
        await this._removeFile(await this.dataFileName(fileName));

    prepareDataFile = async (fileName: string, defaultContent: string): Promise<void> =>
        await this._prepareFile(
            await this.dataFileName(fileName),
            defaultContent
        );

    // ── Cache-misc operations ─────────────────────────────────────────

    private async _cacheMiscFileName(subPath: string): Promise<string> {
        await this.wait();
        return path.join(this._cacheMiscPath, subPath);
    }

    getCacheMiscFile = async (subPath: string): Promise<string | undefined> =>
        await this._getData(await this._cacheMiscFileName(subPath));

    saveCacheMiscFile = async (subPath: string, content: string): Promise<void> =>
        await this._saveData(await this._cacheMiscFileName(subPath), content);

    deleteCacheMiscFile = async (subPath: string): Promise<void> =>
        await this._removeFile(await this._cacheMiscFileName(subPath));

    cacheMiscFilePath = async (subPath: string): Promise<string> =>
        await this._cacheMiscFileName(subPath);

    // ── Binary file operations ────────────────────────────────────────

    saveBinaryFile = async (filePath: string, buffer: Buffer): Promise<void> => {
        await this.wait();
        this._ensureDir(path.dirname(filePath));
        nodefs.writeFileSync(filePath, buffer);
    };

    getBinaryFile = async (filePath: string): Promise<Buffer | undefined> => {
        if (this.fileExistsSync(filePath)) {
            return nodefs.readFileSync(filePath);
        }
        return undefined;
    };
}

export const fs = new FileSystem();
