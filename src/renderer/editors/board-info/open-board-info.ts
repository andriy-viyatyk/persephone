import { TComponentState } from "../../core/state/state";
import { CONTENT_HOST_TRAIT } from "../base/editor-traits";
import type { EditorModelInstance as EditorModel } from "../base/EditorModel";
import { transferHostInto } from "../base/host-transfer";
import type { PageModel } from "../../api/pages/PageModel";
import { BoardInfoEditorModel, getDefaultBoardInfoEditorState } from "./BoardInfoEditorModel";

/**
 * Navigate a page's main editor to the Board Info editor with explicit params.
 *
 * `switchMainEditor` alone cannot cover every opener — its board branch only knows mask-bearing
 * trusted boards and its simple branch needs a `filePath`. This helper replaces the page's main
 * editor directly, preserving a transferable content host where one exists:
 *
 * - File page / content-host board (the outgoing editor holds `CONTENT_HOST_TRAIT`): the host is
 *   transferred losslessly via `switchFrom`, so **Open board** can return to the board view with the
 *   file content intact.
 * - Simple board / `board-view` / standalone (no host): `confirmRelease` runs first (a veto aborts),
 *   then a host-less Board Info opens.
 *
 * Reached from the board-toolbar Properties button, the hub, and the update toast.
 */
export async function openBoardInfo(
    page: PageModel,
    opts: { catalogId?: string; sourceKey?: string; boardRoot?: string; title?: string },
): Promise<void> {
    await transitionPageToBoardInfo(page, opts);
}

/** Replace a page's main editor with Board Info while preserving the source's releasable state. */
export async function transitionPageToBoardInfo(
    page: PageModel,
    opts: { catalogId?: string; sourceKey?: string; boardRoot?: string; title?: string } = {},
): Promise<void> {
    const old = page.mainEditor;
    const hostTrait = old?.traits.get(CONTENT_HOST_TRAIT);
    if (old && !hostTrait && !(await page.leave.ask(old))) return; // simple/board-view veto
    const model = new BoardInfoEditorModel(
        new TComponentState({
            ...getDefaultBoardInfoEditorState(),
            ...opts,
        }),
    );
    await transferHostInto(page, old, model as unknown as EditorModel, () => {
        if (opts.boardRoot === undefined && opts.title === undefined) return;
        model.state.update((state) => {
            if (opts.boardRoot !== undefined) state.boardRoot = opts.boardRoot;
            if (opts.title !== undefined) state.title = opts.title;
        });
    });
}

/**
 * Open the Board Info editor in a NEW page for the hub's Install, Update, or
 * Properties actions). Unlike `openBoardInfo(page, …)`, which replaces an existing page's main
 * editor, this creates a fresh Board Info page and focuses it, leaving all other pages untouched.
 * `catalogId` → install mode; `boardRoot` → properties mode.
 */
export interface BoardInfoPageHandle {
    readonly pageId: string;
    /** Fires with the board root after the user registers the downloaded board. Returns the unsubscribe. */
    onInstalled(listener: (root: string) => void): () => void;
}

export async function openBoardInfoPage(
    opts: { catalogId?: string; sourceKey?: string; boardRoot?: string; installDir?: string },
): Promise<BoardInfoPageHandle> {
    const { app } = await import("../../api/app");
    const model = new BoardInfoEditorModel(
        new TComponentState({ ...getDefaultBoardInfoEditorState(), ...opts }),
    );
    await model.restore();
    const page = app.pages.lifecycle.addPage(model as unknown as EditorModel, undefined, undefined, { sourceSession: false });
    return { pageId: page.id, onInstalled: (listener) => model.installed.subscribe(listener) };
}
