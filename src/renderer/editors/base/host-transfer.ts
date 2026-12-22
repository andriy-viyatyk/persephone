import type { PageModel } from "../../api/pages/PageModel";
import type { TextFileModel } from "../content-host/TextFileModel";
import { CONTENT_HOST_TRAIT } from "./editor-traits";
import type { EditorModelInstance as EditorModel } from "./EditorModel";

/**
 * Move the page's document from `oldEditor` to `next` and install `next`, as one step: on any failure
 * before the install, the old editor gets the document back and `next` writes nothing.
 */
export async function transferHostInto(
    page: PageModel,
    oldEditor: EditorModel | null,
    next: EditorModel,
    prepare?: () => void,
): Promise<void> {
    let closed = false;
    const unwatch = page.disposed.subscribe(() => { closed = true; });
    let host: TextFileModel | null = null;
    let stamp: HostEditorStamp;
    try {
        // The old editor's own restore would adopt the host again after the transfer. A rejected
        // restore is a failed switch too: `next` is disposed and no host was taken.
        if (page.restore.isRestoring) await page.restore.ready;
        host = oldEditor?.contentHost ?? null;
        stamp = host?.state.get().editor;
        if (oldEditor) next.switchFrom(oldEditor);
        prepare?.();
        await next.restore();
        if (page.isInert) throw new Error("The page cannot take a new editor.");
    } catch (error) {
        // `contentHost` differs only when this switch took the host (not a second, concurrent switch).
        if (!closed && oldEditor && host && oldEditor.contentHost !== host) {
            try {
                giveBack(oldEditor, next, host, stamp);
            } catch (giveBackError) {
                // The switch error is the one to report.
                console.warn("[editor-switch] giving the document back failed:", giveBackError);
            }
        }
        await disposeFailed(next);
        if (!closed) page.state.update((state) => { state.version++; });
        throw error;
    } finally {
        unwatch();
    }
    if (closed) {
        await next.dispose();
        return;
    }
    await page.setMainEditor(next);
}

type HostEditorStamp = ReturnType<TextFileModel["state"]["get"]>["editor"];

function giveBack(
    oldEditor: EditorModel,
    next: EditorModel,
    host: TextFileModel,
    stamp: HostEditorStamp,
): void {
    next.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
    // `next` carries the old editor's id (cache files, board processes): dispose it under a new one.
    next.state.update((state) => { state.id = crypto.randomUUID(); });
    oldEditor.traits.get(CONTENT_HOST_TRAIT)?.adoptContentHost(host);
    host.state.update((state) => { state.editor = stamp; });
}

/** A failure while disposing must not replace the switch error. */
async function disposeFailed(editor: EditorModel): Promise<void> {
    try {
        await editor.dispose();
    } catch (error) {
        console.warn("[editor-switch] failed editor cleanup:", error);
    }
}
