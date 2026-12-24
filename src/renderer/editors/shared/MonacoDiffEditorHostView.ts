import * as monaco from "monaco-editor";
import { MONACO_THEME_NAME } from "../../api/setup/configure-monaco";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { findChangedSpan } from "./MonacoEditorHostView";
import "./MonacoDiffEditorHostView.css";

export interface MonacoDiffEditorHostProps {
    initialOriginal?: string;
    initialModified?: string;
    language?: string;
    options?: monaco.editor.IStandaloneDiffEditorConstructionOptions;
    onMount?: (host: MonacoDiffEditorHostView) => void;
}

function createHostRoot(): HTMLDivElement {
    const root = document.createElement("div");
    root.className = "monaco-host-root";
    root.dataset.type = "monaco-host";
    return root;
}

/** `text` as a model holds it: one line ending, picked as Monaco picks it for a new model. */
function asModelText(text: string, fallbackEol: string): { value: string; eol: string } {
    const breaks = text.match(/\r\n|\r|\n/g);
    const eol = !breaks ? fallbackEol
        : breaks.filter((lineBreak) => lineBreak !== "\n").length > breaks.length / 2 ? "\r\n" : "\n";
    return { value: text.replace(/\r\n|\r|\n/g, eol), eol };
}

export class MonacoDiffEditorHostView extends VanillaView<MonacoDiffEditorHostProps> {
    public editor: monaco.editor.IStandaloneDiffEditor | undefined;

    private modifiedContentSubscription: monaco.IDisposable | undefined;
    private ownedOriginal: monaco.editor.ITextModel | undefined;
    private ownedModified: monaco.editor.ITextModel | undefined;
    private currentLanguage: string | undefined;
    private suppressOnChange = false;
    private hostDisposed = false;

    public constructor(props: MonacoDiffEditorHostProps = {}) {
        super(props, createHostRoot());
    }

    protected onMount(): void {
        this.editor = monaco.editor.createDiffEditor(this.root, {
            automaticLayout: true,
            ...this.props.options,
        });
        if (this.props.initialOriginal !== undefined || this.props.initialModified !== undefined) {
            const language = this.props.language ?? "plaintext";
            const original = monaco.editor.createModel(this.props.initialOriginal ?? "", language);
            const modified = monaco.editor.createModel(this.props.initialModified ?? "", language);
            this.editor.setModel({ original, modified });
            this.ownedOriginal = original;
            this.ownedModified = modified;
            this.currentLanguage = language;
        }
        // setTheme is global and redundant-but-harmless: this is the only theme name the app defines.
        monaco.editor.setTheme(MONACO_THEME_NAME);
        this.props.onMount?.(this);
    }

    protected onUpdate(props: MonacoDiffEditorHostProps): void {
        const editor = this.assertReady();
        editor.updateOptions(props.options ?? {});
    }

    /** Sync both sides from the documents. An editable right side keeps its undo history and takes the text's
     *  line ending. `replaceModified` sets the right side without an undo entry (another document version). */
    public setDiffValues(original: string, modified: string, replaceModified = false): void {
        const editor = this.assertReady();
        const originalModel = this.ownedOriginal;
        const modifiedModel = this.ownedModified;
        if (!originalModel || !modifiedModel) return;

        this.withoutChangeEvents(() => {
            // Edits in place: `setValue` scrolls to the top, and the scroll of one side moves the other.
            const nextOriginal = asModelText(original, originalModel.getEOL());
            if (originalModel.getValue() !== nextOriginal.value) this.applyText(originalModel, nextOriginal);
            const next = asModelText(modified, modifiedModel.getEOL());
            const modifiedEditor = editor.getModifiedEditor();
            const same = modifiedModel.getValue() === next.value;
            if (replaceModified) {
                // Also for the same text: `setValue` drops the undo history, whose offsets would not fit the
                // text that a later refresh of this revision applies in place.
                const view = same ? modifiedEditor.saveViewState() : null;
                modifiedEditor.setValue(modified);
                if (view) modifiedEditor.restoreViewState(view);
                return;
            }
            if (same) return;
            if (modifiedEditor.getOption(monaco.editor.EditorOption.readOnly)) {
                const view = modifiedEditor.saveViewState();
                this.applyText(modifiedModel, next);
                modifiedEditor.restoreViewState(view);
                return;
            }
            // What the user typed before the sync stays an undo step of its own.
            modifiedEditor.pushUndoStop();
            if (modifiedModel.getEOL() !== next.eol) {
                modifiedModel.pushEOL(next.eol === "\r\n"
                    ? monaco.editor.EndOfLineSequence.CRLF
                    : monaco.editor.EndOfLineSequence.LF);
            }
            const current = modifiedModel.getValue();
            if (current !== next.value) {
                const span = findChangedSpan(current, next.value);
                modifiedEditor.executeEdits("external-sync", [{
                    range: monaco.Range.fromPositions(
                        modifiedModel.getPositionAt(span.start),
                        modifiedModel.getPositionAt(span.currentEnd),
                    ),
                    text: next.value.slice(span.start, span.nextEnd),
                    forceMoveMarkers: true,
                }]);
            }
            modifiedEditor.pushUndoStop();
        });
    }

    /** Change a model to `next` by its differing span only, so cursors and scroll stay. No undo entry. */
    private applyText(model: monaco.editor.ITextModel, next: { value: string; eol: string }): void {
        if (model.getEOL() !== next.eol) {
            model.setEOL(next.eol === "\r\n"
                ? monaco.editor.EndOfLineSequence.CRLF
                : monaco.editor.EndOfLineSequence.LF);
        }
        const current = model.getValue();
        if (current === next.value) return;
        const span = findChangedSpan(current, next.value);
        model.applyEdits([{
            range: monaco.Range.fromPositions(model.getPositionAt(span.start), model.getPositionAt(span.currentEnd)),
            text: next.value.slice(span.start, span.nextEnd),
        }]);
    }

    /** Another document (or another kind of it): both sides are replaced, with no undo back. */
    public resetDiffValues(original: string, modified: string): void {
        this.assertReady();
        this.withoutChangeEvents(() => {
            this.ownedOriginal?.setValue(original);
            this.ownedModified?.setValue(modified);
        });
    }

    public setLanguage(language?: string): void {
        this.assertReady();
        const nextLanguage = language ?? "plaintext";
        if (nextLanguage === this.currentLanguage) return;
        if (this.ownedOriginal) monaco.editor.setModelLanguage(this.ownedOriginal, nextLanguage);
        if (this.ownedModified) monaco.editor.setModelLanguage(this.ownedModified, nextLanguage);
        this.currentLanguage = nextLanguage;
    }

    public getEditor(): monaco.editor.IStandaloneDiffEditor {
        return this.assertReady();
    }

    public listenToModifiedContent(listener: () => void): void {
        const editor = this.assertReady();
        this.modifiedContentSubscription?.dispose();
        this.modifiedContentSubscription = editor.getModifiedEditor().onDidChangeModelContent(() => {
            if (this.suppressOnChange) return;
            listener();
        });
    }

    protected onDispose(): void {
        if (this.hostDisposed) return;
        this.hostDisposed = true;

        this.modifiedContentSubscription?.dispose();
        this.modifiedContentSubscription = undefined;

        const editor = this.editor;
        const models = [this.ownedOriginal, this.ownedModified];
        if (editor) {
            editor.setModel(null);
            editor.dispose();
        }
        this.editor = undefined;
        this.ownedOriginal = undefined;
        this.ownedModified = undefined;
        // Wait until the editor's setModel(null)/editor teardown boundary has finished before
        // disposing detached text models; this callback no longer touches the view.
        setTimeout(() => {
            models.forEach((model) => model?.dispose());
        }, 0);
    }

    private withoutChangeEvents(write: () => void): void {
        const previous = this.suppressOnChange;
        this.suppressOnChange = true;
        try {
            write();
        } finally {
            this.suppressOnChange = previous;
        }
    }

    private assertReady(): monaco.editor.IStandaloneDiffEditor {
        if (this.hostDisposed || !this.editor) {
            throw new Error("MonacoDiffEditorHostView is not mounted.");
        }
        return this.editor;
    }
}
