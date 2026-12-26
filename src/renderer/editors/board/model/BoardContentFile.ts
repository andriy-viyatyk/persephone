import type { IState } from "../../../core/state/state";
import type { IContentPipe } from "../../../api/types/io.pipe";
import { fs as appFs } from "../../../api/fs";
import { editorCache } from "../../../api/editor-cache";
import { fpBasename, fpJoin } from "../../../core/utils/file-path";
import { pipeForStoredSource } from "../../../content/rebuild-pipe";
import { urlPathFileName } from "../../../content/link-utils";
import { cleanForStorage, type StoredLinkData } from "../../../../shared/link-data";
import type { TextFileModel } from "../../content-host/TextFileModel";
import type { BoardEditorState } from "../BoardEditorModel";

export interface BoardContentFileOptions {
    readonly state: IState<BoardEditorState>;
    readonly editorId: () => string;
    readonly host: () => TextFileModel | null;
    /** The model's own pipe (boards without a content host). */
    readonly getPipe: () => IContentPipe | null;
    readonly setPipe: (pipe: IContentPipe) => void;
    readonly sessionHandleFor: (source: string) => string | undefined;
}

const PAGE_CLOSED = "The board page is closed.";

/** The base name a board shows as its label, made a legal file name. A query is not part of the name. */
function copyName(source: string): string {
    const name = source.includes("://") ? urlPathFileName(source) : fpBasename(source);
    // eslint-disable-next-line no-control-regex -- control characters are not legal in a file name.
    return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "content";
}

/**
 * Owner of "which file does this board page show": its current path, the address the board was given,
 * the readable local copy and the pipe of a page without a content host.
 */
export class BoardContentFile {
    private local: { source: string; path: string } | undefined;
    private pending: { source: string; promise: Promise<string> } | undefined;
    private pipePromise: Promise<IContentPipe> | undefined;
    /** Serializes every access to the copy folder. */
    private work: Promise<unknown> = Promise.resolve();
    private disposed = false;
    private readonly movedListeners = new Set<() => void>();

    constructor(private readonly options: BoardContentFileOptions) { }

    /** The document's path; before the host exists, the persisted one (switch: state.filePath, open: sourceLink.filePath). */
    currentPath(): string | undefined {
        const s = this.options.state.get();
        return this.options.host()?.state.get().filePath ?? s.filePath ?? s.sourceLink?.filePath;
    }

    /** The address the board was given. With a document it is the document's, which follows Save As and rename. */
    sourceUrl(): string | undefined {
        const own = this.options.state.get().sourceLink?.url;
        const host = this.options.host();
        if (!host) return own;
        const { sourceLink, filePath } = host.state.get();
        return sourceLink?.url ?? filePath ?? own;
    }

    /** Called on every host state change: publish a new path for the session file and the views. */
    hostChanged(filePath: string | undefined): void {
        if (!filePath) return;
        const s = this.options.state.get();
        const before = s.filePath ?? s.sourceLink?.filePath;
        if (s.filePath !== filePath) this.options.state.update((state) => { state.filePath = filePath; });
        if (before === filePath) return;
        this.local = undefined;
        this.pending = undefined;
        void this.run(() => this.removeCopy());
        for (const listener of [...this.movedListeners]) listener();
    }

    onMoved(listener: () => void): () => void {
        this.movedListeners.add(listener);
        return () => { this.movedListeners.delete(listener); };
    }

    /**
     * What the page persists for its path and link. A page without a document that was opened by a link
     * keeps its path only in `sourceLink.filePath`.
     */
    persisted(): { filePath: string | undefined; sourceLink: StoredLinkData | undefined } {
        const s = this.options.state.get();
        return {
            filePath: this.options.host() ? this.currentPath() : s.filePath,
            sourceLink: s.sourceLink ? cleanForStorage(s.sourceLink) : undefined,
        };
    }

    /** The page's own pipe, built once for concurrent callers. */
    ownPipe(withSession: boolean): Promise<IContentPipe> {
        const existing = this.options.getPipe();
        if (existing) return Promise.resolve(existing);
        return this.pipePromise ??= this.buildPipe(withSession).finally(() => { this.pipePromise = undefined; });
    }

    /**
     * A readable LOCAL path holding the current content. A plain local file is the path itself, with no I/O.
     * Any other source (archive entry, `http(s)` URL, transformed pipe) is copied into the cache from its pipe,
     * so a board reads every source as an ordinary local file. The copy is never written back.
     * Throws when the source cannot be read.
     */
    async ensureLocalPath(): Promise<string | undefined> {
        const source = this.currentPath();
        if (!source) return undefined; // plain board: no file to resolve
        if (this.local?.source === source) return this.local.path;
        let pending = this.pending;
        if (pending?.source !== source) {
            const promise = this.run(() => this.materialize(source));
            pending = this.pending = { source, promise };
        }
        try {
            const path = await pending.promise;
            // Save As or a rename during the read: the answer is for the current file.
            return this.currentPath() === source ? path : this.ensureLocalPath();
        } catch (error) {
            if (this.currentPath() !== source) return this.ensureLocalPath();
            throw error;
        } finally {
            if (this.pending === pending) this.pending = undefined;
        }
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.movedListeners.clear();
        this.options.getPipe()?.dispose();
        const removal = this.run(() => this.removeCopy());
        // Closing a page does not wait for a download; the removal is queued behind it.
        if (this.pending) void removal;
        else await removal;
    }

    private run<T>(task: () => Promise<T>): Promise<T> {
        const next = this.work.then(task, task);
        this.work = next.catch((): void => undefined);
        return next;
    }

    private async buildPipe(withSession: boolean): Promise<IContentPipe> {
        const source = this.currentPath();
        // The persisted pipe descriptor carries the true provider (an HTTP method and headers, for example);
        // a path alone is the fallback of the switch path, which has no sourceLink.
        const { pipe } = await pipeForStoredSource(this.options.state.get().sourceLink, source, {
            unknownScheme: "file",
            // Throws for a source whose session has ended.
            sessionHandle: withSession && source ? this.options.sessionHandleFor(source) : undefined,
        });
        if (this.disposed) {
            pipe.dispose();
            throw new Error(PAGE_CLOSED);
        }
        this.options.setPipe(pipe);
        return pipe;
    }

    private async materialize(source: string): Promise<string> {
        const hostPipe = this.options.host()?.pipe;
        let pipe: IContentPipe;
        if (hostPipe) {
            this.options.sessionHandleFor(source); // throws for an ended private session
            // A clone, never the document's own pipe. Without "decrypt" an encrypted source is copied
            // as it is stored: clear text never reaches the disk.
            pipe = hostPipe.clone();
            pipe.removeTransformer("decrypt");
        } else {
            pipe = await this.ownPipe(true);
        }
        try {
            if (pipe.provider.type === "file" && pipe.transformers.length === 0) {
                const path = pipe.provider.sourceUrl;
                this.local = { source, path };
                return path;
            }
            const id = this.options.editorId();
            if (editorCache.isInMemory(id)) {
                throw new Error("This page is session only, so its content is not copied to disk. Read it with a content resource.");
            }
            const buffer = await pipe.readBinary();
            if (this.disposed) throw new Error(PAGE_CLOSED);
            await this.removeCopy();
            // `<cache>/<editorId>/<base name>`: the folder per editor keeps copies of different tabs apart and
            // keeps the source's name, which boards show as their file-name label.
            const cachePath = appFs.resolveCachePath(fpJoin(id, copyName(source)));
            await appFs.writeBinary(cachePath, buffer);
            this.options.state.update((s) => { s.contentCached = true; });
            this.local = { source, path: cachePath };
            return cachePath;
        } finally {
            if (hostPipe) pipe.dispose();
        }
    }

    /** Remove the copy folder. It is derived from the stable editor id, so it needs no stored path. */
    private async removeCopy(): Promise<void> {
        const id = this.options.editorId();
        if (!this.options.state.get().contentCached || editorCache.isProtected(id)) return;
        try {
            await appFs.removeDir(appFs.resolveCachePath(id), true);
        } catch { /* best-effort cleanup: never block teardown */ }
        this.options.state.update((s) => { s.contentCached = false; });
    }
}
