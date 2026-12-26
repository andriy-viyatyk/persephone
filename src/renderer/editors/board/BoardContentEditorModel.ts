import { EditorId } from "../../../shared/editor-ids";
import type { TComponentState } from "../../core/state/state";
import { EditorModel, type EditorRestoreOptions } from "../base/EditorModel";
import type { EditorDescriptor } from "../../../shared/persistence";
import { editorRegistry } from "../base/editorRegistry";
import { fpBasename } from "../../core/utils/file-path";
import { ui } from "../../api/ui";
import { pages } from "../../api/pages";
import { TextFileModel, newTextFileModel } from "../content-host/TextFileModel";
import { BoardEditorModel, type BoardEditorState } from "./BoardEditorModel";
import { boardEditorId } from "../../../shared/board/board-editor-id";
import type { BoardEditorId } from "../../../shared/editor-ids";
import { errMessage } from "../../../shared/utils";
import type { StoredLinkData } from "../../../shared/link-data";
import { DraftReadError } from "../../api/editor-draft-store";
import { ContentHostSlot } from "../base/content-host-slot";
import { BoardContentFrames, type BoardContentFrame, type BoardContentLink } from "./model/BoardContentFrames";
import { api } from "../../../ipc/renderer/api";
import { editorRaiser } from "../../api/dialogs/agent-visibility";

interface BoardContentListener {
    readonly handler: (content: string) => void;
    unsubscribe: (() => void) | undefined;
}

/**
 * Content-host board. A board that edits a file through Persephone's content host -
 * the same `TextFileModel` that backs Monaco / Grid. Persephone owns
 * the pipe, encoding, encryption, auto-save cache, and dirty state; the board works with
 * the content over the `persephone.host.*` bridge.
 */
export class BoardContentEditorModel extends BoardEditorModel {
    override readonly deferRestoreOnOpen = true;
    /** A real editor whose dirty state Persephone tracks (base board is `true`). */
    override skipSave = false;

    private readonly contentHostSlot: ContentHostSlot<BoardEditorState>;
    private readonly boardContentListeners = new Set<BoardContentListener>();
    private readonly contentFrames = new BoardContentFrames({
        read: () => {
            const host = this.contentHost;
            return !host || host.encrypted || host.loadError ? undefined : host.state.get().content ?? "";
        },
        write: (content) => this.contentHostSlot.write(content, true),
        warn: (message) => {
            const root = this.state.get().boardRoot;
            if (root) void api.appendBoardLog(root, "warn", message).catch(() => { });
        },
    });

    constructor(state: TComponentState<BoardEditorState>) {
        super(state);
        this.contentHostSlot = new ContentHostSlot(this, {
            displayName: () => "Board content",
            pullRemoteEdits: () => this.contentFrames.pull(),
            stampEditorId: { fixed: EditorId.boardView },
            createFallbackHost: () => newTextFileModel(this.currentFilePath() ?? ""),
            resolveTitle: ({ hostTitle, filePath, currentTitle }) =>
                hostTitle || (filePath ? fpBasename(filePath) : undefined) || currentTitle,
            onHostStateChanged: (host) => {
                const { filePath, title } = host.state.get();
                const nextTitle = title || (filePath ? fpBasename(filePath) : undefined) || this.state.get().title;
                if (this.state.get().title !== nextTitle) this.state.update((state) => { state.title = nextTitle; });
                this.contentFile.hostChanged(filePath);
            },
        });
    }

    /** A content-host board is always a custom file editor, while persistence remains board-view. */
    override get contentHost(): TextFileModel | null {
        return this.contentHostSlot.document;
    }

    /** The document's link, plus the sibling list this board page captured. */
    override get sourceLink(): StoredLinkData | undefined {
        const own = this.state.get().sourceLink;
        const document = this.contentHost?.state.get().sourceLink;
        if (!document) return own;
        return own?.sourceContext ? { ...document, sourceContext: own.sourceContext } : document;
    }

    /**
     * A content-host board keeps the virtual `board-editor:<root>` id so switching back to a
     * built-in editor recognizes the board boundary. Host persistence is stamped `board-view`.
     */
    override get editorId(): BoardEditorId | typeof EditorId.boardView {
        const root = this.state.get().boardRoot;
        return root ? boardEditorId(root) : EditorId.boardView;
    }

    override get editorKind() {
        return "content-host" as const;
    }

    /** Keep the switch list aligned with built-in editors accepting the live host. */
    override findCompatibleEditors(): string[] {
        const root = this.state.get().boardRoot;
        if (!root) return [];
        const host = this.contentHostSlot.host;
        const builtins = host
            ? editorRegistry.findEditorsAccepting(host)
            : [editorRegistry.resolveId(this.currentFilePath() ?? this.title) ?? EditorId.monaco];
        return builtins;
    }

    override switchFrom(oldEditor: EditorModel): void {
        this.contentHostSlot.transferFrom(oldEditor);
    }

    /** Public adoption entry point used by construction, transfer and restore. */
    adoptHost(host: TextFileModel): void {
        this.contentHostSlot.adopt(host);
        for (const listener of this.boardContentListeners) {
            listener.unsubscribe = this.contentHostSlot.subscribeContent(listener.handler);
        }
    }

    override setPage(page: Parameters<EditorModel["setPage"]>[0]): void {
        super.setPage(page);
        this.contentHostSlot.setPage(page);
    }

    override async restore(options?: EditorRestoreOptions): Promise<void> {
        await super.restore();
        try {
            await this.contentHostSlot.restore(options);
        } catch (err) {
            // An unreadable draft becomes the "restore failed" page with Retry.
            if (err instanceof DraftReadError) throw err;
            const message = errMessage(err, "Failed to restore board content.");
            ui.notify(message, "error", undefined, editorRaiser(this));
            this.state.update((state) => { state.contentHostError = message; });
        }
        this.contentHostSlot.stash(undefined);
    }

    override getRestoreData(): EditorDescriptor {
        const data = super.getRestoreData();
        data.host = this.contentHostSlot.descriptor();
        return data;
    }

    override applyRestoreData(
        data: Parameters<EditorModel<BoardEditorState>["applyRestoreData"]>[0],
    ): void {
        super.applyRestoreData(data);
        if (data.host) this.contentHostSlot.stash(data.host);
    }

    override get modified(): boolean {
        return this.contentHostSlot.modified;
    }

    override async saveState(): Promise<void> {
        await this.contentHostSlot.saveState();
    }

    override async confirmRelease(closing?: boolean): Promise<boolean> {
        return this.contentHostSlot.confirmRelease(closing);
    }

    override saveBoardContent(): void {
        // A page the user does not see gets a toast, not a dialog.
        const visible = !!this.page && pages.query.isPageVisible(this.page.id);
        void this.contentHost?.saveFile(false, visible ? "ask" : "notify");
    }

    override attachBoardFrame(frame: BoardContentFrame): BoardContentLink {
        const link = this.contentFrames.attach(frame);
        const unsubscribe = this.subscribeBoardContent((content) => link.push(content));
        return { write: link.write, push: link.push, detach: () => { unsubscribe(); link.detach(); } };
    }

    private subscribeBoardContent(handler: (content: string) => void): () => void {
        const listener: BoardContentListener = {
            handler,
            unsubscribe: this.contentHostSlot.subscribeContent(handler),
        };
        this.boardContentListeners.add(listener);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            this.boardContentListeners.delete(listener);
            listener.unsubscribe?.();
            listener.unsubscribe = undefined;
        };
    }

    override setBusy(_busy: boolean): void {
        console.warn(
            "[BoardContentEditorModel] setBoardBusy is not supported for content-host boards — ignoring.",
        );
    }

    override keepAliveOnNavigation(): boolean {
        return false;
    }

    override survivesNavigation(): boolean {
        return false;
    }

    override async dispose(): Promise<void> {
        await this.contentHostSlot.dispose();
        await super.dispose();
    }
}
