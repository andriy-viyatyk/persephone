import { EditorFacadeBase } from "./EditorFacadeBase";
import type { MonacoEditor } from "../../editors/monaco/MonacoEditor";
import type { TextFileModel } from "../../editors/content-host/TextFileModel";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { TEXT_NAVIGATION_TRAIT, TEXT_SELECTION_TRAIT } from "../../editors/base/editor-traits";
import { runPageScript } from "../run-page-script";
import type { IAiCallContext } from "../ai-vision/root";
import { scriptRunOrigin } from "../script-origin";
import { getAvailableScripts, openScriptInTab, saveScriptToLibrary, selectScript } from "../script-library-actions";
import type { ScriptDropdownEntry } from "../script-library-actions";
import { pages } from "../../api/pages";

const TEXT_ELEMENTS = [
    { name: "text-compare-left", purpose: "Compare with the left grouped page.", where: "left side of the text toolbar, when comparison is available" },
    { name: "text-run-script", purpose: "Run the script.", where: "left side of the text toolbar, after Compare, for script languages" },
    { name: "text-run-all-script", purpose: "Run all script text.", where: "left side of the text toolbar, after Run, when text is selected" },
    { name: "text-show-resources", purpose: "Show HTML resources.", where: "right side of the text toolbar, for HTML language" },
    { name: "text-word-wrap-toggle", purpose: "Toggle word wrap.", where: "right side of the text toolbar" },
    { name: "text-toggle-script", purpose: "Toggle the script panel.", where: "right side of the text footer, when a related script exists" },
    { name: "script-panel-splitter", purpose: "Resize the script panel.", where: "between the editor and the open script panel" },
    { name: "script-run", purpose: "Run the related script.", where: "top-left of the open script panel" },
    { name: "script-run-all", purpose: "Run all related-script text.", where: "top-left of the open script panel, when script text is selected" },
    { name: "script-select", purpose: "Choose a script.", where: "top of the open script panel" },
    { name: "script-save", purpose: "Save to the library.", where: "top of the open script panel, after Script selection" },
    { name: "script-open-tab", purpose: "Open the script in a tab.", where: "top of the open script panel, after Save" },
    { name: "script-close", purpose: "Close the script panel.", where: "top-right of the open script panel" },
] as const;

const TEXT_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "editorMounted", kind: "property", summary: "Always true; commands queue until the editor mounts." },
    { name: "wordWrap", kind: "property", summary: "Whether word wrap is on." },
    { name: "getSelectedText", kind: "method", signature: "getSelectedText(): string", summary: "Selected text, or \"\"." },
    { name: "revealLine", kind: "method", signature: "revealLine(lineNumber)", summary: "Scroll a line to the center." },
    { name: "setHighlightText", kind: "method", signature: "setHighlightText(text?)", summary: "Highlight all occurrences of text." },
    { name: "getCursorPosition", kind: "method", signature: "getCursorPosition(): { lineNumber, column }", summary: "Cursor position; 1:1 before the editor mounts." },
    { name: "insertText", kind: "method", signature: "insertText(text)", summary: "Insert at the cursor.", caution: "edits the document" },
    { name: "replaceSelection", kind: "method", signature: "replaceSelection(text)", summary: "Replace the selection.", caution: "edits the document" },
    { name: "openFind", kind: "method", signature: "openFind()", summary: "Open Monaco's find widget (no curated element)." },
    { name: "openReplace", kind: "method", signature: "openReplace()", summary: "Open Monaco's find-and-replace widget." },
    { name: "toggleWordWrap", kind: "method", signature: "toggleWordWrap()", summary: "Toggle word wrap." },
    { name: "encrypted", kind: "property", summary: "Whether the content is encrypted." },
    { name: "decrypted", kind: "property", summary: "Whether the encrypted file is unlocked." },
    { name: "withEncryption", kind: "property", summary: "Whether the file has encryption state." },
    { name: "showEncryptionDialog", kind: "method", signature: "showEncryptionDialog(message?)", summary: "Ask the user for a password to encrypt, unlock or change it; you never see it. Writes nothing until saveFile.", caution: "waits for the user's password" },
    { name: "encryptWithCurrentPassword", kind: "method", signature: "encryptWithCurrentPassword()", summary: "Lock an unlocked document with the password in memory; writes nothing.", caution: "locks the document" },
    { name: "makeUnencrypted", kind: "method", signature: "makeUnencrypted()", summary: "Remove encryption from an unlocked document; the file changes only on save.", caution: "the next save writes plain text" },
    { name: "saveFile", kind: "method", signature: "saveFile(saveAs?): boolean", summary: "Save; saveAs opens the native Save As dialog. Throws without writing when the file changed on disk or its encoding cannot hold the text.", caution: "writes the user's file" },
    { name: "renameFile", kind: "method", signature: "renameFile(newName): boolean", summary: "Rename the file on disk.", caution: "renames the user's file" },
    { name: "promptRename", kind: "method", signature: "promptRename()", summary: "Open the Rename File dialog.", caution: "can rename the user's file" },
    { name: "openSearchInNavPanel", kind: "method", signature: "openSearchInNavPanel()", summary: "Open the page's navigation search panel." },
    { name: "runScript", kind: "method", signature: "runScript(all?)", summary: "Run the page script or its selection; output may go to the grouped page.", caution: "runs code" },
    { name: "runRelatedScript", kind: "method", signature: "runRelatedScript(all?)", summary: "Run the related script or its selection; errors may open Script Error.", caution: "runs code" },
    { name: "scriptPanelOpen", kind: "property", summary: "Whether the related script panel is open." },
    { name: "scriptHasSelection", kind: "property", summary: "Whether the related script has a selection." },
    { name: "scriptSelectedScript", kind: "property", summary: "Selected library script path; null for the ad-hoc script." },
    { name: "scriptDirty", kind: "property", summary: "Whether the related script has unsaved library changes." },
    { name: "scriptAvailableScripts", kind: "property", summary: "Library script paths for this language." },
    { name: "toggleScriptPanel", kind: "method", signature: "toggleScriptPanel()", summary: "Open or close the related script panel." },
    { name: "selectScript", kind: "method", signature: "selectScript(scriptPath?)", summary: "Select a library script; omit for the ad-hoc script.", caution: "replaces the panel's script" },
    { name: "saveScript", kind: "method", signature: "saveScript()", summary: "Save the related script to the library; may open setup, name or overwrite dialogs.", caution: "writes a library script" },
    { name: "openScriptInTab", kind: "method", signature: "openScriptInTab()", summary: "Open the related script, or an empty library page, in a new tab." },
    { name: "closeScriptPanel", kind: "method", signature: "closeScriptPanel()", summary: "Close the related script panel." },
];

const TEXT_EDITOR_HELP = `Most curated elements are conditional and report visible: false on an ordinary text page; that means absent.
No member accepts or returns a password: showEncryptionDialog's dialog has buttons and cancel only.
Without a text host, the encryption and script getters return undefined and file, encryption and script actions throw.`;

export class TextEditorFacade extends EditorFacadeBase<MonacoEditor> implements IAiVisible {
    constructor(private readonly editor: MonacoEditor, readonly id: string, readonly name: string, private readonly callContext?: IAiCallContext) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "TextEditor",
            summary: "Monaco text editor: selection, file, encryption and script actions.",
            members: TEXT_EDITOR_MEMBERS,
            identitySummaries: { id: "Current editor id.", name: "Editor display name." },
            identityIndex: 0,
            help: TEXT_EDITOR_HELP,
            elements: TEXT_ELEMENTS,
            summarize: () => ({ kind: "TextEditor", id: this.id, name: this.name, editorMounted: this.editorMounted }),
        });
    }

    /** True once the editor model exists. Queue-backed commands no longer
     *  require gating on this — the queue defers commands until mount. */
    get editorMounted(): boolean {
        return true;
    }

    // ── Fire-and-forget commands (sync — queued until view mounts) ──────

    revealLine(lineNumber: number): void {
        this.editor.traits.get(TEXT_NAVIGATION_TRAIT)?.revealLine(lineNumber);
    }

    setHighlightText(text?: string): void {
        this.editor.traits.get(TEXT_NAVIGATION_TRAIT)?.setHighlightText(text);
    }

    openFind(): void {
        this.editor.openFind();
    }

    openReplace(): void {
        this.editor.openReplace();
    }

    get wordWrap(): boolean {
        return this.editor.wordWrap;
    }

    toggleWordWrap(): void {
        this.editor.toggleWordWrap();
    }

    // ── View-context queries (async — queue.execute returns a Promise) ──

    async getSelectedText(): Promise<string> {
        return this.editor.traits.get(TEXT_SELECTION_TRAIT)?.getSelectedText() ?? Promise.resolve("");
    }

    async getCursorPosition(): Promise<{ lineNumber: number; column: number }> {
        return this.editor.getCursorPosition();
    }

    async insertText(text: string): Promise<void> {
        this.requireTextHost();
        await this.editor.insertText(text);
    }

    async replaceSelection(text: string): Promise<void> {
        this.requireTextHost();
        await this.editor.replaceSelection(text);
    }

    get encrypted(): boolean | undefined {
        return this.textHost?.encrypted;
    }

    get decrypted(): boolean | undefined {
        return this.textHost?.decrypted;
    }

    get withEncryption(): boolean | undefined {
        return this.textHost?.withEncryption;
    }

    showEncryptionDialog(message?: string): Promise<void> {
        return this.requireTextHost().showEncryptionDialog(message);
    }

    encryptWithCurrentPassword(): Promise<void> {
        return this.requireTextHost().encryptWithCurrentPassword();
    }

    makeUnencrypted(): Promise<void> {
        return this.requireTextHost().makeUnencrypted();
    }

    saveFile(saveAs?: boolean): Promise<boolean> {
        return this.requireTextHost().saveFile(saveAs, "throw");
    }

    renameFile(newName: string): Promise<boolean> {
        return this.requireTextHost().renameFile(newName);
    }

    promptRename(): Promise<void> {
        return this.requireTextHost().promptRename();
    }

    openSearchInNavPanel(): void {
        this.requireTextHost().openSearchInNavPanel();
    }

    runScript(all?: boolean): Promise<void> {
        this.requireTextHost();
        return runPageScript(this.editor, { all, source: "page", origin: scriptRunOrigin(this.callContext?.origin) });
    }

    runRelatedScript(all?: boolean): Promise<void> {
        const host = this.requireTextHost();
        return runPageScript(this.editor, {
            all,
            source: "panel",
            origin: scriptRunOrigin(this.callContext?.origin),
            getPanelSelection: () => host.script.getSelectedText(),
        });
    }

    get scriptPanelOpen(): boolean | undefined {
        return this.textHost?.script.state.get().open;
    }

    get scriptHasSelection(): boolean | undefined {
        return this.textHost?.script.state.get().hasSelection;
    }

    get scriptSelectedScript(): string | null | undefined {
        return this.textHost?.script.state.get().selectedScript;
    }

    get scriptDirty(): boolean | undefined {
        return this.textHost?.script.state.get().dirty;
    }

    get scriptAvailableScripts(): string[] | undefined {
        return this.textHost
            ? getAvailableScripts(this.textHost.state.get().language || "").map((script) => script.entry?.path ?? script.value)
            : undefined;
    }

    toggleScriptPanel(): void {
        this.requireTextHost().script.toggleOpen();
    }

    async selectScript(scriptPath?: string): Promise<void> {
        const host = this.requireTextHost();
        const availableScripts = getAvailableScripts(host.state.get().language || "");
        if (!scriptPath) {
            await selectScript(null, (update) => host.script.state.update(update));
            return;
        }

        const entry = availableScripts.find((script) => script.entry?.path === scriptPath);
        if (!entry) {
            throw new Error(`Text editor action unavailable: script path not found: ${scriptPath}`);
        }
        await selectScript(entry as ScriptDropdownEntry, (update) => host.script.state.update(update));
    }

    saveScript(): Promise<void> {
        const host = this.requireTextHost();
        return saveScriptToLibrary(host.script.state.get(), host.state.get().language, (update) => {
            host.script.state.update(update);
        });
    }

    openScriptInTab(): Promise<void> {
        const host = this.requireTextHost();
        return openScriptInTab(host.script.state.get(), {
            openPath: async (filePath, libraryRoot) => {
                const page = await pages.openPath(filePath);
                if (!page || !libraryRoot) return;
                const { attachExplorer } = await import("../../editors/explorer/page-explorer");
                await attachExplorer(page, { rootPath: libraryRoot });
                page.ensureSecondaryViewsModel();
            },
            openLibraryRoot: (libraryRoot) => pages.lifecycle.addEmptyPageWithNavPanel(libraryRoot),
        });
    }

    closeScriptPanel(): void {
        const host = this.requireTextHost();
        if (host.script.state.get().open) host.script.toggleOpen();
    }

    private get textHost(): TextFileModel | null {
        return this.editor.host;
    }

    private requireTextHost(): TextFileModel {
        const host = this.textHost;
        if (!host) throw new Error("Text editor action unavailable: no text host attached");
        return host;
    }
}
