const path = require("path");
const nodefs = require("fs");

import { decodeBuffer, encodeString, type CodecDiagnostic } from "../core/utils/text-encoding";
import { api } from "../../ipc/renderer/api";
import type { CommonFolder } from "../../ipc/api-param-types";
import type { IFileSystem, ITextFile, IFileStat, IDirEntry, IFsWatchBatch } from "./types/fs";
import { isArchivePath, parseArchivePath, isAsarFile, isAsarPath, isCaseOnlyNameChange, fpNormalizeForCompare } from "../core/utils/file-path";
import { t } from "../../shared/i18n/t";
import { archiveService } from "./archive-service";
import { beginPathMove, completePathMove, subscribe } from "./path-watch";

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

    private _unlinkFile(filePath: string): boolean {
        if (!this.fileExistsSync(filePath)) {
            return true;
        }
        try {
            nodefs.unlinkSync(filePath);
            return true;
        } catch (err) {
            return false;
        }
    }

    private _ensureDir(dirPath: string): boolean {
        if (!this.fileExistsSync(dirPath)) {
            try {
                nodefs.mkdirSync(dirPath, { recursive: true });
            } catch (err) {
                return false;
            }
        }
        return true;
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

    private async _getFile(filePath: string, encoding?: string): Promise<ITextFile | undefined> {
        if (this.fileExistsSync(filePath)) {
            return this._loadStringFile(filePath, encoding);
        }
        return undefined;
    }

    private async _writeFile(filePath: string, content: string, encoding?: string): Promise<void> {
        await this.wait();
        this._ensureDir(path.dirname(filePath));
        this._saveStringFile(filePath, content, encoding);
    }

    private async _prepareFile(filePath: string, defaultContent: string): Promise<void> {
        await this.wait();
        if (!this.fileExistsSync(filePath)) {
            await this._writeFile(filePath, defaultContent);
        }
    }

    private async _removeFile(filePath: string): Promise<void> {
        await this.wait();
        this._unlinkFile(filePath);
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
        }));
    }

    async removeDir(dirPath: string, recursive?: boolean): Promise<void> {
        if (isArchivePath(dirPath)) {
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
        await nodefs.promises.rm(dirPath, {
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
        (await this._getFile(await this.dataFileName(fileName)))?.content;

    saveDataFile = async (fileName: string, content: string): Promise<void> =>
        await this._writeFile(await this.dataFileName(fileName), content);

    deleteDataFile = async (fileName: string): Promise<void> =>
        await this._removeFile(await this.dataFileName(fileName));

    prepareDataFile = async (fileName: string, defaultContent: string): Promise<void> =>
        await this._prepareFile(
            await this.dataFileName(fileName),
            defaultContent
        );

    // ── Cache operations ──────────────────────────────────────────────

    private readonly protectedCacheIds = new Map<string, number>();

    protectCacheIds(ids: string[]): void {
        for (const id of new Set(ids.filter(Boolean).map((value) => value.toLowerCase()))) {
            this.protectedCacheIds.set(id, (this.protectedCacheIds.get(id) ?? 0) + 1);
        }
    }

    releaseCacheIds(ids: string[]): void {
        for (const id of new Set(ids.filter(Boolean).map((value) => value.toLowerCase()))) {
            const count = this.protectedCacheIds.get(id);
            if (count === undefined) continue;
            if (count === 1) this.protectedCacheIds.delete(id);
            else this.protectedCacheIds.set(id, count - 1);
        }
    }

    isCacheIdProtected(id: string): boolean {
        const lowerId = id.toLowerCase();
        return [...this.protectedCacheIds.keys()].some((protectedId) =>
            lowerId.startsWith(protectedId)
            && (lowerId.length === protectedId.length
                || lowerId[protectedId.length] === "_"
                || lowerId[protectedId.length] === "."));
    }

    /** Ids whose cache files live in memory only ("session only" pages). An id stays listed for the life of the
     *  window, so a write that arrives after its page closed still cannot reach the disk. */
    private readonly memoryCacheIds = new Set<string>();
    /** Contents of the listed ids, keyed by cache file name. */
    private readonly memoryCache = new Map<string, string>();

    keepCacheInMemory(id: string): void {
        this.memoryCacheIds.add(id.toLowerCase());
    }

    isCacheInMemory(id: string): boolean {
        return this.memoryCacheIds.has(id.toLowerCase());
    }

    private _memoryCacheKey(id: string, name?: string): string {
        return (id + (name ? "_" + name : "")).toLowerCase();
    }

    private async _cacheFileName(id: string, name?: string): Promise<string> {
        await this.wait();
        return path.join(
            this._cachePath,
            id + (name ? "_" + name : "") + ".txt"
        );
    }

    getCacheFile = async (id: string, name?: string): Promise<string | undefined> => {
        // No fallback to the disk for a kept-in-memory id.
        if (this.isCacheInMemory(id)) return this.memoryCache.get(this._memoryCacheKey(id, name));
        return (await this._getFile(await this._cacheFileName(id, name)))?.content;
    };

    saveCacheFile = async (id: string, content: string, name?: string): Promise<void> => {
        const filePath = await this._cacheFileName(id, name);
        // Asked after the wait: the page may have been marked while the path was resolved.
        if (this.isCacheInMemory(id)) this.memoryCache.set(this._memoryCacheKey(id, name), content);
        else await this._writeFile(filePath, content);
    };

    deleteCacheFile = async (id: string, name?: string): Promise<void> => {
        if (this.isCacheInMemory(id)) {
            this.memoryCache.delete(this._memoryCacheKey(id, name));
            return;
        }
        const filePath = await this._cacheFileName(id, name);
        await this.wait();
        if (this.isCacheIdProtected(id + (name ? "_" + name : ""))) {
            console.debug(`[cache] Skipping protected cache deletion for ${id}`);
            return;
        }
        if (!this._unlinkFile(filePath)) {
            throw new Error(`Failed to delete cache file: ${path.basename(filePath)}`);
        }
    };

    /** Cache file names owned by `id`: `{id}.txt` and `{id}_{name}.txt`. */
    private _cacheFilesOf(id: string): string[] {
        const lowerId = id.toLowerCase();
        return this._listDirFiles(this._cachePath!).filter((file) => {
            const lowerFile = file.toLowerCase();
            return lowerFile.startsWith(lowerId)
                && (lowerFile.length === lowerId.length
                    || lowerFile[lowerId.length] === "_"
                    || lowerFile[lowerId.length] === ".");
        });
    }

    /** Copy every cache file of `fromId` to the same name under `toId` (used when duplicating a page). */
    copyCacheFiles = async (fromId: string, toId: string): Promise<void> => {
        await this.wait();
        for (const file of this._cacheFilesOf(fromId)) {
            const target = toId + file.slice(fromId.length);
            await nodefs.promises.copyFile(path.join(this._cachePath, file), path.join(this._cachePath, target));
        }
    };

    /** Drop everything cached for `id`, in memory and on disk. */
    deleteCacheFiles = async (id: string): Promise<void> => {
        if (this.isCacheInMemory(id)) {
            const lowerId = id.toLowerCase();
            for (const key of this.memoryCache.keys()) {
                if (key === lowerId || key.startsWith(lowerId + "_")) this.memoryCache.delete(key);
            }
        }
        await this.deleteDiskCacheFiles(id);
    };

    /** Delete only the files on disk; what a kept-in-memory id holds stays. */
    deleteDiskCacheFiles = async (id: string): Promise<void> => {
        await this.wait();
        if (this.isCacheIdProtected(id)) {
            console.debug(`[cache] Skipping protected cache deletion for ${id}`);
            return;
        }
        const files = this._cacheFilesOf(id);
        for (const file of files) {
            if (this.isCacheIdProtected(file)) continue;
            this._unlinkFile(path.join(this._cachePath, file));
        }
    };

    // ── Cache-misc operations ─────────────────────────────────────────

    private async _cacheMiscFileName(subPath: string): Promise<string> {
        await this.wait();
        return path.join(this._cacheMiscPath, subPath);
    }

    getCacheMiscFile = async (subPath: string): Promise<string | undefined> =>
        (await this._getFile(await this._cacheMiscFileName(subPath)))?.content;

    saveCacheMiscFile = async (subPath: string, content: string): Promise<void> =>
        await this._writeFile(await this._cacheMiscFileName(subPath), content);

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
