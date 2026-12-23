import { t } from "../../../shared/i18n/t";
import { fpBasename, fpDirname, fpExtname, fpJoin } from "../../core/utils/file-path";

import { api } from "../../../ipc/renderer/api";
import { fs as appFs } from "../../api/fs";
import { recent } from "../../api/recent";
import { getLanguageByExtension } from "../../core/utils";
import { ui } from "../../api/ui";
import type { TextFileModel } from "./TextFileModel";
import type { IContentPipe } from "../../api/types/io.pipe";
import { ContentPipe } from "../../content/ContentPipe";
import { FileProvider } from "../../content/providers/FileProvider";
import { ArchiveTransformer } from "../../content/transformers/ArchiveTransformer";
import { DisposableStore } from "../../../shared/disposable-store";
import { movedSource, watchPipeSource } from "../../content/source-watch";
import { isSessionOnlyPage } from "../../api/pages/page-session-privacy";
import { DecryptTransformer } from "../../content/transformers/DecryptTransformer";
import { documentKind } from "./document-state";
import type { SaveProblemMode } from "./SourceSync";

export class TextFileIOModel {
    private sourceWatch: (() => void) | null = null;
    private readonly disposables = new DisposableStore();
    private disposed = false;

    constructor(private model: TextFileModel) {}

    get isDisposed(): boolean {
        return this.disposed;
    }

    get providerError(): string | undefined {
        return this.model.source.providerError;
    }

    // ── Pipe helpers ─────────────────────────────────────────────────

    /** Get primary pipe from page model, auto-creating from filePath if needed (legacy compat). */
    private ensurePipe(): IContentPipe | null {
        if (this.model.pipe) return this.model.pipe;

        const filePath = this.model.state.get().filePath;
        if (!filePath) return null;

        // Legacy compatibility: create pipe from filePath
        const bangIndex = filePath.indexOf("!");
        if (bangIndex >= 0) {
            const archivePath = filePath.slice(0, bangIndex);
            const entryPath = filePath.slice(bangIndex + 1);
            this.setPrimary(new ContentPipe(
                new FileProvider(archivePath),
                [new ArchiveTransformer(archivePath, entryPath)],
            ));
        } else {
            this.setPrimary(new ContentPipe(new FileProvider(filePath)));
        }
        return this.model.pipe;
    }

    /** Replace the source pipe (disposing the old one) and watch the new source. */
    setPrimary(pipe: IContentPipe | null): void {
        this.sourceWatch?.();
        this.sourceWatch = null;
        const old = this.model.pipe;
        // Assigning `pipe` publishes on `pipeState` — it is an accessor over that channel.
        this.model.pipe = pipe;
        if (old && old !== pipe) old.dispose();
        this.setupWatch();
    }

    /** Stop watching the source without disposing the pipe. */
    stopWatch(): void {
        this.sourceWatch?.();
        this.sourceWatch = null;
    }

    /** Set up file watch via pipe.watch(). */
    setupWatch(): void {
        this.sourceWatch?.();
        this.sourceWatch = null;
        const pipe = this.model.pipe;
        if (!pipe) return;
        this.sourceWatch = this.disposables.add(watchPipeSource(pipe, {
            onChanged: this.model.source.onSourceChanged,
            // Not restore(): restore() re-runs setupWatch() synchronously, which would re-subscribe
            // from inside this callback.
            onRecovered: this.model.source.onSourceChanged,
            onMoved: (newPath) => {
                if (newPath !== pipe.provider.sourceUrl) void this.applyRenamedPath(newPath);
            },
        }, "text editor"));
    }

    // ── Public API ───────────────────────────────────────────────────

    /** The document changed: its draft must be written. */
    markModificationUnsaved = () => this.model.drafts.schedule();

    saveFile = async (saveAs?: boolean, onProblem: SaveProblemMode = "ask"): Promise<boolean> => {
        // A debounced save of a closed document must not reach Save As.
        if (this.disposed) return false;
        const { filePath, title, deleted } = this.model.state.get();
        const pipe = this.model.pipe;
        if (!saveAs && pipe?.writable && filePath && !deleted) {
            if (!(await this.model.source.save(onProblem))) return false;
            // A save names the tab after the file.
            this.model.state.update((s) => { s.title = fpBasename(s.filePath ?? filePath); });
            void this.model.detectGitRepo();
            return true;
        }
        // A background save never opens a native dialog.
        if (onProblem === "notify") {
            this.model.source.notifyNotSaved(t("editors.notSavedNeedsSaveAs", { title }));
            return false;
        }
        const savePath = await api.showSaveFileDialog({
            title: saveAs || !pipe?.writable || deleted ? "Save File As" : "Save File",
            defaultPath: filePath || title,
        });
        if (!savePath) return false;

        // Path, pipe and password are read in the queue, not before the dialog. The same path keeps the
        // pipe (and its transformers); the native dialog confirmed the overwrite.
        const saved = await this.model.source.save(onProblem, () => {
            const current = this.model.pipe;
            return current?.writable && savePath === this.model.state.get().filePath
                ? current
                : this.createSaveAsPipe(savePath);
        });
        if (!saved) return false;
        if (savePath !== filePath && !isSessionOnlyPage(this.model.page)) recent.add(savePath);
        this.model.state.update((s) => {
            s.filePath = savePath;
            s.title = fpBasename(savePath);
        });
        // filePath may have changed (untitled→saved, or Save As across repos): re-run git detection.
        void this.model.detectGitRepo();
        return true;
    };

    /** A fresh pipe for Save As; an unlocked document stays encrypted. */
    private createSaveAsPipe(savePath: string): IContentPipe {
        const { password } = this.model.state.get();
        return new ContentPipe(
            new FileProvider(savePath),
            password === undefined ? [] : [new DecryptTransformer(password)],
            password === undefined ? this.model.pipe?.encoding : "utf-8",
        );
    }

    renameFile = async (newName: string): Promise<boolean> => {
        const { filePath } = this.model.state.get();
        if (!filePath) {
            this.model.state.update((s) => {
                s.title = newName;
                s.temp = false;
            });
            return true;
        }

        const newPath = fpJoin(fpDirname(filePath), newName);
        if (await appFs.exists(newPath)) {
            ui.notify(t("editors.fileOrFolderAlreadyExists"), "warning");
            return false;
        }
        try {
            await appFs.rename(filePath, newPath);
        } catch (err) {
            ui.notify(err.message || "Failed to rename file.", "warning");
            return false;
        }
        await this.applyRenamedPath(newPath);
        return true;
    };

    /** Update filePath, title, pipe and recent-files after a rename on disk. */
    applyRenamedPath = async (newSourcePath: string, movedPipe?: IContentPipe) => {
        const currentPipe = this.model.pipe;
        const snapshot = this.model.state.get();
        const oldPath = snapshot.filePath;
        const moved = currentPipe && !movedPipe
            ? movedSource(currentPipe, newSourcePath, snapshot)
            : undefined;
        const newFilePath = moved?.filePath ?? currentPipe?.logicalPathFor(newSourcePath) ?? newSourcePath;
        const newPipe = movedPipe ?? moved?.pipe ?? new ContentPipe(new FileProvider(newSourcePath));
        this.setPrimary(newPipe);

        this.model.state.update((s) => {
            s.filePath = newFilePath;
            s.title = fpBasename(newFilePath);
            if (moved) {
                s.sourceLink = moved.sourceLink;
            } else if (s.sourceLink) {
                const filePathMatches = s.sourceLink.filePath === snapshot.filePath;
                const urlMatches = s.sourceLink.url === snapshot.filePath;
                if (filePathMatches || urlMatches) {
                    s.sourceLink = {
                        ...s.sourceLink,
                        ...(filePathMatches ? { filePath: newFilePath } : {}),
                        ...(urlMatches ? { url: newFilePath } : {}),
                    };
                }
            }
        });
        if (oldPath && newFilePath !== oldPath) {
            await recent.remove(oldPath);
            if (!isSessionOnlyPage(this.model.page)) recent.add(newFilePath);
        }

        // Rename can move a file across repo boundaries — re-detect.
        void this.model.detectGitRepo();
    };

    async restore(options?: { signal?: AbortSignal }) {
        const { modified, filePath } = this.model.state.get();
        const pipe = this.ensurePipe();
        if (pipe) this.setupWatch();

        // A page made with content (`addEditorPage`) is restored before its first draft write: the text in
        // memory is the newest, and there is no source to load.
        if (!pipe && modified && this.model.drafts.pending) return;

        let draftMissing = false;
        if (modified) {
            // Throws DraftReadError: the page must not open as if there were nothing to restore.
            const draft = await this.model.drafts.read(pipe?.encoding ?? this.model.state.get().encoding);
            if (options?.signal?.aborted) return;
            if (draft) {
                // A draft never changes `encoding`: that belongs to the source.
                this.model.state.update((s) => {
                    s.content = draft.text;
                    s.encrypted = documentKind(draft.text, s.password) === "locked";
                });
                if (draft.legacy) {
                    this.model.drafts.schedule();
                    // A failure is reported and retried by the store; the old file stays until then.
                    await this.model.drafts.flush().catch((): void => undefined);
                }
                if (pipe) await this.markIfSourceDeleted(pipe, options);
                this.model.source.noteDraftRestored();
                return;
            }
            draftMissing = true;
            this.model.state.update((s) => { s.modified = false; });
        }

        if (pipe) await this.readSource(pipe, filePath, options);
        if (draftMissing && !options?.signal?.aborted) {
            const title = this.model.state.get().title;
            void ui.notify(t(pipe ? "editors.draftMissing" : "editors.draftMissingUntitled", { title }), "warning");
        }
    }

    /** A restored draft of a file that is gone keeps the page marked "deleted". */
    private async markIfSourceDeleted(pipe: IContentPipe, options?: { signal?: AbortSignal }): Promise<void> {
        try {
            const stat = await pipe.provider.stat?.();
            if (options?.signal?.aborted) return;
            if (stat && !stat.exists) {
                this.model.state.update((s) => { s.deleted = true; });
            }
        } catch {
            // stat failed — assume file exists
        }
    }

    /** Load the document from its source. */
    private async readSource(pipe: IContentPipe, filePath: string | undefined, options?: { signal?: AbortSignal }): Promise<void> {
        const ext = fpExtname(filePath || "").toLowerCase();
        try {
            await this.model.source.load(pipe, async () => {
                let fileContent: string;
                try {
                    fileContent = await pipe.readText(options);
                } catch (error) {
                    // A cancelled read is not a source error.
                    if (options?.signal?.aborted) return undefined;
                    throw error;
                }
                return options?.signal?.aborted ? undefined : fileContent || "";
            }, (text, keepContent) => {
                this.model.state.update((s) => {
                    if (!keepContent) {
                        s.content = text;
                        s.encrypted = documentKind(text, s.password) === "locked";
                        s.modified = false;
                    }
                    s.encoding = pipe.encoding;
                    // Set title from file path if still default "untitled".
                    // Preserve titles set explicitly by the content pipeline (e.g. cURL links).
                    const basename = fpBasename(filePath || "");
                    if (basename && (!s.title || s.title === "untitled")) {
                        s.title = basename;
                    }
                    const titleExt = fpExtname(s.title || "").toLowerCase();
                    s.language =
                        s.language ||
                        getLanguageByExtension(ext)?.id ||
                        getLanguageByExtension(titleExt)?.id ||
                        "plaintext";
                    s.deleted = false;
                    s.temp = false;
                });
            });
        } catch {
            // A cancelled open (page closed while loading) leaves a model that may already be disposed.
            if (options?.signal?.aborted) return;
            // The error is reported by `source`. File read failed: check if deleted.
            try {
                const stat = await pipe.provider.stat?.();
                if (stat && !stat.exists) {
                    this.model.state.update((s) => { s.deleted = true; });
                }
            } catch {
                // ignore
            }
        }
    }

    /** Write the draft now; rejects when it cannot be written. */
    async saveState(): Promise<void> {
        await this.model.drafts.flush();
        await this.model.script.flush();
    }

    dispose() {
        this.disposed = true;
        this.sourceWatch?.();
        this.sourceWatch = null;
        this.disposables.dispose();
        this.model.pipe?.dispose();
        this.model.pipe = null;
    }
}
