import { api } from "../../../ipc/renderer/api";
import { fs as appFs } from "../../api/fs";
import { ui } from "../../api/ui";
import { openImageForEdit, getMissingEditCapabilityMessage } from "../../api/capability-feedback";
import { pages } from "../../api/pages";
import { pageSourceSession, type SourceSessionRequest } from "../../api/pages/page-source-session";
import type { IImageEditSource } from "../base/IImageEditSource";
import type { IImageExport } from "../base/IImageExport";
import { blobToBuffer, blobToDataUrl } from "../../core/utils/image-raster";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { editorRaiser } from "../../api/dialogs/agent-visibility";

export type ImageExportAction = "copy" | "open-in-image-view" | "edit-image";

export interface ImageActionsOptions {
    copyError?: (error: unknown) => Error;
    drawingEditorError?: (error: unknown) => Error;
    runExportAction?: (action: ImageExportAction, run: (blob: Blob) => Promise<void>) => Promise<void>;
    onDrawingEditorFailure?: (error: unknown) => boolean;
}

/** `id` is the editor id: an opened image is kept the way the page of its editor is. */
export type ImageActionSource = IImageExport & IImageEditSource & { readonly id: string };

export async function copyPngBlobToClipboard(blob: Blob, sessionOnly?: boolean): Promise<void> {
    await api.clipboardWritePng(new Uint8Array(await blob.arrayBuffer()), sessionOnly);
}

export async function writePngToFile(source: IImageExport, filePath: string): Promise<string> {
    const blob = await source.exportPng();
    await appFs.writeBinary(filePath, await blobToBuffer(blob));
    return filePath;
}

export async function savePngViaDialog(source: IImageExport): Promise<void> {
    // An editor model names its page; any other source takes the page in front.
    const raiser = editorRaiser(source as unknown as Parameters<typeof editorRaiser>[0]);
    const path = await appFs.showSaveDialog({
        title: t("menus.saveImage"),
        defaultPath: `${source.suggestedImageName()}.png`,
        filters: [
            { name: "PNG", extensions: ["png"] },
            { name: "All Files", extensions: ["*"] },
        ],
    });
    if (!path) return;
    try {
        await appFs.writeBinary(path, await blobToBuffer(await source.exportPng()));
    } catch (error) {
        ui.notify(t("menus.failedToSaveImage", { error: errMessage(error) }), "error", undefined, raiser);
    }
}

/** Shared owner for image actions; models retain export and edit-source preparation. */
export class ImageActions {
    public constructor(
        private readonly source: ImageActionSource,
        private readonly options: ImageActionsOptions = {},
    ) {}

    /** Named, not left to the focused page: an export can outlast the user's click, and an agent makes none. */
    private get sourceSession(): SourceSessionRequest {
        const page = pages.query.findPage(this.source.id);
        return page ? pageSourceSession(page) ?? false : undefined;
    }

    async copy(blob?: Blob): Promise<void> {
        const source = this.sourceSession;
        const sessionOnly = !!(source && source.privacy);
        const run = async (image: Blob): Promise<void> => {
            await copyPngBlobToClipboard(image, sessionOnly);
        };
        try {
            if (blob) return await run(blob);
            if (this.options.runExportAction) return await this.options.runExportAction("copy", run);
            return await run(await this.source.exportPng());
        } catch (error) {
            if (this.options.copyError) throw this.options.copyError(error);
            throw error;
        }
    }

    saveAsPng(): Promise<void> {
        return savePngViaDialog(this.source);
    }

    async openInDrawingEditor(): Promise<void> {
        const sourceSession = this.sourceSession;
        const payload = await this.source.imageEditPayload();
        if (!payload) return;
        try {
            await openImageForEdit(payload, { sourceSession });
        } catch (error) {
            if (getMissingEditCapabilityMessage(error, "image.edit")) throw error;
            if (this.options.onDrawingEditorFailure?.(error)) return;
            if (this.options.drawingEditorError) throw this.options.drawingEditorError(error);
            throw error;
        }
    }

    openInImageView(): Promise<void> {
        if (!this.options.runExportAction) return Promise.reject(new Error("Image view action is not available"));
        const sourceSession = this.sourceSession;
        return this.options.runExportAction("open-in-image-view", async (blob) => {
            pages.openImageInNewTab(URL.createObjectURL(blob), undefined, undefined, { sourceSession });
        });
    }

    editImage(): Promise<void> {
        if (!this.options.runExportAction) return Promise.reject(new Error("Image edit action is not available"));
        const sourceSession = this.sourceSession;
        return this.options.runExportAction("edit-image", async (blob) => {
            await openImageForEdit(
                { dataUrl: await blobToDataUrl(blob), mimeType: "image/png", title: this.source.suggestedImageName() },
                { sourceSession },
            );
        });
    }
}
