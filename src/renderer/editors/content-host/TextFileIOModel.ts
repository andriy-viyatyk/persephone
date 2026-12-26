import { t } from "../../../shared/i18n/t";
import { fpBasename, fpDirname, fpExtname, fpJoin } from "../../core/utils/file-path";

import { api } from "../../../ipc/renderer/api";
import { fs as appFs } from "../../api/fs";
import { recent } from "../../api/recent";
import { getLanguageByExtension } from "../../core/utils";
import { ui } from "../../api/ui";
import type { TextFileModel } from "./TextFileModel";
import type { IContentPipe } from "../../api/types/io.pipe";
import { ContentPipe, createPipe, createPipeFromDescriptor } from "../../content/ContentPipe";
import { resolveUrlToPipeDescriptor } from "../../content/link-utils";
import { FileProvider } from "../../content/providers/FileProvider";
import { DisposableStore } from "../../../shared/disposable-store";
import { rebaseSourceLink, renamedPipe, watchPipeSource } from "../../content/source-watch";
import type { StoredLinkData } from "../../../shared/link-data";
import { isSessionOnlyPage } from "../../api/pages/page-source-session";
import { DecryptTransformer } from "../../content/transformers/DecryptTransformer";
import { documentKind } from "./document-state";
import { saveRefused } from "./save-errors";
import type { SaveProblemMode } from "./SourceSync";

export class TextFileIOModel {
    private sourceWatch: (() => void) | null = null;
    private readonly disposables = new DisposableStore();
    private disposed = false;
    private retrying: Promise<void> | undefined;

    constructor(private model: TextFileModel) {}

    get isDisposed(): boolean {
        return this.disposed;
    }

    // ── Pipe helpers ─────────────────────────────────────────────────

    /** Get primary pipe from page model, auto-creating from filePath if needed (legacy compat). */
    private ensurePipe(): IContentPipe | null {
        if (this.model.pipe) return this.model.pipe;

        const filePath = this.model.state.get().filePath;
        if (!filePath) return null;

        // Legacy compatibility: create pipe from filePath
        const descriptor = resolveUrlToPipeDescriptor(filePath);
        this.installPipe(descriptor
            ? createPipeFromDescriptor(descriptor)
            : createPipe(new FileProvider(filePath)));
        return this.model.pipe;
    }

    /** Replace the source pipe (disposing the old one) and watch the new source. */
    installPipe(pipe: IContentPipe | null): void {
        this.sourceWatch?.();
        this.sourceWatch = null;
        const old = this.model.pipe;
        // Assigning `pipe` publishes on `pipeState` — it is an accessor over that channel.
        this.model.pipe = pipe;
        if (old && old !== pipe) old.dispose();
        this.setupWatch();
    }

    /** The only writer of pipe, `filePath`, `title` and `sourceLink` after construction. */
    setSource({ pipe, link }: { pipe: IContentPipe; link?: StoredLinkData }): void {
        const before = this.model.state.get();
        const filePath = pipe.logicalPath;
        const moved = filePath !== before.filePath;
        const sourceLink = link ?? (before.sourceLink && rebaseSourceLink(before.sourceLink, pipe, moved));
        this.installPipe(pipe); // first: a state subscriber must see the new pipe
        if (!moved && !sourceLink) return;
        this.model.state.update((s) => {
            if (moved) {
                s.filePath = filePath;
                s.title = fpBasename(filePath);
            }
            if (sourceLink) s.sourceLink = sourceLink;
        });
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
                if (newPath === pipe.provider.sourceUrl) return;
                void this.moveTo(pipe.cloneForMovedSource(newPath));
                // The old watch ended with the move: a change made around it is reported by no one.
                this.model.source.onSourceChanged();
            },
        }, "text editor"));
    }

    // ── A failed load ────────────────────────────────────────────────

    /** Read again. Safe inside a watch callback: it does not touch the subscription. */
    retryLoad = (): Promise<void> => this.retrying ??= this.runRetry().finally(() => { this.retrying = undefined; });

    /** Retry asked for by the user: the watch may have been refused, so it is set up again. */
    retryByUser = (): Promise<void> => {
        this.setupWatch();
        return this.retryLoad();
    };

    /** Opened again by the user: try a failed or missing source once more. */
    loadAgain = async (): Promise<void> => {
        if (this.model.loadError) return this.retryByUser();
        if (this.model.state.get().deleted) {
            this.setupWatch();
            this.model.source.onSourceChanged();
        }
    };

    private async runRetry(): Promise<void> {
        const pipe = this.model.pipe;
        const error = this.model.loadError;
        if (this.disposed || !pipe || !error) return;
        this.model.source.loadError.set({ ...error, retrying: true });
        // No await before this call: `readSource` queues the load in this turn.
        await this.readSource(pipe, this.model.state.get().filePath);
    }

    // ── Public API ───────────────────────────────────────────────────

    /** The document changed: its draft must be written. */
    markModificationUnsaved = () => this.model.drafts.schedule();

    saveFile = async (saveAs?: boolean, onProblem: SaveProblemMode = "ask"): Promise<boolean> => {
        // A debounced save of a closed document must not reach Save As.
        if (this.disposed) return false;
        const pull = this.model.remoteEdits.pull();
        if (pull) {
            await pull;
            if (this.disposed) return false;
        }
        const { filePath, title, deleted } = this.model.state.get();
        const pipe = this.model.pipe;
        // A document that was never read has no text to write, to this file or another.
        const unread = this.model.loadError;
        if (unread) {
            if (onProblem === "throw") throw saveRefused(this.model, { kind: "unreadable", reason: unread.message });
            const message = t("editors.notSavedUnread", { title });
            if (onProblem === "notify") this.model.source.notifyNotSaved(message);
            else ui.notify(message, "warning", undefined, this.model.page);
            return false;
        }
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

        const raiser = this.model.page;
        const newPath = fpJoin(fpDirname(filePath), newName);
        if (await appFs.exists(newPath)) {
            ui.notify(t("editors.fileOrFolderAlreadyExists"), "warning", undefined, raiser);
            return false;
        }
        try {
            await appFs.rename(filePath, newPath);
        } catch (err) {
            ui.notify(err.message || "Failed to rename file.", "warning", undefined, raiser);
            return false;
        }
        // `!`: `filePath` is set here, so `ensurePipe` returns a pipe.
        await this.moveTo(renamedPipe(this.ensurePipe()!, newPath));
        return true;
    };

    /** Follow a rename or move: the new source, then recent files. */
    private async moveTo(pipe: IContentPipe): Promise<void> {
        const oldPath = this.model.state.get().filePath;
        this.setSource({ pipe });
        const newPath = pipe.logicalPath;
        if (oldPath && newPath !== oldPath) {
            await recent.remove(oldPath);
            if (!isSessionOnlyPage(this.model.page)) recent.add(newPath);
        }

        // Rename can move a file across repo boundaries — re-detect.
        void this.model.detectGitRepo();
    }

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
            void ui.notify(t(pipe ? "editors.draftMissing" : "editors.draftMissingUntitled", { title }), "warning",
                undefined, this.model.page);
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
                let decoded: Awaited<ReturnType<IContentPipe["readDecoded"]>>;
                try {
                    decoded = await pipe.readDecoded(options);
                } catch (error) {
                    // A cancelled read is not a source error.
                    if (options?.signal?.aborted) return undefined;
                    throw error;
                }
                if (options?.signal?.aborted) return undefined;
                return { content: decoded.content || "", exact: decoded.exact };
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
            // `source` holds the reason. Name the tab; content, language and encoding stay untouched.
            const basename = fpBasename(filePath || "");
            this.model.state.update((s) => {
                if (basename && (!s.title || s.title === "untitled")) s.title = basename;
                s.temp = false;
            });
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
