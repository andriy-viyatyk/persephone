import { EditorId } from "../../../shared/editor-ids";
import type { ParsedHttpRequest } from "../../core/utils/curl-parser";
import { editorRegistry } from "../base/editorRegistry";
import { VideoEditor } from "./VideoEditor";
import type { PagesModel } from "../../api/pages/PagesModel";
import type { SessionPrivacyRequest } from "../../api/pages/page-session-privacy";

export async function openSiteActionVideo(
    model: PagesModel,
    request: ParsedHttpRequest,
    isCurrent: () => boolean,
    options?: { sessionOnly?: SessionPrivacyRequest },
): Promise<boolean> {
    const editor = await editorRegistry.createEditor(EditorId.videoView);
    if (!(editor instanceof VideoEditor)) throw new Error("Video editor was not created");
    if (!isCurrent()) {
        await editor.dispose();
        return false;
    }
    model.lifecycle.addPage(editor, undefined, undefined, options);
    await editor.submitValidatedRequest(request);
    return true;
}
