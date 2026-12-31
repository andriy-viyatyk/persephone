import { t, untranslated } from "../../../shared/i18n/t";
import type { GitRepoInfo } from "../../../ipc/git-ipc";
import { TComponentState, TOneState } from "../../core/state/state";
import { TDialogModel } from "../../core/state/model";
import { ui } from "../../api/ui";
import { DialogButton } from "../../api/dialogs/dialog-buttons";
import { editorCache } from "../../api/editor-cache";
import { EditorDraftStore, TEXT_DRAFT_NAME } from "../../api/editor-draft-store";
import type { MenuItem } from "../../core/events/context-menu";
import { textFileMenuItems } from "../shared/editor-menu-items";
import { IEditorState, EditorView } from "../../../shared/types";
import { ScriptPanelModel } from "../base/script-panel/ScriptPanel";
import { editorRegistry } from "../base/editorRegistry";
import { TextFileEncryptionModel } from "./TextFileEncryptionModel";
import { TextFileIOModel } from "./TextFileIOModel";
import { TextFileActionsModel } from "./TextFileActionsModel";
import { documentKind } from "./document-state";
import { RemoteEdits } from "./remote-edits";
import { SourceSync, type SaveProblemMode, type SourceStamp } from "./SourceSync";
import type { HostDescriptor } from "../../../shared/persistence";
import type { IContentPipe } from "../../api/types/io.pipe";
import type { IPageHost } from "../../api/pages/IPageHost";
import type { LoadError } from "../../content/source-errors";
import { createPipeFromDescriptor } from "../../content/ContentPipe";

export interface TextFileEditorModelState extends IEditorState {
    content: string;
    deleted: boolean;
    encoding?: string;
    password?: string;
    encrypted?: boolean;
    restored: boolean;
    temp: boolean;
    /** Git repo membership. Detected once on filePath resolve when
     *  the "Git integration" setting is on. `undefined` = not yet checked;
     *  `null` = checked, not a repo (or git unavailable). Not persisted —
     *  re-detected on restore. */
    gitRepo?: GitRepoInfo | null;
    /** Editor-keyed view-state slot map. Each text-bearing editor that
     *  wraps this host reads + writes its own slot via
     *  `getEditorState<XxxSettings>(this.editorId)` /
     *  `setEditorState<XxxSettings>(this.editorId, value)` from this host.
     *  Survives in-session editor switches (host outlives the editor) AND
     *  app restarts (rides host descriptor → `openFiles.txt`). */
    editorSettings?: Record<string, unknown>;
}

export const getDefaultTextFileEditorModelState = (): TextFileEditorModelState => ({
    id: crypto.randomUUID(),
    title: untranslated("untitled"),
    modified: false,
    filePath: undefined,
    editor: undefined,
    // TextFileModel-specific defaults:
    language: "plaintext",
    encoding: undefined,
    temp: true,
    content: "",
    deleted: false,
    password: undefined,
    encrypted: false,
    restored: false,
});

export class TextFileModel extends TDialogModel<TextFileEditorModelState, void> {
    // =========================================================================
    // Host-state plumbing (folded in from the former `editors/base/EditorModel.ts`).
    // =========================================================================

    /** When true, the page's `saveState` driver skips this host. */
    skipSave = false;
    /** Optional tab-icon contribution. */
    getIconElement?: () => Element | undefined;
    /** When true, the page UI hides the language dropdown. */
    noLanguage = false;
    /** In-memory data storage for scripts. Available on all page types. Does
     *  not persist to disk. */
    scriptData: Record<string, unknown> = {};

    /** Reference to the containing owner host. Set by the wrapping editor's
     *  `setPage` so the host can read sibling editors / navigator state. */
    page: IPageHost | null = null;

    /** Live pipe channel for native views; deliberately not part of editor state. */
    readonly pipeState = new TOneState<IContentPipe | null>(null);

    /**
     * Content pipe (provider + transformers). Owned by the page, disposed on
     * close. Survives editor switches because the host outlives the editor.
     *
     * Backed by `pipeState` rather than by its own field, so the value and the channel cannot
     * diverge. When this was a plain field kept in step by two explicit `pipeState.set` calls in
     * `TextFileIOModel`, `PagesLifecycleModel` assigned `editor.pipe` directly on the ordinary
     * file-open path and the channel was never told — so the footer's provider badge was missing
     * on every normally opened file and appeared only after a Save As or rename. An accessor makes
     * that whole class of miss impossible instead of fixing the one caller.
     */
    get pipe(): IContentPipe | null {
        return this.pipeState.get();
    }

    set pipe(pipe: IContentPipe | null) {
        this.pipeState.set(pipe);
    }

    /** Replace the source pipe (its owner disposes the old one and watches the new source). */
    setPipe(pipe: IContentPipe | null): void {
        this.io.installPipe(pipe);
    }

    setPage(page: IPageHost | null): void {
        this.page = page;
    }

    private readonly pendingEditsHooks = new Set<() => void>();

    /** Text held in another frame: asked for before a step that flushes, reads or gives away the document. */
    readonly remoteEdits = new RemoteEdits();

    /**
     * A hook of an editor that holds text of this document; during a switch both editors have one.
     * Hooks run in the order they were added; the returned release removes only its own.
     */
    addPendingEditsHook(hook: () => void): () => void {
        this.pendingEditsHooks.add(hook);
        return () => { this.pendingEditsHooks.delete(hook); };
    }

    /** Write what the editors still hold. Synchronous; no draft is awaited. */
    flushPendingEdits(): void {
        for (const hook of [...this.pendingEditsHooks]) hook();
    }

    // ── Standard getters (proxy state fields) ───────────────────────────

    get id(): string {
        return this.state.get().id;
    }

    get title(): string {
        return this.state.get().title;
    }

    get modified(): boolean {
        return this.state.get().modified;
    }

    get filePath(): string | undefined {
        return this.state.get().filePath;
    }

    get language(): string | undefined {
        return this.state.get().language;
    }

    /** Active secondary view panel IDs. The host's `secondaryView` field
     *  is rarely consumed (panels live on the wrapping editor's own state);
     *  the setter is preserved as a pure state mutator. */
    get secondaryView(): string[] | undefined {
        return this.state.get().secondaryView;
    }

    set secondaryView(value: string[] | undefined) {
        this.state.update((s) => { s.secondaryView = value; });
    }

    changeLanguage = (language: string | undefined): void => {
        this.state.update((s) => {
            s.language = language;
            s.editor = editorRegistry.validateForLanguage(s.editor, language || "") as EditorView | undefined;
        });
    };


    // Submodels
    drafts = new EditorDraftStore({
        id: () => this.state.get().id,
        name: TEXT_DRAFT_NAME,
        label: () => this.state.get().title,
        content: () => {
            const { modified, content, password } = this.state.get();
            // Hosts without a page (`skipSave`) get a new id on each load, so their draft could never be read.
            return this.skipSave || !modified ? undefined : { text: content, password };
        },
    });
    readonly source = new SourceSync(this);

    io = new TextFileIOModel(this);
    encryption = new TextFileEncryptionModel(this);
    actions = new TextFileActionsModel(this);
    script = new ScriptPanelModel(() => this.page);

    // =========================================================================
    // Git repo detection 
    // =========================================================================

    /** Detect git repo membership for the current filePath, gated by the
     *  "Git integration" setting. Fire-and-forget; writes host state. Detection
     *  is dir-cached in the renderer git API, so siblings don't re-spawn git. */
    detectGitRepo = async () => {
        const { git } = await import("../../api/git");
        const filePath = this.state.get().filePath;
        const info = await git.detectRepoForFile(filePath);
        const next = info ?? null;
        const cur = this.state.get().gitRepo;
        if (cur?.root !== next?.root || cur?.branch !== next?.branch) {
            this.state.update((s) => { s.gitRepo = next; });
        }
    };

    // =========================================================================
    // Encryption delegates (getters)
    // =========================================================================

    get encrypted(): boolean {
        return this.encryption.encrypted;
    }

    get decrypted(): boolean {
        return this.encryption.decrypted;
    }

    get withEncryption(): boolean {
        return this.encryption.withEncryption;
    }

    // =========================================================================
    // A source that was never read
    // =========================================================================

    get loadError(): LoadError | undefined {
        return this.source.loadError.get();
    }

    /** Throws with the reason while the document was never read: its text is unknown, not empty. */
    assertLoaded(): void {
        const error = this.loadError;
        if (error) throw new Error(`"${this.title}" could not be loaded: ${error.message}`);
    }

    // =========================================================================
    // Core state methods (remain on TextFileModel)
    // =========================================================================

    changeContent = (newContent: string, byUser?: boolean) => {
        this.assertLoaded();
        this.state.update((state) => {
            state.content = newContent;
            state.modified = true;
            state.encrypted = documentKind(newContent, state.password) === "locked";
            state.temp = state.temp && !byUser;
        });
        this.io.markModificationUnsaved();
    };

    changeEditor = (editor: EditorView) => {
        const language = this.state.get().language ?? "";
        const validated = editorRegistry.validateForLanguage(editor, language) as EditorView | undefined;
        this.state.update((s) => {
            s.editor = validated;
        });
    };

    applyRestoreData = (data: Partial<TextFileEditorModelState>): void => {
        let restoredPipe: IContentPipe | null | undefined;
        if (data.pipe) {
            try {
                restoredPipe = createPipeFromDescriptor(data.pipe as any); // eslint-disable-line @typescript-eslint/no-explicit-any
            } catch {
                restoredPipe = null;
            }
        }
        // Before the pipe is set: setting it starts the watch.
        const { sourceStamp, sourceEncoding, sourceInexact } = data as {
            sourceStamp?: SourceStamp; sourceEncoding?: string; sourceInexact?: boolean;
        };
        this.source.restoreSource(sourceStamp, sourceEncoding, sourceInexact);
        this.state.update((s) => {
            s.id = data.id || s.id;
            s.title = data.title || s.title;
            s.modified = data.modified || s.modified;
            s.filePath = data.filePath || s.filePath;
            // A window state written before has the raw link; other opens are compared with the pipe's link.
            if (restoredPipe?.provider.type === "mneme") s.filePath = restoredPipe.logicalPath;
            s.language = data.language || s.language;
            s.encoding = data.encoding || s.encoding;
            s.editor = data.editor || s.editor;
            s.temp =
                !s.filePath && (data.temp !== undefined ? data.temp : s.temp);
            if (data.editorSettings !== undefined) s.editorSettings = data.editorSettings;
        });
        if (restoredPipe !== undefined) this.setPipe(restoredPipe);
    };


    /** Host serialization. Builds a `HostDescriptor` so
     *  `MonacoEditor.getRestoreData` can attach it as `host`. Strips
     *  runtime-only / security-sensitive fields (content lives in the cache
     *  file; password never persists; encrypted/restored/deleted are
     *  reconstructed at restore time). */
    getDescriptor(): HostDescriptor {
        const s = this.state.get();
        const metadata: Record<string, unknown> = {
            id: s.id,
            title: s.title,
            modified: s.modified,
            language: s.language,
            filePath: s.filePath,
            encoding: s.encoding,
            temp: s.temp,
        };
        if (s.secondaryView !== undefined) metadata.secondaryView = s.secondaryView;
        if (s.sourceLink !== undefined) metadata.sourceLink = s.sourceLink;
        if (this.source.stamp) metadata.sourceStamp = this.source.stamp;
        if (this.source.encoding) metadata.sourceEncoding = this.source.encoding;
        if (this.source.inexact) metadata.sourceInexact = true;
        // View settings repeat document text (column names, filter values, search text), so they stay
        // in memory for a document that is not plain.
        if (s.editorSettings !== undefined && documentKind(s.content, s.password) === "plain") {
            metadata.editorSettings = s.editorSettings;
        }
        return {
            kind: "textFile",
            state: metadata,
            pipe: this.pipe?.toDescriptor(),
        };
    }

    /** Read editor-keyed view-state slot. Sync. */
    getEditorState<T>(editorId: string): T | undefined {
        return this.state.get().editorSettings?.[editorId] as T | undefined;
    }

    /** Write editor-keyed view-state slot. Sync. The shallow rebuild
     *  preserves immutability assumptions for downstream subscribers. */
    setEditorState<T>(editorId: string, value: T): void {
        this.state.update((s) => {
            s.editorSettings = {
                ...(s.editorSettings ?? {}),
                [editorId]: value as unknown,
            };
        });
    }

    /** Static factory: rebuild a TextFileModel from a HostDescriptor.
     *  Construct via newTextFileModelFromState (sync) and re-apply pipe via
     *  applyRestoreData; restore() is the caller's job. */
    static async fromDescriptor(desc: HostDescriptor): Promise<TextFileModel> {
        if (desc.kind !== "textFile") {
            throw new Error(`TextFileModel.fromDescriptor: unsupported kind "${desc.kind}"`);
        }
        const baseState = desc.state as Partial<IEditorState>;
        const model = newTextFileModelFromState(baseState);
        model.applyRestoreData({ ...baseState, pipe: desc.pipe });
        return model;
    }

    // =========================================================================
    // Lifecycle
    // =========================================================================

    async saveState(): Promise<void> {
        await this.io.saveState();
    }

    async restore(options?: { signal?: AbortSignal }) {
        await this.io.restore(options);
        await this.script.restore(this.state.get().id);
        void this.detectGitRepo();
        this.state.update((s) => {
            s.restored = true;
        });
    }

    async dispose(): Promise<void> {
        this.source.dispose();
        const draftStopped = this.drafts.dispose(); // synchronously stops new writes
        this.io.dispose();
        this.script.dispose();
        await draftStopped;
        await editorCache.deleteFiles(this.state.get().id);
        // Drain the model's DisposableStore after existing teardown.
        await super.dispose();
    }

    // =========================================================================
    // Flat API delegates — preserve external API
    // =========================================================================

    // IO delegates
    saveFile = (saveAs?: boolean, onProblem?: SaveProblemMode) => this.io.saveFile(saveAs, onProblem);
    renameFile = (newName: string) => this.io.renameFile(newName);

    /** Prompt for a new file name, then rename. Moved off the page tab so the
     *  text-file context menu can be contributed by the host (`onGetMenuItems`). */
    promptRename = async (): Promise<void> => {
        const inputResult = await ui.input(t("editors.enterNewFileName"), {
            title: t("editors.renameFile"),
            value: this.state.get().title,
            buttons: [DialogButton.rename, DialogButton.cancel],
            selectAll: true,
        }, this.page);
        if (inputResult?.button === DialogButton.rename && inputResult.value) {
            await this.renameFile(inputResult.value);
        }
    };

    /** Context-menu items for any editor whose content host is this text-file
     *  model. The single home of the text-file
     *  menu — Save / Save As / Rename / file-path items / encryption group. */
    onGetMenuItems = (): MenuItem[] => textFileMenuItems(this);

    // Encryption delegates
    encrypt = (password: string) => this.encryption.encrypt(password);
    encryptWithCurrentPassword = () => this.encryption.encryptWithCurrentPassword();
    decrypt = (password: string) => this.encryption.decrypt(password);
    showEncryptionDialog = (message?: string) => this.encryption.showEncryptionDialog(message);
    makeUnencrypted = () => this.encryption.makeUnencrypted();

    // Actions delegates
    openSearchInNavPanel = () => this.actions.openSearchInNavPanel();
    confirmRelease = async (_closing?: boolean): Promise<boolean> => {
        return this.actions.confirmRelease();
    };
}

export function newTextFileModel(filePath?: string): TextFileModel {
    const editor = editorRegistry.resolveId(filePath) as EditorView | undefined;
    const state = {
        ...getDefaultTextFileEditorModelState(),
        ...(filePath ? { filePath } : {}),
        editor,
    };

    return new TextFileModel(new TComponentState(state));
}

export function newTextFileModelFromState(
    state: Partial<IEditorState>,
): TextFileModel {
    const initialState: TextFileEditorModelState = {
        ...getDefaultTextFileEditorModelState(),
        ...state,
    };
    return new TextFileModel(new TComponentState(initialState));
}
