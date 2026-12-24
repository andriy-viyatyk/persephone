import { EditorId } from "../../../shared/editor-ids";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import type { PageModel } from "../../api/pages/PageModel";
import { ui } from "../../api/ui";
import type { TextFileModel } from "../content-host/TextFileModel";
import { editorCatalog } from "./editor-catalog";
import { CONTENT_HOST_TRAIT } from "./editor-traits";
import type { EditorModelInstance as EditorModel, EditorRestoreOptions } from "./EditorModel";
import { editorRegistry } from "./editorRegistry";
import type { TextHostEditorModel } from "./TextHostEditorModel";

/**
 * Move the page's document from `oldEditor` to `next` and install `next`, as one step: on any failure
 * before the install, the old editor gets the document back and `next` writes nothing.
 * Until the install the old editor still owns the document (its slot holds the loan).
 */
export async function transferHostInto(
    page: PageModel,
    oldEditor: EditorModel | null,
    next: EditorModel,
    prepare?: () => void,
): Promise<void> {
    const mainAtStart = page.mainEditor;
    let closed = false;
    const unwatch = page.disposed.subscribe(() => { closed = true; });
    let host: TextFileModel | null = null;
    let stamp: HostEditorStamp;
    /** This switch took the host; a second, concurrent switch never adopts it. */
    const took = () => !!host && next.contentHost === host;
    const oldOnPage = () => !closed && !!oldEditor && page.editors.includes(oldEditor);
    const returnDocument = () => {
        if (!oldEditor || !host || !took() || !oldOnPage()) return;
        try {
            giveBack(oldEditor, next, host, stamp);
        } catch (giveBackError) {
            // The switch error is the one to report.
            console.warn("[editor-switch] giving the document back failed:", giveBackError);
        }
    };
    try {
        // The old editor's own restore would adopt the host again after the transfer. A rejected
        // restore is a failed switch too: `next` is disposed and no host was taken.
        if (page.restore.isRestoring) await page.restore.ready;
        const pull = oldEditor?.contentHost?.remoteEdits.pull();
        if (pull) {
            await pull;
            if (closed || page.isInert || page.mainEditor !== mainAtStart) {
                unwatch();
                await disposeFailed(next); // it holds no host yet
                return;
            }
        }
        host = oldEditor?.contentHost ?? null;
        stamp = host?.state.get().editor;
        if (oldEditor) next.switchFrom(oldEditor);
        prepare?.();
        await next.restore();
        if (page.isInert) throw new Error("The page cannot take a new editor.");
    } catch (error) {
        unwatch();
        returnDocument();
        await disposeFailed(next);
        if (!closed) page.state.update((state) => { state.version++; });
        throw error;
    }
    // The old editor's view is still mounted: the user can have typed during `restore`.
    const late = host && took() ? host.remoteEdits.pull() : undefined;
    if (late) await late; // never rejects; the page can close during it
    unwatch();
    if (closed) {
        await next.dispose();
        return;
    }
    if (page.mainEditor !== mainAtStart) {
        // The page moved on during the wait (navigation, a rebuild switch): do not replace it.
        returnDocument();
        await disposeFailed(next);
        return;
    }
    // The loan ends before the install: the old editor no longer owns this document.
    if (host && took()) {
        host.flushPendingEdits(); // `release` does not flush: take an edit younger than the debounce first
        oldEditor?.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
    }
    await page.setMainEditor(next);
}

/**
 * `editor.restore()` for a newly opened document. When the load hook fails on a loaded host, the document
 * goes to the Text editor. Returns the editor that holds it. `page` is given when `editor` is already on it.
 * When the document is not moved, the load error is thrown.
 */
export async function restoreOpenedEditor(
    editor: EditorModel,
    options?: EditorRestoreOptions,
    page?: PageModel,
): Promise<EditorModel> {
    try {
        await editor.restore(options);
        return editor;
    } catch (loadError) {
        const moved = await moveToTextEditor(editor, loadError, options, page);
        if (moved) return moved;
        // With a page, the page keeps the failed editor for Retry and disposes it.
        if (!page) await disposeFailed(editor);
        throw loadError;
    }
}

/** `undefined` when the document stays in `editor`. */
async function moveToTextEditor(
    editor: EditorModel,
    loadError: unknown,
    options: EditorRestoreOptions | undefined,
    page: PageModel | undefined,
): Promise<EditorModel | undefined> {
    const host = editor.contentHost;
    const canMove = () => !page || page.mainEditor === editor;
    if (!host?.state.get().restored || editor.editorId === EditorId.monaco || !canMove()) return undefined;
    const stamp = host.state.get().editor;
    let text: EditorModel;
    try {
        text = await editorRegistry.createEditor(EditorId.monaco);
    } catch (error) {
        console.warn("[editor-open] creating the Text editor failed:", error);
        return undefined;
    }
    // The page is closing: it disposes `editor` with the document.
    if (options?.signal?.aborted) {
        await disposeFailed(text);
        return editor;
    }
    const report = () => ui.notify(
        t("editors.loadFailedOpenedAsText", {
            editor: editorLabel(editor.editorId),
            name: host.state.get().title,
            error: errMessage(loadError),
        }),
        "error",
    );
    try {
        // No `await` up to the adopt, so the page cannot close between the release and the adopt.
        // Release, not extract: the failed editor must not flush anything into the document.
        editor.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
        text.traits.get(CONTENT_HOST_TRAIT)?.adoptContentHost(host);
        (text as unknown as TextHostEditorModel).bootstrapFromHost();
        if (page) {
            editor.secondaryView = undefined;
            await page.setMainEditor(text);
        }
    } catch (error) {
        console.warn("[editor-open] moving the document to the Text editor failed:", error);
        if (page?.mainEditor !== text) {
            try {
                giveBack(editor, text, host, stamp);
            } catch (giveBackError) {
                console.warn("[editor-open] giving the document back failed:", giveBackError);
            }
            await disposeFailed(text);
            return undefined;
        }
    }
    if (!page) await disposeFailed(editor); // it holds no host
    report();
    return text;
}

function editorLabel(editorId: string): string {
    const description = editorCatalog.describe(editorId);
    return description?.displayLabel ?? description?.label ?? editorId;
}

type HostEditorStamp = ReturnType<TextFileModel["state"]["get"]>["editor"];

function giveBack(
    oldEditor: EditorModel,
    next: EditorModel,
    host: TextFileModel,
    stamp: HostEditorStamp,
): void {
    // Text the old editor still holds goes in before it adopts again.
    host.flushPendingEdits();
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
        console.warn("[editor] failed editor cleanup:", error);
    }
}
