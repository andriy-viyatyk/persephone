import { TModel } from "../../../core/state/model";
import { TComponentState } from "../../../core/state/state";
import { editorCache } from "../../../api/editor-cache";
import { parseObject } from "../../../core/utils/parse-utils";
import { LatestRequest } from "../../../core/utils/latest-request";
import { fpBasename, fpJoin } from "../../../core/utils/file-path";
import { debounce, errMessage } from "../../../../shared/utils";
import { t } from "../../../../shared/i18n/t";
import { fs } from "../../../api/fs";
import { libraryService } from "../../../api/library-service";
import { settings } from "../../../api/settings/settings";
import { ui } from "../../../api/ui";
import { DialogButton, dialogButton } from "../../../api/dialogs/dialog-buttons";
import { showInputDialog } from "../../../api/dialogs/InputDialog";
import type { DialogRaiser } from "../../../api/dialogs/agent-visibility";

export interface ScriptPanelState {
    content: string;
    open: boolean;
    height: number;
    hasSelection: boolean;
    selectedScript: string | null;
    dirty: boolean;
    /** The text last read from or written to `selectedScript`. */
    fileContent: string | null;
}

/** How `openInTab` opens a page; the implementation needs `api/pages`, which this module cannot import. */
export interface ScriptTabOpeners {
    openPath(filePath: string, libraryRoot: string): Promise<void>;
    openLibraryRoot(libraryRoot: string): void;
}

export const defaultScriptPanelState: ScriptPanelState = {
    content: "return page.content",
    open: false,
    height: 160,
    hasSelection: false,
    selectedScript: null,
    dirty: false,
    fileContent: null,
};

export class ScriptPanelModel extends TModel<ScriptPanelState> {
    id: string | undefined;
    name = "script";
    private restoring = false;
    /** The state changed since it was last written. */
    private unsaved = false;
    private selectionReader: (() => string) | undefined;
    private readonly reloads = new LatestRequest();
    private readonly selections = new LatestRequest();
    private saving: Promise<void> | undefined;
    private disposed = false;

    /** `raiser` names the page of the document this panel belongs to, for its questions. */
    constructor(private readonly raiser: () => DialogRaiser = () => undefined) {
        super(new TComponentState(defaultScriptPanelState));
        this.own(this.state.subscribe(() => {
            if (this.restoring) return;
            this.unsaved = true;
            this.saveStateDebounced();
        }));
        this.own(libraryService.state.subscribe(() => { void this.reload(); }));
        this.own(() => {
            this.disposed = true;
            this.reloads.cancel();
            this.selections.cancel();
        });
    }

    restore = async (id: string): Promise<void> => {
        this.id = id;
        const data = await editorCache.getFile(id, this.name);
        const restored = parseObject(data) as Partial<ScriptPanelState> | undefined;
        const merged = { ...defaultScriptPanelState, ...restored };
        if (!merged.selectedScript) merged.dirty = true;
        this.restoring = true;
        this.state.set(merged);
        this.restoring = false;
        if (merged.selectedScript) {
            libraryService.ensureInitialized();
            // Not awaited: the page restore must not wait for a library file.
            void this.reload();
        }
    };

    /** Read the selected script again, unless the panel holds edits of its own. */
    private reload(): Promise<void> {
        const path = this.state.get().selectedScript;
        if (!path || this.hasEdits()) return Promise.resolve();
        return this.reloads.run(
            async () => (await fs.exists(path)) ? fs.read(path, "utf-8") : undefined,
            (text) => {
                if (this.state.get().selectedScript !== path || this.hasEdits()) return;
                const { content, fileContent, dirty } = this.state.get();
                if (text === undefined) {
                    // Deleted or renamed: keep the text, so that Save can create the file again.
                    if (!dirty) this.state.update((state) => { state.dirty = true; });
                    return;
                }
                if (text === content && text === fileContent && !dirty) return;
                this.takeFileText(text);
            },
            () => { /* There but unreadable: change nothing. */ },
        );
    }

    private hasEdits(): boolean {
        const { dirty, content, fileContent } = this.state.get();
        return dirty && content !== fileContent;
    }

    private takeFileText(text: string): void {
        this.state.update((state) => {
            state.content = text;
            state.fileContent = text;
            state.dirty = false;
        });
    }

    /** Take a library script into the panel; `null` turns the text into the ad-hoc script. */
    selectScript = async (filePath: string | null): Promise<void> => {
        if (filePath === null) {
            this.selections.cancel();
            this.state.update((state) => {
                state.selectedScript = null;
                state.fileContent = null;
                state.dirty = true;
            });
            return;
        }
        libraryService.ensureInitialized();
        await this.selections.run(
            () => fs.read(filePath, "utf-8"),
            (text) => {
                this.reloads.cancel();
                this.state.update((state) => {
                    state.content = text;
                    state.fileContent = text;
                    state.selectedScript = filePath;
                    state.dirty = false;
                });
            },
            () => { /* Keep the current script when a library entry cannot be read. */ },
        );
    };

    /** Save to the library. A file that changed since the panel read it is asked about, or refused with `"throw"`. */
    save = (language: string | undefined, onProblem: "ask" | "throw" = "ask"): Promise<void> => {
        if (this.saving) {
            // The running save may wait for the user, who can cancel it: a script must not take that for its own save.
            if (onProblem === "throw") {
                return Promise.reject(new Error("Not saved: another save of this script is running, perhaps with an open dialog."));
            }
            return this.saving.catch((): void => undefined); // its caller gets the refusal
        }
        this.saving = this.performSave(language, onProblem).finally(() => { this.saving = undefined; });
        return this.saving;
    };

    private async performSave(language: string | undefined, onProblem: "ask" | "throw"): Promise<void> {
        let libraryPath = settings.get("script-library.path");
        if (!libraryPath) {
            const { showLibrarySetupDialog } = await import("../../../api/dialogs/LibrarySetupDialog");
            const result = await showLibrarySetupDialog();
            if (!result) return;
            libraryPath = result;
        }

        const target = this.state.get().selectedScript;
        if (target) {
            if (await this.mayOverwrite(target, onProblem)) await this.write(target);
            return;
        }

        const scriptLanguage = language || "all";
        const options = scriptLanguage !== "all" ? [scriptLanguage, "all"] : ["all"];
        const result = await showInputDialog({
            title: t("editors.saveScriptToLibrary"),
            message: t("editors.scriptName"),
            value: "",
            options,
            selectedOption: options[0],
            buttons: [dialogButton(DialogButton.save), dialogButton(DialogButton.cancel)],
            selectAll: true,
        }, this.raiser());
        if (!result || result.button !== DialogButton.save || !result.value.trim()) return;

        const scriptName = result.value.trim();
        const folder = result.selectedOption || options[0];
        const scriptPanelDir = fpJoin(libraryPath, "script-panel", folder);
        const filePath = fpJoin(scriptPanelDir, `${scriptName}.ts`);

        if (await fs.exists(filePath)) {
            const { showConfirmationDialog } = await import("../../../api/dialogs/ConfirmationDialog");
            const confirmResult = await showConfirmationDialog({
                message: t("editors.scriptAlreadyExists", { scriptName, folder }),
                buttons: [dialogButton(DialogButton.overwrite), dialogButton(DialogButton.cancel)],
            }, this.raiser());
            if (confirmResult !== "Overwrite") return;
        }

        // Another script was selected meanwhile: its text does not belong under this name.
        if (this.state.get().selectedScript !== null) return;
        await this.write(filePath, scriptPanelDir);
    }

    /** True when writing `target` replaces no text that the panel has not read, or the user chose to replace it. */
    private async mayOverwrite(target: string, onProblem: "ask" | "throw"): Promise<boolean> {
        let accepted: string | undefined;
        for (;;) {
            let disk: string | undefined;
            try {
                disk = (await fs.exists(target)) ? await fs.read(target, "utf-8") : undefined;
            } catch (error) {
                this.notifySaveFailure(error);
                return false;
            }
            const { content, fileContent, selectedScript } = this.state.get();
            if (this.disposed || selectedScript !== target) return false;
            if (disk === undefined || disk === content || disk === fileContent || disk === accepted) return true;
            if (onProblem === "throw") {
                throw new Error(`Not saved: "${target}" changed on disk after the script panel read it. Nothing was written. `
                    + `To take the file's text, call selectScript(${JSON.stringify(target)}). `
                    + "To keep the panel's text, ask the user to press Save in the script panel and choose.");
            }
            const { askSourceChanged } = await import("../../content-host/save-questions");
            const choice = await askSourceChanged(fpBasename(target),
                fileContent === null ? "editors.sourceDiffersMessage" : "editors.sourceChangedMessage",
                false, this.raiser());
            if (this.disposed || this.state.get().selectedScript !== target) return false;
            if (choice === "reload") {
                this.takeFileText(disk);
                return false;
            }
            if (choice !== "overwrite") return false;
            // Read once more before the write: the file may have changed while the question was open.
            accepted = disk;
        }
    }

    /** Write the panel's text. `newFolder` is given for a script that has no file yet. */
    private async write(filePath: string, newFolder?: string): Promise<void> {
        const previous = this.state.get().selectedScript;
        const text = this.state.get().content;
        try {
            if (newFolder) await fs.mkdir(newFolder);
            await fs.write(filePath, text, "utf-8");
        } catch (error) {
            this.notifySaveFailure(error);
            return;
        }
        if (this.disposed || this.state.get().selectedScript !== previous) return;
        this.reloads.cancel(); // a read from before this write is out of date
        this.state.update((state) => {
            state.selectedScript = filePath;
            state.fileContent = text;
            state.dirty = state.content !== text;
        });
    }

    private notifySaveFailure(error: unknown): void {
        ui.notify(t("editors.failedToSaveScript", { error: errMessage(error) }), "error", undefined, this.raiser());
    }

    openInTab = async (openers: ScriptTabOpeners): Promise<void> => {
        const { selectedScript } = this.state.get();
        const libraryPath = settings.get("script-library.path");
        const scriptPanelDir = libraryPath ? fpJoin(libraryPath, "script-panel") : "";
        if (selectedScript && await fs.exists(selectedScript)) {
            await openers.openPath(selectedScript, scriptPanelDir);
        } else if (scriptPanelDir) {
            openers.openLibraryRoot(scriptPanelDir);
        }
    };

    private saveState = async (): Promise<void> => {
        if (!this.unsaved || !this.id) return;
        this.unsaved = false;
        try {
            await editorCache.saveFile(this.id, JSON.stringify(this.state.get()), this.name);
        } catch (error) {
            this.unsaved = true;
            throw error;
        }
    };

    get pending(): boolean { return this.unsaved && !!this.id; }

    /** Write a change that still waits for its pause. */
    flush = (): Promise<void> => this.saveState();

    private saveStateDebounced = debounce(this.saveState, 300);

    changeContent = (content: string): void => {
        this.state.update((state) => {
            state.content = content;
            state.dirty = true;
        });
    };

    toggleOpen = (): void => {
        this.state.update((state) => { state.open = !state.open; });
    };

    setHeight = (height: number): void => {
        this.state.update((state) => { state.height = height; });
    };

    setHasSelection = (hasSelection: boolean): void => {
        if (this.state.get().hasSelection === hasSelection) return;
        this.state.update((state) => { state.hasSelection = hasSelection; });
    };

    handleEditorChange = (content: string): void => {
        this.changeContent(content);
    };

    setSelectionReader = (reader: (() => string) | undefined): void => {
        this.selectionReader = reader;
    };

    clearSelectionReader = (reader: (() => string) | undefined): void => {
        if (this.selectionReader === reader) this.selectionReader = undefined;
    };

    getSelectedText = (): string => this.selectionReader?.() ?? "";
}
