import { EditorId } from "../../../shared/editor-ids";
import { editorRegistry } from "../base/editorRegistry";
import { ContentPipe } from "../../content/ContentPipe";
import { HttpProvider } from "../../content/providers/HttpProvider";
import { ImageEditor } from "./ImageEditor";
import type { PagesModel } from "../../api/pages/PagesModel";
import { resolveSessionPrivacy, type SessionPrivacyRequest } from "../../api/pages/page-session-privacy";
import { editorCache } from "../../api/editor-cache";
import { isPlainLocalPath } from "../../core/utils/file-path";

/** Open an image in a fresh page, preserving browser-session access when supplied. */
export async function openImageInNewTab(
    model: PagesModel,
    imageUrl: string,
    title?: string,
    sessionHandle?: string,
    options?: { sessionOnly?: SessionPrivacyRequest },
): Promise<void> {
    const privacy = resolveSessionPrivacy(options?.sessionOnly, isPlainLocalPath(imageUrl), model.query.focusedPage);
    const editor = await editorRegistry.createEditor(EditorId.imageView);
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
    if (privacy) editorCache.keepInMemory(editor.id);
    await editor.restore();
    model.lifecycle.addPage(editor, undefined, undefined, { sessionOnly: privacy ?? false });

    if (!privacy && imageUrl.startsWith("blob:")) await editor.cacheBlobUrl(imageUrl);
}
