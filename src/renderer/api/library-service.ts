import { TModel } from "../core/state/model";
import { TGlobalState } from "../core/state/state";
import { LatestRequest } from "../core/utils/latest-request";
import { settings } from "./settings/settings";
import { scriptLibrary } from "../scripting/ScriptLibrary";

import { fs } from "./fs";
import { fpBasename, fpExtname, fpJoin, fpRelative, isArchivePath, isAsarPath } from "../core/utils/file-path";
import type { PathWatchBatch } from "../../ipc/api-types";
import { subscribe } from "./path-watch";
import { api } from "../../ipc/renderer/api";
import { t } from "../../shared/i18n/t";
import { toForwardSlashPath } from "../../shared/platform";

// =============================================================================
// Types
// =============================================================================

export interface ScriptPanelEntry {
    /** Display name (filename without extension) */
    name: string;
    /** Full absolute path */
    path: string;
    /** File extension (.ts or .js) */
    ext: string;
}

interface LibraryServiceState {
    /** Files in script-panel/ grouped by language subfolder */
    scriptPanelIndex: Record<string, ScriptPanelEntry[]>;
    /** All .ts/.js files in the library (relative paths) */
    allFiles: string[];
}

const defaultState: LibraryServiceState = {
    scriptPanelIndex: {},
    allFiles: [],
};

// =============================================================================
// Implementation
// =============================================================================

class LibraryService extends TModel<LibraryServiceState> {
    private initialized = false;
    private watcher: (() => void) | undefined;
    /** Only the newest read of the library writes the state and the watcher. */
    private readonly loads = new LatestRequest();

    constructor() {
        super(new TGlobalState(defaultState));
        this.own(settings.watch("script-library.path", () => {
            if (this.initialized) {
                this.deactivate();
                this.activate();
            }
        }));
        this.own(() => {
            this.loads.cancel();
            this.stopWatching();
        });
    }

    /** Call before using any service state. Idempotent — only initializes once. */
    ensureInitialized(): void {
        if (this.initialized) return;
        this.initialized = true;
        this.activate();
    }

    get scriptPanelIndex(): Record<string, ScriptPanelEntry[]> {
        return this.state.get().scriptPanelIndex;
    }

    get allFiles(): string[] {
        return this.state.get().allFiles;
    }

    async choose(): Promise<void> {
        const result = await api.showOpenFolderDialog({ title: t("shell.selectScriptLibraryFolder") });
        if (result && result.length > 0) settings.set("script-library.path", result[0]);
    }

    unlink(): void {
        settings.set("script-library.path", "");
    }

    // ── Private ──────────────────────────────────────────────────────────

    private activate(): void {
        const libraryPath = settings.get("script-library.path");
        if (!libraryPath) {
            this.loads.cancel();
            this.state.update((s) => {
                s.scriptPanelIndex = {};
                s.allFiles = [];
            });
            return;
        }

        void this.loads.run(() => this.readLibrary(libraryPath), (library) => {
            this.applyLibrary(library);
            if (library.exists) this.startWatching(libraryPath);
        });
    }

    private deactivate(): void {
        this.loads.cancel();
        this.stopWatching();
        this.state.update((s) => {
            s.scriptPanelIndex = {};
            s.allFiles = [];
        });
    }

    private async readLibrary(libraryPath: string): Promise<LibraryServiceState & { exists: boolean }> {
        if (!await fs.exists(libraryPath)) return { exists: false, scriptPanelIndex: {}, allFiles: [] };
        const scriptPanelIndex = await this.scanScriptPanel(libraryPath);
        const allFiles = await this.scanAllFiles(libraryPath);
        return { exists: true, scriptPanelIndex, allFiles };
    }

    private applyLibrary({ scriptPanelIndex, allFiles }: LibraryServiceState): void {
        this.state.update((s) => {
            s.scriptPanelIndex = scriptPanelIndex;
            s.allFiles = allFiles;
        });
    }

    private async scanScriptPanel(libraryPath: string): Promise<Record<string, ScriptPanelEntry[]>> {
        const scriptPanelDir = fpJoin(libraryPath, "script-panel");
        if (!await fs.exists(scriptPanelDir)) {
            return {};
        }

        const index: Record<string, ScriptPanelEntry[]> = {};

        try {
            const langDirs = await fs.listDirWithTypes(scriptPanelDir);
            for (const dirent of langDirs) {
                if (!dirent.isDirectory) continue;
                const langKey = dirent.name;
                const langDir = fpJoin(scriptPanelDir, langKey);
                const entries = await this.readScriptFiles(langDir);
                if (entries.length > 0) {
                    index[langKey] = entries;
                }
            }
        } catch {
            // Directory read failed — return empty index
        }

        return index;
    }

    private async readScriptFiles(dir: string): Promise<ScriptPanelEntry[]> {
        const entries: ScriptPanelEntry[] = [];
        try {
            const files = await fs.listDirWithTypes(dir);
            for (const dirent of files) {
                if (dirent.isDirectory) continue;
                const ext = fpExtname(dirent.name).toLowerCase();
                if (ext !== ".ts" && ext !== ".js") continue;
                entries.push({
                    name: fpBasename(dirent.name, ext),
                    path: fpJoin(dir, dirent.name),
                    ext,
                });
            }
        } catch {
            // Directory read failed — return empty
        }
        return entries;
    }

    private async scanAllFiles(libraryPath: string): Promise<string[]> {
        const files: string[] = [];
        await this.walkDir(libraryPath, libraryPath, files);
        return files;
    }

    private async walkDir(baseDir: string, currentDir: string, result: string[]): Promise<void> {
        try {
            const entries = await fs.listDirWithTypes(currentDir);
            for (const dirent of entries) {
                const fullPath = fpJoin(currentDir, dirent.name);
                if (dirent.isDirectory) {
                    await this.walkDir(baseDir, fullPath, result);
                } else {
                    const ext = fpExtname(dirent.name).toLowerCase();
                    if (ext === ".ts" || ext === ".js") {
                        const nativeRelativePath = fpRelative(baseDir, fullPath);
                        const relativePath = toForwardSlashPath(nativeRelativePath);
                        result.push(relativePath);
                    }
                }
            }
        } catch {
            // Directory read failed — skip
        }
    }

    // ── File Watching ────────────────────────────────────────────────────

    private startWatching(libraryPath: string): void {
        if (isArchivePath(libraryPath) || isAsarPath(libraryPath)) return;
        let hasReceivedBatch = false;
        let isEnded = false;
        this.watcher = subscribe(libraryPath, (batch: PathWatchBatch) => {
            if (isEnded) return;
            if (batch.ended && batch.ended !== "removed") {
                isEnded = true;
                if (hasReceivedBatch) void this.refreshAfterChange(libraryPath);
                this.watcher = undefined;
                return;
            }
            hasReceivedBatch = true;
            if (batch.changes.length || batch.rescan || batch.ended) void this.refreshAfterChange(libraryPath);
        }, {
            recursive: true,
            recoverRemoved: true,
            debounceMs: 300,
            // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Diagnostic label, not user-facing text.
            label: "library",
        });
    }

    private stopWatching(): void {
        this.watcher?.();
        this.watcher = undefined;
    }

    private async refreshAfterChange(libraryPath: string): Promise<void> {
        let applied = false;
        await this.loads.run(() => this.readLibrary(libraryPath), (library) => {
            this.applyLibrary(library);
            scriptLibrary.invalidateLibraryCache();
            applied = true;
        });
        if (!applied) return;

        // Mark autoload scripts as needing reload (user-controlled via header button)
        const { autoloadService } = await import("./autoload-service");
        autoloadService.markNeedsReload();
    }
}

export const libraryService = new LibraryService();

// =============================================================================
// Example Scripts
// =============================================================================

/**
 * Copy bundled example scripts from assets to the target library folder.
 * Skips files that already exist in the destination (never overwrites).
 */
export async function copyExampleScripts(targetPath: string): Promise<void> {
    const { api } = await import("../../ipc/renderer/api");
    const appRoot = await api.getAppRootPath();
    const sourcePath = fpJoin(appRoot, "assets", "script-library");

    if (!await fs.exists(sourcePath)) {
        return;
    }

    await copyDirRecursive(sourcePath, targetPath);
}

async function copyDirRecursive(src: string, dest: string): Promise<void> {
    if (!await fs.exists(dest)) {
        await fs.mkdir(dest);
    }

    const entries = await fs.listDirWithTypes(src);
    for (const entry of entries) {
        const srcPath = fpJoin(src, entry.name);
        const destPath = fpJoin(dest, entry.name);
        if (entry.isDirectory) {
            await copyDirRecursive(srcPath, destPath);
        } else {
            if (!await fs.exists(destPath)) {
                await fs.copyFile(srcPath, destPath);
            }
        }
    }
}
