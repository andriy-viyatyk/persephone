import { TComponentState } from "../../core/state/state";
import { fpDirname } from "../../core/utils/file-path";
import { isFileBackedPipe } from "../../content/archive-entry-form";
import type { IContentPipe } from "../../api/types/io.pipe";
import type { PageModel } from "../../api/pages/PageModel";
import { ExplorerEditor, getDefaultExplorerEditorState } from "./ExplorerEditorModel";
import type { FileSearchState } from "../../components/file-search";
import { ClipboardPanelEditor } from "../clipboard/ClipboardPanelEditorModel";
import { BoardsPanelEditor } from "../board/BoardsPanelEditorModel";
import { InternalEditorIds } from "../base/editor-ids";
import type { TreeProviderDescriptor } from "../../content/tree-providers/tree-provider-factory";

// ============================================================================
// page-explorer — Explorer provisioning for a page.
//
// Extracted from PageModel: constructing an ExplorerEditor is an editor
// concern, not page state. The page keeps thin delegates (`toggleNavigator`
// is part of IPageHost) plus the sync `findExplorer` / `canOpenNavigator`
// queries and the microtask queueing for auto-init.
// ============================================================================

/** Derive the Explorer root folder from the first panel-contributing editor
 *  exposing a local-file navigator target (Link/Todo/…). Returns
 *  "" when none has a file target (e.g. an unsaved collection). */
export function explorerRootForPanels(page: PageModel): string {
    for (const e of page.editors) {
        if (!e.contributesPanels()) continue;
        const target = e.getNavigatorTarget();
        if (!target) continue;
        if (target.pipe && isFileBackedPipe(target.pipe) && target.pipe.provider.sourceUrl) {
            return fpDirname(target.pipe.provider.sourceUrl);
        }
        if (target.filePath) {
            return fpDirname(target.filePath);
        }
    }
    return "";
}

export async function attachExplorer(
    page: PageModel,
    options: { rootPath?: string; tree?: TreeProviderDescriptor; search?: FileSearchState; title?: string },
    onCreate?: (editor: ExplorerEditor) => void,
): Promise<ExplorerEditor> {
    const explorer = attachExplorerSync(page, options, onCreate);
    await explorer.restore();
    return explorer;
}

export function attachExplorerSync(
    page: PageModel,
    options: { rootPath?: string; tree?: TreeProviderDescriptor; search?: FileSearchState; title?: string },
    onCreate?: (editor: ExplorerEditor) => void,
): ExplorerEditor {
    const state = new TComponentState({
        ...getDefaultExplorerEditorState(),
        ...(options.title ? { title: options.title } : {}),
        rootPath: options.rootPath ?? options.tree?.rootPath ?? "",
        tree: options.tree,
        searchState: options.search,
    });
    const explorer = new ExplorerEditor(state);
    onCreate?.(explorer);
    page.attach(explorer);
    return explorer;
}

/** The page's Explorer as its concrete type (`PageModel.findExplorer()` is generic). */
export function pageExplorer(page: PageModel): ExplorerEditor | undefined {
    const explorer = page.findExplorer();
    return explorer instanceof ExplorerEditor ? explorer : undefined;
}

/** The title of a page with no main editor, when its Explorer shows a board tree (`persephone.openTree`);
 *  undefined for any other editor-less page, which is titled "Empty". */
export function editorlessPageTitle(page: PageModel): string | undefined {
    if (page.mainEditor) return undefined;
    const explorer = pageExplorer(page);
    const tree = explorer?.state.get().tree;
    return tree && tree.type.includes("/") ? explorer.displayTitle : undefined;
}

/** Select a display title for a page without changing local folder or main-editor titles. */
export function pageDisplayTitle(page: PageModel): string {
    if (page.mainEditor) return page.mainEditor.displayTitle;
    return editorlessPageTitle(page) ?? "Empty";
}

export function ensureBoardsPanel(page: PageModel): BoardsPanelEditor {
    const existing = page.editors.find(editor => editor.editorId === InternalEditorIds.boards);
    if (existing) return existing as BoardsPanelEditor;
    const editor = BoardsPanelEditor.create();
    page.attach(editor);
    return editor;
}

export function ensureClipboardPanel(page: PageModel): ClipboardPanelEditor {
    const existing = page.editors.find(editor => editor.editorId === InternalEditorIds.clipboard);
    if (existing) return existing as ClipboardPanelEditor;
    const editor = ClipboardPanelEditor.create();
    page.attach(editor);
    return editor;
}

export function openBoardsPanel(page: PageModel): void {
    ensureBoardsPanel(page);
    page.ensureSecondaryViewsModel();
    page.expandPanel("boards");
}

export function openClipboardPanel(page: PageModel): void {
    ensureClipboardPanel(page);
    page.ensureSecondaryViewsModel();
    page.expandPanel("clipboard");
}

/** When the sidebar is mandatory (a panel editor like Links is present) and
 *  there is no Explorer yet, auto-create one rooted at the panel editor's
 *  file folder — restoring the pre-mandatory-sidebar affordance where the
 *  user could toggle a file-folder Explorer alongside the panels. Guarded by
 *  `findExplorer()` so a persisted Explorer re-attached during session
 *  restore is never duplicated (the page defers this call to a microtask;
 *  all restore attaches run synchronously before it fires). */
export async function autoInitExplorer(page: PageModel): Promise<void> {
    if (page.findExplorer()) return;
    if (!page.sidebarMandatory) return;
    const rootPath = explorerRootForPanels(page);
    if (!rootPath) return;
    await attachExplorer(page, { rootPath });
}

/** Toggle the SecondaryViews panel. Creates an ExplorerEditor (rooted at the
 *  given pipe's / file's folder) when the page has neither an Explorer nor a
 *  sidebar model yet. */
export async function toggleNavigator(
    page: PageModel,
    pipe?: IContentPipe | null,
    filePath?: string,
    options?: { rootPath?: string },
): Promise<void> {
    const existing = page.findExplorer();
    if (existing || page.secondaryViewsModel) {
        const open = page.ensureSecondaryViewsModel().state.get().open;
        page.setSecondaryViewsState({ open: !open });
        return;
    }

    let rootPath = options?.rootPath ?? "";
    if (rootPath) {
        // Explicit roots are already folders; do not reinterpret them as file targets.
    } else if (pipe && isFileBackedPipe(pipe) && pipe.provider.sourceUrl) {
        rootPath = fpDirname(pipe.provider.sourceUrl);
    } else if (filePath) {
        rootPath = fpDirname(filePath);
    }
    if (!rootPath) return;

    await attachExplorer(page, { rootPath });

    page.setSecondaryViewsState({ open: true });
}
