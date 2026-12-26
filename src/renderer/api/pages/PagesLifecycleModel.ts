import { EditorId } from "../../../shared/editor-ids";
import type { PagesModel } from "./PagesModel";
import type { EditorModelInstance as EditorModel } from "../../editors/base";
import { EditorView } from "../../../shared/types";
import { t } from "../../../shared/i18n/t";
import { cleanForStorage } from "../../../shared/link-data";
import type { ILinkData } from "../../../shared/link-data";
import { attachExplorer } from "../../editors/explorer/page-explorer";
import { api } from "../../../ipc/renderer/api";
import { recent } from "../recent";
import { editorRegistry } from "../../editors/base/editorRegistry";
import { PageModel } from "./PageModel";
import { navigatePageTo, type NavigatePageToOptions } from "./PageNavigator";
import { guard } from "../../core/utils/guard";
import { REOPEN_TRAIT } from "../../editors/base/editor-traits";
import { restoreOpenedEditor } from "../../editors/base/host-transfer";
import { fpBasename } from "../../core/utils/file-path";
import { applyOpenHints, prepareOpenedEditor, registerOpenSession } from "./open-request";
import type { PageOpenRequest } from "./open-request";
import { isOwnContent, isSessionOnlyPage, resolveSourceSession } from "./page-source-session";
import type { SourceSession, SourceSessionRequest } from "./page-source-session";
import { canBulkClose } from "./page-tab-state";

import type { ILink } from "../../api/types/io.tree";
import { buildLinkEditorContent } from "../../editors/link-editor/link-open";
import type { IContentPipe } from "../../api/types/io.pipe";
import { pipeForStoredSource, pipeFromSourcePath } from "../../content/rebuild-pipe";
import { openImageForEdit } from "../capability-feedback";
import {
    newTextPageEditor,
    constructEditorFromFile,
    createEditorFromFolder,
} from "../../editors/editor-factory";

export interface OpenFileOptions extends Omit<PageOpenRequest, "sourceLink"> {
    sourceLink?: ILinkData;
    onPageCreated?: (page: PageModel) => void;
}

export type OpenInterceptorOutcome<TOptions> =
    | { kind: "take"; page: PageModel }
    | { kind: "continue"; options?: TOptions };

export interface PageOpenInterceptor {
    onOpenFile?(request: {
        filePath?: string;
        pipe?: IContentPipe;
        options?: OpenFileOptions;
    }): Promise<OpenInterceptorOutcome<OpenFileOptions>>;
    onNavigatePageTo?(request: {
        pageId: string;
        newFilePath: string;
        options?: NavigatePageToOptions;
    }): Promise<OpenInterceptorOutcome<NavigatePageToOptions>>;
}

/** The one option the page-creating functions share; see page-source-session.ts. */
export interface PageSessionOptions {
    sourceSession?: SourceSessionRequest;
}

export class PagesLifecycleModel {
    private readonly openInterceptors: PageOpenInterceptor[] = [];

    constructor(private model: PagesModel) {}

    registerOpenInterceptor(interceptor: PageOpenInterceptor): () => void {
        this.openInterceptors.push(interceptor);
        return () => {
            const index = this.openInterceptors.indexOf(interceptor);
            if (index !== -1) this.openInterceptors.splice(index, 1);
        };
    }

    private async interceptOpenFile(request: {
        filePath?: string;
        pipe?: IContentPipe;
        options?: OpenFileOptions;
    }): Promise<OpenInterceptorOutcome<OpenFileOptions>> {
        let options = request.options;
        for (const interceptor of this.openInterceptors) {
            if (!interceptor.onOpenFile) continue;
            const outcome = await interceptor.onOpenFile({ ...request, options });
            if (outcome.kind === "take") return outcome;
            options = outcome.options ?? options;
        }
        return { kind: "continue", options };
    }

    private async interceptNavigatePageTo(request: {
        pageId: string;
        newFilePath: string;
        options?: NavigatePageToOptions;
    }): Promise<OpenInterceptorOutcome<NavigatePageToOptions>> {
        let options = request.options;
        for (const interceptor of this.openInterceptors) {
            if (!interceptor.onNavigatePageTo) continue;
            const outcome = await interceptor.onNavigatePageTo({ ...request, options });
            if (outcome.kind === "take") return outcome;
            options = outcome.options ?? options;
        }
        return { kind: "continue", options };
    }

    // ── Pipe helpers ──────────────────────────────────────────────────

    // Core page operations

    private sourceFor(requested: SourceSessionRequest, ownContent: boolean): SourceSession | undefined {
        return resolveSourceSession(requested, ownContent, this.model.query.focusedPage);
    }

    /**
     * Add an editor to the page collection.
     *
     * @param editor — the EditorModel to add (null for empty pages with sidebar only)
     * @param existingPage — optional pre-created PageModel
     */
    addPage = (
        editor: EditorModel | null,
        existingPage?: PageModel,
        onPageCreated?: (page: PageModel) => void,
        options?: PageSessionOptions,
    ): PageModel => {
        const source = this.sourceFor(options?.sourceSession, isOwnContent(editor));
        const page = existingPage ?? new PageModel();
        // Before attach and before the first save of the window state.
        page.markSource(source);
        if (editor && !page.mainEditor) {
            page.attach(editor);
            page.assignMain(editor.id);
        }

        // Callbacks can inspect the attached editor identity synchronously. Content-dependent
        // callback work must await page.restore.ready when an editor opted into deferred restore.
        onPageCreated?.(page);

        const existingById = this.model.query.findPage(page.id);
        if (existingById) {
            this.model.navigation.showPage(existingById.id);
            return existingById;
        }

        this.model.attachPage(page);

        this.model.insertPage(page);
        this.model.persistence.saveState();

        return page;
    };

    retryOpen = async (
        page: PageModel,
        options?: {
            filePath?: string;
            target?: string;
            forceTextEditor?: boolean;
            sourceLink?: ILinkData;
            sessionHandle?: string;
        },
    ): Promise<void> => {
        if (page.isInert) return;
        const failedEditor = page.mainEditor;
        const filePath = options?.filePath ?? failedEditor?.filePath;
        const sourceLink = options?.sourceLink ?? failedEditor?.sourceLink;
        const target = options?.target ?? failedEditor?.editorId;
        const title = failedEditor?.title;
        if (failedEditor) {
            page.detach(failedEditor);
            await failedEditor.dispose();
        }
        await page.setMainEditor(null);

        try {
            const retrySource = sourceLink?.pipeDescriptor && options?.sessionHandle
                ? {
                    ...sourceLink,
                    pipeDescriptor: {
                        ...sourceLink.pipeDescriptor,
                        provider: {
                            ...sourceLink.pipeDescriptor.provider,
                            config: {
                                ...sourceLink.pipeDescriptor.provider.config,
                                sessionHandle: options.sessionHandle,
                            },
                        },
                    },
                }
                : sourceLink;
            const source = await pipeForStoredSource(retrySource, filePath, {
                unknownScheme: "file",
                sessionHandle: options?.sessionHandle,
            });
            const pipe = source.pipe;
            // A stale stored link is replaced by the rebased one; `retrySource` carries the session handle.
            const editorLink = source.sourceLink !== retrySource ? source.sourceLink : sourceLink;
            const editor = await constructEditorFromFile(filePath ?? "", pipe, target, title, {
                forceText: options?.forceTextEditor,
                sessionOnly: !!page.sourceSession?.privacy,
            });
            if (editorLink) {
                (editor.contentHost ?? editor).state.update((state) => { state.sourceLink = editorLink; });
            }
            await page.setMainEditor(editor);
            page.restore.start(async (signal) => { await restoreOpenedEditor(editor, { signal }, page); });
        } catch (error) {
            page.restore.start(async () => { throw error; });
        }
    };

    addEmptyPage = (options?: PageSessionOptions): PageModel => {
        const source = this.sourceFor(options?.sourceSession, true);
        const { editor } = newTextPageEditor({ sessionOnly: !!source?.privacy });
        return this.addPage(editor, undefined, undefined, {
            sourceSession: source ?? false,
        });
    };

    addEmptyPageWithNavPanel = async (folderPath: string): Promise<PageModel> => {
        const page = new PageModel();
        await attachExplorer(page, { rootPath: folderPath });
        page.ensureSecondaryViewsModel();
        return this.addPage(null, page);
    };

    /**
     * `editorSettings` (internal callers only; the scripting wrapper passes four arguments) seeds the
     * editor's saved settings on the new page's host, as if a user had chosen them earlier, e.g.
     * `{ csvWithColumns: true }` for a CSV grid whose first row holds the column names.
     */
    addEditorPage = (
        editor: EditorView,
        language: string,
        title: string,
        content?: string,
        editorSettings?: Record<string, unknown>,
        /** `password`: the content is the plain text of an unlocked document; its draft is written encrypted. */
        options?: PageSessionOptions & { password?: string },
    ): PageModel => {
        if (typeof editor !== "string") {
            throw new Error(
                `addEditorPage() expects positional arguments: (editor, language, title, content?). Got ${typeof editor} for editor. Example: addEditorPage("monaco", "plaintext", "My Page", "content")`,
            );
        }
        editorRegistry.assertKnownLanguage(language);
        const editorDef = editorRegistry.getById(editor);
        if (!editorDef && editor !== EditorId.monaco) {
            throw new Error(
                `Editor '${editor}' is not registered. Available editors: ${editorRegistry.getAll().map((e) => e.id).join(", ")}`,
            );
        }
        if (editorDef && !editorDef.hasContentHost) {
            throw new Error(
                `Cannot create '${editor}' with addEditorPage() — it is a standalone editor that requires a specialized model. Use the dedicated method instead (e.g., showBrowserPage(), showAboutPage(), openFile()).`,
            );
        }
        const source = this.sourceFor(options?.sourceSession, !content);
        const { editor: pageEditor } = newTextPageEditor({
            sessionOnly: !!source?.privacy,
            state: (s) => {
                s.title = title;
                s.language = language;
                s.editor = editorRegistry.validateForLanguage(editor, language) as EditorView;
            },
            fill: (host) => {
                // Before the content: the first draft must already be encrypted.
                if (options?.password) {
                    host.encryption.applySource({ content: "", password: options.password, encoding: "utf-8" });
                }
                if (content) host.changeContent(content);
                if (editorSettings) host.setEditorState(host.state.get().editor ?? editor, editorSettings);
            },
        });
        return this.addPage(pageEditor, undefined, undefined, {
            sourceSession: source ?? false,
        });
    };

    addDrawPage = async (dataUrl: string, title?: string, options?: PageSessionOptions): Promise<PageModel> => {
        const source = this.sourceFor(options?.sourceSession, false);
        const { pageId } = await openImageForEdit(
            { dataUrl, title: title ?? "untitled" },
            { sourceSession: source ?? false },
        );
        const page = this.model.query.findPage(pageId);
        if (!page) throw new Error(`Drawing page was not found after opening: ${pageId}`);
        return page;
    };

    openLinks = (
        links: (ILink | string)[],
        title?: string,
        options?: PageSessionOptions,
    ): PageModel => {
        const source = this.sourceFor(options?.sourceSession, false);
        const { title: normalizedTitle, content } = buildLinkEditorContent(links, title);

        const { editor } = newTextPageEditor({
            sessionOnly: !!source?.privacy,
            state: (s) => {
                s.title = normalizedTitle;
                s.language = "json";
                s.editor = editorRegistry.validateForLanguage(EditorId.linkView, "json") as EditorView;
            },
            fill: (host) => host.changeContent(content),
        });

        const page = new PageModel();
        editor.secondaryView = ["link-category"];
        page.attach(editor);
        page.assignMain(editor.id);
        page.ensureSecondaryViewsModel();
        page.expandPanel("link-category");

        this.addPage(null, page, undefined, { sourceSession: source ?? false });
        this.model.closeFirstPageIfEmpty();
        return page;
    };

    // ── File opening ─────────────────────────────────────────────────

    openFile = async (
        filePath?: string,
        pipe?: IContentPipe,
        options?: OpenFileOptions,
    ): Promise<PageModel | undefined> => {
        if (!filePath && options?.folderPath === undefined) return undefined;
        const source = this.sourceFor(
            options?.sourceSession,
            options?.folderPath !== undefined || isOwnContent(filePath),
        );
        const intercepted = await this.interceptOpenFile({ filePath, pipe, options });
        if (intercepted.kind === "take") return intercepted.page;
        options = intercepted.options ?? options;
        const request: PageOpenRequest = {
            ...options,
            filePath: options?.filePath ?? filePath,
            title: options?.title ?? options?.sourceLink?.title,
            sourceUrl: options?.sourceUrl ?? options?.sourceLink?.url ?? pipe?.provider.sourceUrl ?? filePath,
            sourceLink: options?.sourceLink
                ? cleanForStorage({
                    ...options.sourceLink,
                    pipeDescriptor: options.sourceLink.pipeDescriptor ?? pipe?.toDescriptor(),
                })
                : undefined,
        };
        // Existing-page dedupe is deliberately left intact: an already-
        // open file just activates its page and the diff metadata is dropped.
        // "Open in new Tab" preselection therefore applies only on a fresh open.
        const existingPage = filePath
            ? this.model.query.findPageByFilePath(filePath)
            : undefined;
        if (existingPage) {
            this.model.navigation.showPage(existingPage.id);
            if (existingPage.restore.state.get().status !== "ready") {
                pipe?.dispose();
            } else {
                // An existing page is saved; it does not take over the pipe of a session-only or routed open.
                const adopted = !source
                    && existingPage.mainEditor?.traits.get(REOPEN_TRAIT)?.onReopen(pipe) === true;
                if (!adopted) pipe?.dispose();
                // A source that failed or was missing is tried again.
                void existingPage.mainEditor?.contentHost?.io.loadAgain();
            }
            // The document is already open — an anchor link into it is still a jump
            // request, so honor the fragment on the live editor.
            if (request.revealLine || request.highlightText) {
                await navigatePageTo(this.model, existingPage.id, filePath as string, {
                    ...request,
                    forceTextEditor: true,
                });
            } else if (request.fragment) {
                const reveal = (): void => {
                    const editor = existingPage.mainEditor;
                    if (editor) applyOpenHints(existingPage, editor, request, { exit: "reuse" });
                };
                if (existingPage.restore.isRestoring) void existingPage.restore.ready.then(reveal, (): void => {});
                else reveal();
            }
            return existingPage;
        }

        const requestedTarget = request.target;

        // A failed editor-module load rejects out of the editor factory's `createEditorFromFile`, and every
        // caller here reaches it from a user action (explorer click, link, drop). Left
        // unguarded the rejection escaped into an un-awaited promise and the click did
        // nothing at all — shape, one path over. `undefined` is already this
        // method's "did not open" answer, so no caller changes.
        const editor = await guard(
            t("api.failedToOpenNamedFile", { name: fpBasename(filePath ?? request.folderPath ?? "folder") }),
            async () => {
                if (request.folderPath !== undefined) {
                    return createEditorFromFolder(request.target ?? "", request.folderPath, {
                        sessionOnly: !!source?.privacy,
                    });
                }
                const constructed = await constructEditorFromFile(
                    filePath as string,
                    pipe,
                    requestedTarget,
                    request.title,
                    {
                        forceText: !!(request.forceTextEditor || request.revealLine || request.highlightText),
                        selectPreview: false,
                        sessionOnly: !!source?.privacy,
                    },
                );
                const defersRestore = constructed.deferRestoreOnOpen;
                if (!defersRestore) await constructed.restore();
                return constructed;
            },
        );
        if (!editor) {
            // The factory's `createEditorFromFile` assigns the pipe to the editor it builds; that
            // editor is being discarded, so the pipe would otherwise leak.
            pipe?.dispose();
            return undefined;
        }
        if (request.folderPath !== undefined) pipe?.dispose();
        prepareOpenedEditor(editor, { ...request, target: requestedTarget });
        registerOpenSession(editor, request);
        const page = editor.deferRestoreOnOpen ? new PageModel() : undefined;
        if (page && editor.deferRestoreOnOpen) {
            // Start the attempt synchronously so the inserted page is never rendered as an editor
            // before PageContentView observes its loading shell state. The async restore body runs
            // in the next microtask, after addPage attaches the editor and inserts the page.
            const retryOptions = {
                filePath: request.filePath,
                target: requestedTarget,
                forceTextEditor: !!(request.forceTextEditor || request.revealLine || request.highlightText),
                sourceLink: request.sourceLink,
                sessionHandle: request.sessionHandle,
            };
            page.restore.start(async (signal) => { await restoreOpenedEditor(editor, { signal }, page); });
            page.restore.retry = () => this.retryOpen(page, retryOptions);
        }
        const addedPage = this.addPage(editor, page, options?.onPageCreated, {
            sourceSession: source ?? false,
        });
        const applyCurrentPageHints = (): void => {
            if (this.model.query.findPage(addedPage.id) !== addedPage) return;
            const currentEditor = addedPage.mainEditor;
            if (!currentEditor) return;
            applyOpenHints(addedPage, currentEditor, request, { exit: "fresh", newPage: true });
        };
        if (editor.deferRestoreOnOpen) {
            addedPage.restore.afterReady(applyCurrentPageHints);
        }
        else applyCurrentPageHints();
        if (filePath && !isSessionOnlyPage(addedPage)) recent.add(filePath);

        this.model.closeFirstPageIfEmpty();
        return addedPage;
    };

    closePage = async (pageId: string): Promise<boolean> => {
        const page = this.model.query.findPage(pageId);
        if (!page) return false;
        return await page.close();
    };

    /**
     * Open two files side-by-side in compare mode by grouping the pages and
     * entering compare mode.
     */
    openDiff = async (
        params: { firstPath: string; secondPath: string } | undefined,
        options?: PageSessionOptions,
    ): Promise<PageModel | undefined> => {
        if (!params) return undefined;
        const { firstPath, secondPath } = params;
        if (!firstPath || !secondPath) return undefined;
        const source = this.sourceFor(
            options?.sourceSession,
            isOwnContent(firstPath) && isOwnContent(secondPath),
        );
        const addFile = async (path: string): Promise<PageModel | undefined> => {
            const pipe = await pipeFromSourcePath(path);
            const editor = await guard(t("api.failedToOpenNamedFile", { name: fpBasename(path) }), async () => {
                const constructed = await constructEditorFromFile(path, pipe, undefined, undefined, {
                    sessionOnly: !!source?.privacy,
                });
                return restoreOpenedEditor(constructed);
            });
            if (!editor) { pipe?.dispose(); return undefined; }
            return this.addPage(editor, undefined, undefined, { sourceSession: source ?? false });
        };
        let existingFirst = this.model.query.findPageByFilePath(firstPath);
        let existingSecond = this.model.query.findPageByFilePath(secondPath);
        for (const page of [existingFirst, existingSecond]) void page?.mainEditor?.contentHost?.io.loadAgain();

        // Either side can fail to build; report and abort rather than grouping a
        // half-built comparison state.
        if (!existingFirst) {
            existingFirst = await addFile(firstPath);
            if (!existingFirst) return undefined;
        }
        if (!existingSecond) {
            existingSecond = await addFile(secondPath);
            if (!existingSecond) return undefined;
        }

        this.model.layout.groupTabs(existingFirst.id, existingSecond.id, true);
        this.model.layout.enterCompareMode(existingFirst.id);
        this.model.navigation.showPage(existingFirst.id);
        return existingFirst;
    };

    // ── Navigation within a page ─────────────────────────────────────

    /** Delegates to the named-steps implementation in ./PageNavigator.ts. */
    navigatePageTo = (
        pageId: string,
        newFilePath: string,
        options?: NavigatePageToOptions,
    ): Promise<boolean> => navigatePageTo(this.model, pageId, newFilePath, options,
        (current) => this.interceptNavigatePageTo({ pageId, newFilePath, options: current }));

    // ── Closing ──────────────────────────────────────────────────────

    private closePages = async (predicate: (page: PageModel, index: number) => boolean) => {
        const { pages } = this.model.state.get();
        const pagesToClose = pages.filter(predicate).reverse();
        for (const page of pagesToClose) {
            if (!(await page.close())) break;
        }
    };

    closeToTheRight = async (pageId: string) => {
        const { pages } = this.model.state.get();
        const anchorIndex = pages.findIndex((page) => page.id === pageId);
        return this.closePages((page, index) =>
            index > anchorIndex && canBulkClose(page),
        );
    };

    closeOtherPages = async (pageId: string) => this.closePages((page) =>
        page.id !== pageId && canBulkClose(page),
    );

    // ── Multi-window operations ──────────────────────────────────────

    // ── Duplication ──────────────────────────────────────────────────

    duplicatePage = (pageId: string): Promise<void> => this.model.pageTransfer.duplicate(pageId);

    // ── URL handling ─────────────────────────────────────────────────

    openPathInNewWindow = (filePath: string) => {
        if (!filePath) return;
        void guard(t("api.failedToOpenFile"), () => api.openNewWindow(filePath));
    };

    // ── Grouped text helper ──────────────────────────────────────────

}
