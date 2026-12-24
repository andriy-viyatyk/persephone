const fs = require("fs");
import { debounce } from "../../../shared/utils";
import { TComponentState } from "../../core/state/state";
import { TextFileModel, getDefaultTextFileEditorModelState } from "../content-host/TextFileModel";
import { LinkEditor, defaultLinkEditorState } from "../link-editor";
import { LinkItem } from "../link-editor/linkTypes";
import { BrowserPanelHost } from "./BrowserPanelHost";
import { EditorId } from "../../../shared/editor-ids";
import { shell } from "../../api/shell";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";
import { DisposableStore } from "../../../shared/disposable-store";
import type { DialogRaiser } from "../../api/dialogs/agent-visibility";

export class BrowserBookmarks {
    readonly textFileHost: TextFileModel;
    readonly linkEditor: LinkEditor;
    /** IPageHost that hosts the Link editor's SecondaryViews panels in the
     *  browser empty page + bookmarks drawer. */
    readonly panelHost = new BrowserPanelHost();
    private saveDebounced = debounce(() => {
        // A reload may have arrived during the delay.
        if (this.textFileHost.state.get().modified) void this.textFileHost.saveFile(false, "notify");
    }, 300);
    private readonly subscriptions = new DisposableStore();

    constructor(filePath: string) {
        const state = {
            ...getDefaultTextFileEditorModelState(),
            filePath,
            language: "json",
            editor: EditorId.linkView,
        };
        this.textFileHost = new TextFileModel(new TComponentState(state));
        // TextFileModel creates sub-models (script, editor) we don't need,
        // but they are lightweight and won't cause issues.
        this.textFileHost.skipSave = true;
        // LinkEditor is constructed empty; the host adoption (in `init`)
        // wires up subscriptions and seeds HS1 settings.
        this.linkEditor = new LinkEditor(
            new TComponentState({
                ...defaultLinkEditorState,
                id: crypto.randomUUID(),
            }),
        );
    }

    /**
     * Initialize bookmarks: restore host, handle encryption, adopt host into LinkEditor.
     * @param options.silent When true, skip password dialog for encrypted files (return false instead).
     */
    async init(options?: { silent?: boolean; raiser?: DialogRaiser }): Promise<boolean> {
        await this.textFileHost.restore();
        // An unread file is not an empty collection: none is made, so nothing can be saved over it.
        const unread = this.textFileHost.loadError;
        if (unread) {
            if (!options?.silent) {
                ui.notify(t("editors.bookmarksUnreadable", { error: unread.message }), "warning", undefined, options?.raiser);
            }
            return false;
        }

        // If the bookmarks file is encrypted, prompt for password (unless silent)
        if (shell.encryption.isEncrypted(this.textFileHost.state.get().content || "")) {
            if (options?.silent) return false; // silent mode — don't prompt
            const password = await ui.password({ mode: "decrypt" }, options?.raiser);
            if (!password) return false; // user cancelled
            const ok = await this.textFileHost.decrypt(password);
            if (!ok) return false; // wrong password
        }

        // BR-IMPL2 — construct-then-adoptHost. Mirrors the editor factory's synchronous host path
        // pattern from Todo / Rest Client. LinkEditor adopts the
        // already-restored host (no re-read) and parses the initial content
        // inline via loadData.
        this.linkEditor.adoptHost(this.textFileHost);
        this.linkEditor.loadData(this.textFileHost.state.get().content ?? "");

        // Attach the Link editor to the browser panel host so its
        // Categories/Tags/Hostnames panels render via SecondaryViews on the
        // browser empty page + bookmarks drawer. setPage seeds the active panel
        // from the restored `expandedPanel` HS1 slot.
        this.panelHost.attach(this.linkEditor);

        // Auto-save to disk when modified by user. LinkEditor's
        // onDataChangedDebounced writes serialized state back to
        // host.changeContent which flips host.state.modified — that's the
        // trigger we watch here.
        // By content, so an edit made during a write, or after a refused save, is saved too.
        this.subscriptions.add(this.textFileHost.state.subscribe(
            (content) => {
                if (content !== undefined) this.saveDebounced();
            },
            (state) => state.modified ? state.content : undefined,
        ));
        return true;
    }

    async dispose(): Promise<void> {
        // An edit made just before closing is still waiting for the debounced save.
        this.textFileHost.flushPendingEdits();
        if (this.textFileHost.state.get().modified) await this.textFileHost.saveFile(false, "notify");
        // Detach the panel host first (clears linkEditor.page) so the editor's
        // teardown runs cleanly, then dispose the editor. LinkEditor.dispose
        // flushes its debounced save, tears down host subscriptions, and
        // disposes the TextFileModel host. Single-owner lifecycle — no
        // ref-counting needed.
        this.panelHost.dispose();
        await this.linkEditor.dispose();
        this.subscriptions.dispose();
    }

    /** Check if a URL exists in the bookmarks. */
    findByUrl(url: string): LinkItem | undefined {
        return this.linkEditor.state.get().data.links.find(
            (link) => link.href === url,
        );
    }
}

/** Create an empty .link.json file at the given path. */
export function createEmptyLinkFile(filePath: string): void {
    const emptyData = JSON.stringify({ links: [], state: {} }, null, 4);
    fs.writeFileSync(filePath, emptyData, "utf-8");
}
