import { EditorId } from "../../../shared/editor-ids";
import { createPageEditor } from "../editor-factory";
import { ContentPipe } from "../../content/ContentPipe";
import { HttpProvider } from "../../content/providers/HttpProvider";
import { ImageEditor } from "./ImageEditor";
import type { PagesModel } from "../../api/pages/PagesModel";
import { resolveSourceSession, type SourceSessionRequest } from "../../api/pages/page-source-session";
import { isPlainLocalPath } from "../../core/utils/file-path";
import { isFileUrl, isRemoteSource } from "../../content/link-utils";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";

/** Inline data, or a file of this machine. */
function isLocalImageSource(url: string): boolean {
    return /^(data|blob):/i.test(url) || (!isRemoteSource(url) && (isPlainLocalPath(url) || isFileUrl(url)));
}

/** Open an image in a fresh page, preserving browser-session access when supplied. */
export async function openImageInNewTab(
    model: PagesModel,
    imageUrl: string,
    title?: string,
    sessionHandle?: string,
    options?: { sourceSession?: SourceSessionRequest },
): Promise<void> {
    const source = resolveSourceSession(options?.sourceSession, isPlainLocalPath(imageUrl), model.query.focusedPage);
    // Without a session handle the viewer reads directly. On a route it takes only what needs no connection.
    if (source?.route && !sessionHandle && !isLocalImageSource(imageUrl)) {
        // A browser page on the same route can show a web image.
        if (/^https?:\/\//i.test(imageUrl)) {
            await model.openUrlInBrowserTab(imageUrl, { external: true, sourceSession: source });
        } else {
            ui.notify(t("browser.linkRouteUnavailable"), "warning");
        }
        return;
    }
    const privacy = source?.privacy;
    const editor = await createPageEditor(EditorId.imageView, { sessionOnly: !!privacy });
    if (!(editor instanceof ImageEditor)) throw new Error("Image editor was not created");
    editor.state.update((state) => {
        state.title = title || imageUrl.split("/").pop()?.split("?")[0] || "Image";
        // A session-only web image is read through the pipe: an <img> in the app window would cache it on disk.
        if (!sessionHandle && !(privacy && /^https?:\/\//i.test(imageUrl))) state.url = imageUrl;
    });
    if (/^https?:\/\//i.test(imageUrl)) {
        editor.pipe = new ContentPipe(
            new HttpProvider(imageUrl, sessionHandle ? { sessionHandle } : undefined),
        );
    }
    await editor.restore();
    model.lifecycle.addPage(editor, undefined, undefined, { sourceSession: source ?? false });

    if (!privacy && imageUrl.startsWith("blob:")) await editor.cacheBlobUrl(imageUrl);
}
