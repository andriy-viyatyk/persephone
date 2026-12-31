import { EditorId } from "../../../shared/editor-ids";
import { t } from "../../../shared/i18n/t";
import { TComponentState } from "../../core/state/state";
import {
    EditorModel,
    type EditorStateBase,
    type RestoreData,
} from "../base/EditorModel";
import type { EditorDescriptor } from "../../../shared/persistence";
import { createFileIconElement } from "../../components/icons/icon-elements";
import { fpBasename, fpExtname } from "../../core/utils/file-path";
import { isFileBackedPipe } from "../../content/archive-entry-form";
import { fs as appFs } from "../../api/fs";
import { editorCache } from "../../api/editor-cache";
import { ui } from "../../api/ui";
import { pipeForStoredSource } from "../../content/rebuild-pipe";
import type { IImageExport } from "../base/IImageExport";
import type { MenuItem } from "../../core/events/context-menu";
import { blobToDataUrl, getImageDimensions, rasterToPngBlob } from "../../core/utils/image-raster";
import { ImageActions } from "../shared/image-actions";
import type { IImageEditSource, ImageEditPayload } from "../base/IImageEditSource";
import { filePathMenuItems } from "../shared/editor-menu-items";
import { errMessage } from "../../../shared/utils";
import { guard } from "../../core/utils/guard";
import { mimeTypeForPath } from "../../../shared/mime-types";
import { reportProviderError } from "../../content/source-recovery";
import { movedSource, watchPipeSource } from "../../content/source-watch";
import { ImageAnnotationModel, type ImageSize } from "./ImageAnnotationModel";
import { ImageAnnotationStore } from "./ImageAnnotationStore";
import { ImageAnnotationExport } from "./ImageAnnotationExport";
import { showConfirmationDialog } from "../../api/dialogs/ConfirmationDialog";
import { editorRaiser } from "../../api/dialogs/agent-visibility";

function extToMime(ext: string): string {
    const mime = mimeTypeForPath(`file${ext.toLowerCase()}`);
    return mime.startsWith("image/") ? mime : "image/png";
}

export interface ImageEditorState extends EditorStateBase {
    /** Source path / URL / archive-with-bang notation
     *  (`archive.zip!path/to.png`). */
    filePath?: string;
    /** Runtime image URL — blob URL (created from pipe bytes or via
     *  `cacheBlobUrl`), HTTP(S) URL (external browser-webview source),
     *  or undefined. Blob URLs are stripped from descriptors;
     *  HTTP URLs are kept (pipe re-fetches on restore). */
    url?: string;
}

export const defaultImageEditorState: ImageEditorState = {
    id: "",
    title: "",
    modified: false,
};

export function getDefaultImageEditorState(): ImageEditorState {
    return {
        ...defaultImageEditorState,
        id: crypto.randomUUID(),
    };
}

export class ImageEditor extends EditorModel<ImageEditorState> implements IImageExport, IImageEditSource {
    override readonly deferRestoreOnOpen = true;
    /** Editor identity. Matches `EditorDescriptor.editorId`. */
    readonly editorId = EditorId.imageView;

    noLanguage = true;
    readonly imageActions = new ImageActions(this);
    readonly annotations = new ImageAnnotationModel();
    private readonly annotationStore: ImageAnnotationStore;
    private readonly annotationExport: ImageAnnotationExport;
    private restoringAnnotations = false;
    private pendingBlobCache: Promise<void> | undefined;

    /** Tracks whether `restore()` or `cacheBlobUrl()` wrote a temp cache
     *  file for the image (true for non-local sources AND blob-URL
     *  imports). Gates the dispose() cleanup. */
    private cacheFileCreated = false;
    private sourceWatch: (() => void) | undefined;

    constructor(state: TComponentState<ImageEditorState>) {
        super(state);
        this.annotationStore = new ImageAnnotationStore(() => this.id, this.annotations);
        this.annotationExport = new ImageAnnotationExport(this.annotations, () => this.state.get().url);
        this.own(this.annotations.state.subscribe(() => {
            if (this.restoringAnnotations) return;
            const size = this.annotations.size;
            if (!size) return;
            this.state.update((current) => { current.modified = this.annotations.markCount > 0; });
            this.annotationStore.schedule(size.width, size.height);
        }, (annotationState) => annotationState.marks));
    }

    /** Reconstruct the pipe from the stored source if not already present. */
    private async ensurePipe(): Promise<void> {
        if (this.pipe) return;
        const { filePath, sourceLink } = this.state.get();
        if (!filePath) return;
        // The stored descriptor keeps what a path cannot say, such as that the source needs a session.
        ({ pipe: this.pipe } = await pipeForStoredSource(sourceLink, filePath, { unknownScheme: "file" }));
        // As in `TextFileModel.applyRestoreData`: a stored Mneme link can be the raw one.
        if (this.pipe?.provider.type === "mneme") {
            const link = this.pipe.logicalPath;
            this.state.update((s) => { s.filePath = link; });
        }
    }

    /** The web address that did not load; the page shows its cached copy. */
    private webUrl: string | undefined;

    private async cacheImageBuffer(buffer: Buffer): Promise<void> {
        if (editorCache.isInMemory(this.id)) return;
        try {
            const cachePath = appFs.resolveCachePath(this.id + ".img");
            await appFs.writeBinary(cachePath, buffer);
            this.cacheFileCreated = true;
        } catch { /* ignore cache write failure */ }
    }

    private async tryRestoreFromCache(): Promise<boolean> {
        if (editorCache.isInMemory(this.id)) return false;
        const cachePath = appFs.resolveCachePath(this.id + ".img");
        if (await appFs.exists(cachePath)) {
            try {
                const buffer = await appFs.readBinary(cachePath);
                // Chromium sniffs raster formats, not SVG.
                const svg = buffer.subarray(0, 256).toString("utf8").trimStart().startsWith("<");
                const blob = new Blob([new Uint8Array(buffer)], {
                    type: svg ? "image/svg+xml" : "image/png",
                });
                const blobUrl = URL.createObjectURL(blob);
                this.state.update((s) => { s.url = blobUrl; });
                this.cacheFileCreated = true;
                return true;
            } catch { /* cache read failed */ }
        }
        return false;
    }

    /** True once the editor has an image to show — the cache fallback may have
     *  supplied one after the source read failed. */
    private get hasImage(): boolean {
        return !!this.state.get().url;
    }

    private watchPipe(pipe: NonNullable<ImageEditor["pipe"]>, registerOwnership: boolean): void {
        if (!this.sourceWatch) {
            this.sourceWatch = watchPipeSource(pipe, {
                onChanged: () => {
                    if (!this.hasImage) void this.restore();
                },
                onRecovered: () => {
                    if (!this.hasImage) void this.restore();
                },
                onMoved: (newPath) => {
                    if (newPath !== pipe.provider.sourceUrl) this.followMovedSource(newPath);
                },
            }, "image editor");
            if (registerOwnership) this.own(() => this.sourceWatch?.());
        }
    }

    private followMovedSource(newSourcePath: string): void {
        const currentPipe = this.pipe;
        if (!currentPipe) return;
        const moved = movedSource(currentPipe, newSourcePath, this.state.get());
        this.sourceWatch?.();
        this.sourceWatch = undefined;
        this.pipe = moved.pipe;
        this.state.update((state) => {
            state.filePath = moved.filePath;
            state.title = moved.title;
            state.sourceLink = moved.sourceLink;
        });
        // The existing image URL and cache still represent the open image; rebinding only
        // changes where future saves and restores point.
        this.watchPipe(moved.pipe, false);
    }

    async restore(options?: { signal?: AbortSignal }): Promise<void> {
        await super.restore();
        const { filePath, url, title } = this.state.get();
        if (filePath && (!title || title === "untitled")) {
            this.state.update((s) => {
                s.title = fpBasename(filePath);
            });
        }

        await this.ensurePipe();
        if (this.pipe) {
            this.watchPipe(this.pipe, true);
            if (!url) {
                // No URL yet — read from pipe and create blob URL
                try {
                    const buffer = await this.pipe.readBinary(options);
                    if (options?.signal?.aborted) return;
                    const ext = fpExtname(
                        filePath || this.pipe.provider.sourceUrl || ".png",
                    ).toLowerCase();
                    // A data URL has no file extension: it names its own type (an SVG typed as PNG does not render).
                    const dataType = this.pipe.provider.type === "data"
                        ? /^data:(image\/[^;,]+)/i.exec(this.pipe.provider.sourceUrl)?.[1].toLowerCase()
                        : undefined;
                    const mimeType = dataType ?? extToMime(ext);
                    const blob = new Blob([new Uint8Array(buffer)], {
                        type: mimeType,
                    });
                    const blobUrl = URL.createObjectURL(blob);
                    this.state.update((s) => { s.url = blobUrl; });

                    // Cache to disk for restart recovery (non-local sources only)
                    if (
                        this.pipe.provider.type !== "file"
                        || this.pipe.transformers.length > 0
                    ) {
                        await this.cacheImageBuffer(buffer);
                    }
                } catch (err) {
                    if (options?.signal?.aborted) return;
                    // Pipe read failed — try cache file fallback
                    await this.tryRestoreFromCache();
                    reportProviderError(err);
                    // Swallowing this left the view showing its alt text and nothing else:
                    // a blank page that looks identical to an unsupported format, with no
                    // way to tell a 404 from a 403 from an offline machine. The editor is
                    // still usable (the path and the menu actions work), so a toast is the
                    // right weight — but it has to say something.
                    if (!this.hasImage) {
                        ui.notify(
                t("editors.failedToLoadImage", { error: errMessage(err) }),
                            "error",
                            undefined,
                            editorRaiser(this),
                        );
                    }
                }
            } else if (!isFileBackedPipe(this.pipe)) {
                // URL already set (HTTP image) — cache in background for
                // offline restart
                this.pipe.readBinary()
                    .then((buffer) => this.cacheImageBuffer(buffer))
                    .catch(() => { /* ignore */ });
            }
        } else if (!url) {
            // No pipe, no url — try cache file fallback (restart after blob
            // URL scenario)
            await this.tryRestoreFromCache();
        }
        await this.restoreAnnotations();
    }

    /** The one place that measures the image. `undefined`: it does not load, or has no raster size. */
    private async loadAnnotationDimensions(): Promise<ImageSize | undefined> {
        const url = this.state.get().url;
        if (!url) return undefined;
        try {
            const { width, height } = await getImageDimensions(url);
            return width > 0 && height > 0 ? { width, height } : undefined;
        } catch {
            const webUrl = this.webUrl ?? url;
            if (!/^https?:\/\//i.test(webUrl)) return undefined;
            if (!this.webUrl && await this.tryRestoreFromCache()) {
                this.webUrl = webUrl;
                return this.loadAnnotationDimensions();
            }
            // The host only: a signed address is long and holds a signature.
            ui.notify(t("editors.failedToLoadImage", { error: new URL(webUrl).host }), "error", undefined, editorRaiser(this));
            return undefined;
        }
    }

    private async restoreAnnotations(): Promise<void> {
        // A known size means the marks in the model are the truth; a later restore() must not replace them.
        if (this.annotations.size) return;
        const size = await this.loadAnnotationDimensions();
        const stored = await this.annotationStore.read();
        if (this.annotations.size) return; // a second restore() finished while this one waited
        if (!size) {
            // Stored marks stay on disk, and closing the page must still ask before they go.
            this.state.update((state) => { state.modified = stored !== undefined; });
            return;
        }
        this.restoringAnnotations = true;
        try {
            const valid = stored ? this.annotations.restore(stored, size.width, size.height) : false;
            this.annotations.setSize(size);
            this.state.update((state) => { state.modified = valid && this.annotations.markCount > 0; });
            if (stored && !valid) void this.deleteInvalidAnnotationsAfterRestore();
        } finally {
            this.restoringAnnotations = false;
        }
    }

    private async deleteInvalidAnnotationsAfterRestore(): Promise<void> {
        for (let attempt = 0; attempt < 40; attempt++) {
            if (!editorCache.isProtected(this.id)) {
                await guard("Failed to clear image annotations", () => this.annotationStore.delete());
                return;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
    }

    async saveState(): Promise<void> {
        await this.pendingBlobCache;
        const size = this.annotations.size;
        if (size) await this.annotationStore.flush(size.width, size.height);
    }

    ownsDuplicateCache(): boolean { return true; }

    override get hasPendingDraft(): boolean { return this.annotationStore.pending; }

    applyRestoreData(data: RestoreData<ImageEditorState>): void {
        super.applyRestoreData(data);
        if (data.filePath) {
            this.state.update((s) => { s.filePath = data.filePath; });
        }
        if (data.url) {
            this.state.update((s) => { s.url = data.url; });
        }
    }

    getRestoreData(): EditorDescriptor {
        const s = this.state.get();
        // Blob URLs don't survive across sessions — strip them.
        // HTTP(S) URLs are kept as display metadata (the pipe handles
        // re-fetch on restore). filePath is preserved verbatim.
        const url = this.webUrl ?? (s.url?.startsWith("blob:") ? undefined : s.url);
        return {
            editorId: this.editorId,
            id: s.id,
            state: {
                ...s,
                url,
            } as unknown as Record<string, unknown>,
        };
    }

    async dispose(): Promise<void> {
        await this.annotationStore.dispose();
        // Revoke active blob URL (in-memory resource).
        const url = this.state.get().url;
        if (url && url.startsWith("blob:")) {
            URL.revokeObjectURL(url);
        }
        // Delete cache file (on-disk resource) if we created one.
        if (this.cacheFileCreated && !editorCache.isProtected(this.id)) {
            const cachePath = appFs.resolveCachePath(this.id + ".img");
            try { await appFs.delete(cachePath); } catch { /* ignore */ }
        }
        await super.dispose();
    }

    /** Cache blob URL content to disk (called by openImageInNewTab for
     *  blob URLs — after addPage). Lets a freshly-imported blob image
     *  survive an app restart via tryRestoreFromCache(). */
    async cacheBlobUrl(blobUrl: string): Promise<void> {
        this.pendingBlobCache = (async () => { try {
            const response = await fetch(blobUrl);
            const buffer = Buffer.from(await response.arrayBuffer());
            await this.cacheImageBuffer(buffer);
        } catch { /* ignore cache failure */ } })();
        await this.pendingBlobCache;
    }

    // ── Image export (IImageExport) ─────────────────────────────────────

    /** Rasterise the displayed image to a PNG blob (re-encode to PNG). */
    async exportPng(): Promise<Blob> {
        const url = this.state.get().url;
        if (!url) throw new Error("No image to export");
        if (this.annotations.markCount) return this.annotationExport.exportPng();
        return rasterToPngBlob(url);
    }

    override async confirmRelease(): Promise<boolean> {
        if (!this.modified) return true;
        return await showConfirmationDialog({
            title: t("editors.unsavedChanges"),
            message: t("editors.discardImageAnnotations"),
        }, editorRaiser(this)) === "Yes";
    }

    override confirmReleaseFor(reason: "normal" | "board-window-quit"): Promise<boolean> {
        return reason === "board-window-quit" ? Promise.resolve(true) : this.confirmRelease();
    }

    override unsavedStamp(): unknown {
        return this.annotations.state.get().marks;
    }

    override needsReleaseConfirmation(reason: "normal" | "board-window-quit" = "normal"): boolean {
        return this.modified && reason === "normal";
    }

    suggestedImageName(): string {
        const filePath = this.state.get().filePath;
        return filePath ? fpBasename(filePath).replace(/\.\w+$/, "") : "image";
    }

    /** t("editors.saveOriginal") menu action — write the source bytes in their original
     *  format (no re-encode). Reads via the content pipe (local / archive /
     *  cached URL) and falls back to fetching the runtime URL. */
    saveOriginal = async (): Promise<void> => {
        const { filePath, url } = this.state.get();
        const raiser = editorRaiser(this);
        await this.ensurePipe();
        const sourceName = filePath
            ? fpBasename(filePath)
            : (this.pipe?.provider.sourceUrl
                ? fpBasename(this.pipe.provider.sourceUrl)
                : undefined);
        const ext = (fpExtname(sourceName ?? ".png").replace(/^\./, "") || "png").toLowerCase();
        const baseName = sourceName ? sourceName.replace(/\.\w+$/, "") : "image";

        const savePath = await appFs.showSaveDialog({
            title: t("editors.saveImageLabel"),
            defaultPath: `${baseName}.${ext}`,
            filters: [
                { name: ext.toUpperCase(), extensions: [ext] },
                { name: "All Files", extensions: ["*"] },
            ],
        });
        if (!savePath) return;

        try {
            let buffer: Buffer;
            if (this.pipe) {
                buffer = await this.pipe.readBinary();
            } else if (url) {
                const response = await fetch(url);
                buffer = Buffer.from(await response.arrayBuffer());
            } else {
                return;
            }
            await appFs.saveBinaryFile(savePath, buffer);
        } catch (err) {
            ui.notify(t("editors.failedToSaveImage", { error: errMessage(err) }), "error", undefined, raiser);
        }
    };

    imageEditPayload = async (): Promise<ImageEditPayload | undefined> => {
        const { filePath, url } = this.state.get();
        if (this.annotations.markCount > 0) {
            const baseName = filePath ? fpBasename(filePath).replace(/\.\w+$/, "") : "image";
            return { dataUrl: await blobToDataUrl(await this.exportPng()), mimeType: "image/png", title: baseName };
        }
        let dataUrl: string;
        let mimeType: string;
        if (this.pipe) {
            const buffer = await this.pipe.readBinary();
            const ext = fpExtname(
                filePath || this.pipe.provider.sourceUrl || ".png",
            ).toLowerCase();
            mimeType = extToMime(ext);
            dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
        } else if (url) {
            const response = await fetch(url);
            const blob = await response.blob();
            mimeType = blob.type || "image/png";
            const buffer = Buffer.from(await blob.arrayBuffer());
            dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
        } else {
            return undefined;
        }
        const baseName = filePath
            ? fpBasename(filePath).replace(/\.\w+$/, "")
            : "image";
        return {
            dataUrl,
            mimeType,
            title: baseName,
        };
    };

    getIconElement = (): Element => createFileIconElement({
        path: this.state.get().filePath || "image.png",
        width: 12,
        height: 12,
    });

    /** Show in File Explorer / Copy File Path for the image's source path. */
    onGetMenuItems(): MenuItem[] {
        return filePathMenuItems(this.state.get().filePath);
    }
}
