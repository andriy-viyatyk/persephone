import { EditorId } from "../../../shared/editor-ids";
import type { PagesModel } from "./PagesModel";
import type { PageModel } from "./PageModel";
import type { NavigationTicket } from "./PageLeave";
import type { OpenInterceptorOutcome } from "./PagesLifecycleModel";
import type { EditorModelInstance as EditorModel } from "../../editors/base";
import type { ILinkData } from "../../../shared/link-data";
import type { IContentPipe } from "../types/io.pipe";
import type { PageHistoryEntry } from "../../../shared/persistence";
import { newTextFileModel } from "../../editors/content-host/TextFileModel";
import { restoreOpenedEditor } from "../../editors/base/host-transfer";
import { isFocusInSidebar } from "../../core/utils/focus-utils";
import { fileIdentity, fpBasename } from "../../core/utils/file-path";
import { isSourceMissing } from "../../content/source-presence";
import { editorCache } from "../editor-cache";
import { ui } from "../ui";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { applyOpenHints, prepareOpenedEditor, registerOpenSession } from "./open-request";
import type { PageOpenRequest } from "./open-request";
import {
    createEditorFromContentHost,
    constructEditorFromFile,
    createEditorFromFolder,
} from "../../editors/editor-factory";

// ============================================================================
// PageNavigator — navigate an existing page to a new file.
//
// The single entry point `navigatePageTo` runs these named steps in order:
//   1. leaveThen                  — "save changes?" unless the editor survives; asked before and after a build
//   2. reusableEditor             — per-page singleton (Git Tree) or same-file editor lingering as a panel
//   3. buildEditor                — fresh build (preview editor vs explicit host target) with fallbacks
//   4. prepareOpenedEditor        — source link and title on the content owner
//   5. attach + post-attach       — diff revisions, fragment, reveal/highlight
//   6. finishNavigation           — show/focus-unless-sidebar/save (shared exit)
//
// The navigation requested last wins (`PageLeave`): an older one drops what it built and resolves `false`.
// Between the last question and `setMainEditor` there is no `await`.
// ============================================================================

export interface NavigatePageToOptions extends Omit<PageOpenRequest, "sourceLink"> {
    sourceLink?: ILinkData;
    pipe?: IContentPipe;
    historyMove?: HistoryMove;
    /** Set by a caller that took the navigation's place in the order before its own waits. */
    ticket?: NavigationTicket;
}

export interface HistoryMove {
    direction: "back" | "forward";
    entry: PageHistoryEntry;
    committed?: boolean;
}

/** Shared exit for every successful navigation path: repaint, focus (unless
 * the user is working in a sidebar panel, such as the Explorer tree, so keep
 *  persist. */
function finishNavigation(model: PagesModel, page: PageModel): void {
    model.onShow.send(page);
    if (!isFocusInSidebar()) model.onFocus.send(page);
    model.persistence.saveState();
}

function sameFileIdentity(first: string, second: string): boolean {
    return fileIdentity(first) === fileIdentity(second);
}

/**
 * Asks until the main editor, as it is now, may be left, then runs `attach` in the same turn: `attach`
 * must call `setMainEditor` before its first `await`. `false` when the user cancels or the navigation
 * is no longer wanted.
 *
 * No question when the main editor survives this navigation (demotes to a sidebar panel): nothing is
 * discarded. A genuine close asks on its own path.
 */
async function leaveThen(
    page: PageModel,
    wanted: () => boolean,
    sourceLink: ILinkData | undefined,
    attach: () => Promise<void>,
): Promise<boolean> {
    for (;;) {
        if (!wanted()) return false;
        const editor = page.mainEditor;
        if (!editor || editor.survivesNavigation(sourceLink)) break;
        const pull = editor.contentHost?.remoteEdits.pull();
        if (pull) {
            await pull;
            if (!wanted() || page.mainEditor !== editor) continue;
        }
        if (page.leave.covers(editor)) break;
        if (!(await page.leave.confirmLeave(editor))) return false;
    }
    await attach();
    return true;
}

/**
 * An editor already on the page that this navigation brings back instead of building one.
 *
 * A Pattern B editor that survives navigation (Git Tree) is a per-page singleton: a second instance
 * would accumulate as a redundant surviving secondary panel.
 *
 * Else an editor that represents the same file: a modified editor that survived an earlier navigation
 * (e.g. a Link editor with unsaved edits) lingers as a sidebar panel, and re-selecting its file must
 * restore that instance with its edits. An explicit content-host target must still match its type, so
 * "open in a different view" of an already-open file is never hijacked.
 */
function reusableEditor(
    page: PageModel,
    newFilePath: string,
    options: NavigatePageToOptions | undefined,
): EditorModel | undefined {
    const navTarget = options?.target;
    const singleton = navTarget
        ? page.editors.find((e) => e.matchesNavigationTarget?.(navTarget, newFilePath))
        : undefined;
    if (singleton) return singleton;
    const existingForFile = page.findEditorByFilePath(newFilePath);
    if (
        !existingForFile ||
        existingForFile === page.mainEditor ||
        (navTarget && existingForFile.editorId !== navTarget)
    ) {
        return undefined;
    }
    return existingForFile;
}

/** Build the new editor, falling back to an empty text page on a missing
 *  file or a build failure (with a toast either way). */
async function buildEditor(
    newFilePath: string,
    options: NavigatePageToOptions | undefined,
    sessionOnly: boolean,
    signal: AbortSignal,
): Promise<EditorModel> {
    /** Before the first write of a restore. */
    const keep = (editor: { readonly id: string }): void => { if (sessionOnly) editorCache.keepInMemory(editor.id); };
    // A path that cannot be read is not missing: its editor shows the reason.
    const found = !(await isSourceMissing(newFilePath, options?.pipe));
    // A dropped navigation reports nothing: `navigatePageTo` turns this into `false`.
    signal.throwIfAborted();
    if (!found) {
        if (options?.historyMove) throw new Error("History source no longer exists.");
        ui.notify(t("api.fileNotFound", { name: fpBasename(newFilePath) }), "error");
        const host = newTextFileModel("");
        host.state.update((s) => {
            s.title = fpBasename(newFilePath);
        });
        const editor = createEditorFromContentHost(host);
        keep(editor);
        await host.restore();
        return editor;
    }
    if (options?.folderPath !== undefined) {
        if (!options.target) throw new Error("Folder editor link has no target editor.");
        try {
            const editor = await createEditorFromFolder(
                options.target,
                options.folderPath,
            );
            keep(editor);
            return editor;
        } catch (err) {
            signal.throwIfAborted();
            if (!options.historyMove) ui.notify(t("api.failedToOpenFolder", { error: errMessage(err) }), "error");
            throw err;
        }
    }
    try {
        const editor = await constructEditorFromFile(
            newFilePath,
            options?.pipe,
            options?.target,
            options?.title,
            {
                forceText: !!(options?.forceTextEditor || options?.revealLine || options?.highlightText),
                selectPreview: true,
            },
        );
        keep(editor);
        // Not restored: the caller drops it.
        if (signal.aborted) return editor;
        return await restoreOpenedEditor(editor, { signal });
    } catch (err) {
        signal.throwIfAborted();
        if (options?.historyMove) throw err;
        ui.notify(
            t("api.failedToOpenNamedFileWithError", { name: fpBasename(newFilePath), error: errMessage(err) }),
            "error",
        );
        const host = newTextFileModel("");
        const editor = createEditorFromContentHost(host);
        keep(editor);
        await host.restore();
        return editor;
    }
}

export async function navigatePageTo(
    model: PagesModel,
    pageId: string,
    newFilePath: string,
    options?: NavigatePageToOptions,
    intercept?: (options?: NavigatePageToOptions) => Promise<OpenInterceptorOutcome<NavigatePageToOptions>>,
): Promise<boolean> {
    const page = model.query.findPage(pageId);
    // Before the first await: the order of requests is the order of navigations.
    const own = options?.ticket ? undefined : page?.leave.begin();
    const ticket = options?.ticket ?? own;
    try {
        // Back or Forward overtaken by a newer navigation during its source checks: nothing to route.
        if (ticket?.signal.aborted) return false;
        if (intercept) {
            const outcome = await intercept(options);
            if (outcome.kind === "take") return true;
            options = outcome.options ?? options;
        }
        if (!page || !ticket) return false;
        const wanted = () => !ticket.signal.aborted && model.query.findPage(pageId) === page && !page.isInert;
        try {
            return await runNavigation(model, page, newFilePath, options, ticket.signal, wanted);
        } catch (error) {
            if (!wanted()) return false;
            throw error;
        }
    } finally {
        own?.end();
    }
}

async function runNavigation(
    model: PagesModel,
    page: PageModel,
    newFilePath: string,
    options: NavigatePageToOptions | undefined,
    signal: AbortSignal,
    wanted: () => boolean,
): Promise<boolean> {
    if (!wanted()) return false;
    await page.restore.ready;
    if (!wanted()) return false;
    const request: PageOpenRequest = {
        ...options,
        filePath: newFilePath,
        title: options?.title ?? options?.sourceLink?.title,
        sourceUrl: options?.sourceUrl ?? options?.sourceLink?.url ?? options?.pipe?.provider.sourceUrl ?? newFilePath,
        sourceLink: options?.sourceLink,
    };

    const currentFilePath = page.mainEditor?.filePath;
    const needsReveal = !!(request.revealLine || request.highlightText);
    if (needsReveal && currentFilePath
        && sameFileIdentity(currentFilePath, newFilePath)) {
        if (page.mainEditor?.editorId !== EditorId.monaco) {
            await page.switchMainEditor(EditorId.monaco);
            if (!wanted()) return false;
        }
        const textHost = page.mainEditor?.contentHost;
        if (!textHost) return false;
        const editor = page.mainEditor;
        if (editor) applyOpenHints(page, editor, request, { exit: "reveal" });
        finishNavigation(model, page);
        return true;
    }

    /** Right before `setMainEditor`: what the page shows now is what history keeps. */
    const leave = (): PageHistoryEntry | undefined => {
        if (options?.sessionOnly) page.markSessionOnly(options.sessionOnly);
        return page.history.capture(page.mainEditor);
    };

    let reused = false;
    const reuse = async (): Promise<void> => {
        const existing = reusableEditor(page, newFilePath, options);
        if (!existing) return;
        reused = true;
        const leavingEntry = leave();
        options?.pipe?.dispose();
        if (page.mainEditor !== existing) await page.setMainEditor(existing);
        existing.onNavigationReuse?.();
        void existing.contentHost?.io.loadAgain();
        const editor = page.mainEditor;
        if (editor) applyOpenHints(page, editor, request, { exit: "reuse" });
        commitHistory(page, leavingEntry, options, newFilePath);
        finishNavigation(model, page);
    };
    if (!(await leaveThen(page, wanted, options?.sourceLink, reuse))) return false;
    if (reused) return true;

    const sessionOnly = !!(page.sessionPrivacy || options?.sessionOnly);
    const editor = await buildEditor(newFilePath, options, sessionOnly, signal);
    let leavingEntry: PageHistoryEntry | undefined;
    const attach = async (): Promise<void> => {
        leavingEntry = leave();
        prepareOpenedEditor(editor, request);
        await page.setMainEditor(editor);
        registerOpenSession(editor, request);
        applyOpenHints(page, editor, request, { exit: "fresh", newPage: false });
    };
    try {
        if (!(await leaveThen(page, wanted, options?.sourceLink, attach))) {
            await discard(editor);
            return false;
        }
    } catch (error) {
        if (!page.editors.includes(editor)) {
            await editor.dispose();
            options?.pipe?.dispose();
        }
        throw error;
    }
    if (options?.historyMove && options.folderPath !== undefined) options.pipe?.dispose();
    commitHistory(page, leavingEntry, options, newFilePath);

    finishNavigation(model, page);
    return true;
}

/** An editor built for a navigation that was dropped or cancelled. Its `options.pipe` stays with the caller. */
async function discard(editor: EditorModel): Promise<void> {
    try {
        await editor.dispose();
    } catch (error) {
        console.warn("[page-navigate] dropped editor cleanup:", error);
    }
}

function commitHistory(
    page: PageModel,
    leavingEntry: PageHistoryEntry | undefined,
    options: NavigatePageToOptions | undefined,
    destinationPath: string,
): void {
    const editor = page.mainEditor;
    if (!editor) return;
    const filePath = editor.filePath ?? editor.sourceLink?.url ?? destinationPath;
    const committed = page.history.commitNavigation(leavingEntry, options?.historyMove, {
        filePath,
        target: editor.editorId,
    });
    if (options?.historyMove && committed) options.historyMove.committed = true;
}
