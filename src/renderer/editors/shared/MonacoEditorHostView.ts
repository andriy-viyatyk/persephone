import * as monaco from "monaco-editor";
import { MONACO_THEME_NAME } from "../../api/setup/configure-monaco";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "./MonacoEditorHostView.css";

export type MonacoModelOwnership = "owned" | "borrowed";

/** Models whose disposal is deferred by `setTimeout(0)`; a new model may reuse their URI in that window. */
const modelsPendingDisposal = new Set<monaco.editor.ITextModel>();

export interface MonacoEditorHostProps {
    initialValue?: string;
    language?: string;
    /** File URI for the initial model, used for project IntelliSense. Used only at mount. */
    modelUri?: monaco.Uri;
    options?: monaco.editor.IStandaloneEditorConstructionOptions;
    onMount?: (host: MonacoEditorHostView) => void;
    onChange?: (value: string) => void;
}

/**
 * The span that differs between two texts, after trimming the common prefix and suffix:
 * `current[start, currentEnd)` is replaced by `next[start, nextEnd)`. The boundaries never split
 * a CRLF pair or a surrogate pair, so they are valid model offsets.
 */
export function findChangedSpan(current: string, next: string): { start: number; currentEnd: number; nextEnd: number } {
    const shortest = Math.min(current.length, next.length);
    let start = 0;
    while (start < shortest && current.charCodeAt(start) === next.charCodeAt(start)) start++;
    if (start > 0 && isPairLead(current.charCodeAt(start - 1))) start--;

    let currentEnd = current.length;
    let nextEnd = next.length;
    while (currentEnd > start && nextEnd > start && current.charCodeAt(currentEnd - 1) === next.charCodeAt(nextEnd - 1)) {
        currentEnd--;
        nextEnd--;
    }
    // The character at the boundary is part of the common suffix; keep a pair's second half with its first.
    if (currentEnd < current.length && isPairTrail(current.charCodeAt(currentEnd))) {
        currentEnd++;
        nextEnd++;
    }
    return { start, currentEnd, nextEnd };
}

/** First half of a two-unit sequence: `\r` (of CRLF) or a high surrogate. */
function isPairLead(code: number): boolean {
    return code === 13 || (code >= 0xd800 && code <= 0xdbff);
}

/** Second half of a two-unit sequence: `\n` (of CRLF) or a low surrogate. */
function isPairTrail(code: number): boolean {
    return code === 10 || (code >= 0xdc00 && code <= 0xdfff);
}

function createHostRoot(): HTMLDivElement {
    const root = document.createElement("div");
    root.className = "monaco-editor-host-root";
    root.dataset.type = "monaco-host";
    return root;
}

export class MonacoEditorHostView extends VanillaView<MonacoEditorHostProps> {
    public editor: monaco.editor.IStandaloneCodeEditor | undefined;

    private readonly ownedModels = new Set<monaco.editor.ITextModel>();
    private readonly ownedSubscriptions = new Set<monaco.IDisposable>();
    private modelContentSubscription: monaco.IDisposable | undefined;
    private currentLanguage: string | undefined;
    private suppressOnChange = false;
    private hostDisposed = false;

    public constructor(props: MonacoEditorHostProps = {}) {
        super(props, createHostRoot());
    }

    protected onMount(): void {
        const language = this.props.language ?? "plaintext";
        const model = this.createOwnedModel(
            this.props.initialValue ?? "",
            language,
            this.props.modelUri,
        );
        this.currentLanguage = language;
        this.editor = monaco.editor.create(this.root, {
            model,
            automaticLayout: true,
            ...this.props.options,
        });
        this.listenToModelContent();
        monaco.editor.setTheme(MONACO_THEME_NAME);
        this.props.onMount?.(this);
    }

    protected onUpdate(props: MonacoEditorHostProps): void {
        const editor = this.assertReady();
        editor.updateOptions(props.options ?? {});

        const language = props.language ?? "plaintext";
        if (language !== this.currentLanguage) {
            this.currentLanguage = language;
            const model = editor.getModel();
            if (model) {
                monaco.editor.setModelLanguage(model, language);
            }
        }
    }

    public createModel(value: string, language?: string, uri?: monaco.Uri): monaco.editor.ITextModel {
        this.assertReady();
        return this.createOwnedModel(value, language, uri);
    }

    public setModel(
        model: monaco.editor.ITextModel | null,
        ownership: MonacoModelOwnership = "borrowed",
    ): void {
        const editor = this.assertReady();
        const currentModel = editor.getModel();

        if (currentModel === model) {
            if (model && ownership === "owned") {
                this.ownedModels.add(model);
            }
            return;
        }

        this.disposeModelContentSubscription();
        editor.setModel(null);
        this.releaseOwnedModel(currentModel);

        if (model && ownership === "owned") {
            this.ownedModels.add(model);
        }

        editor.setModel(model);
        if (model) this.listenToModelContent();
    }

    public setValue(value: string): void {
        const editor = this.assertReady();
        const model = editor.getModel();
        if (!model) return;
        const current = model.getValue();
        if (current === value) return;

        const previousSuppression = this.suppressOnChange;
        this.suppressOnChange = true;
        try {
            if (editor.getOption(monaco.editor.EditorOption.readOnly)) {
                editor.setValue(value);
            } else {
                // Replace only the span that differs. The edit stays undoable, and the undo stack
                // (which Monaco never caps) keeps the changed span instead of two full copies of
                // the text for every sync of a file that something else keeps rewriting.
                const span = findChangedSpan(current, value);
                editor.executeEdits("external-sync", [{
                    range: monaco.Range.fromPositions(
                        model.getPositionAt(span.start),
                        model.getPositionAt(span.currentEnd),
                    ),
                    text: value.slice(span.start, span.nextEnd),
                    forceMoveMarkers: true,
                }]);
                editor.pushUndoStop();
            }
        } finally {
            this.suppressOnChange = previousSuppression;
        }
    }

    /** Replace the whole text: no undo back to the old one, and line endings are read from the new text. */
    public resetValue(value: string): void {
        const editor = this.assertReady();
        const model = editor.getModel();
        if (!model || model.getValue() === value) return;
        const previousSuppression = this.suppressOnChange;
        this.suppressOnChange = true;
        try {
            editor.setValue(value);
        } finally {
            this.suppressOnChange = previousSuppression;
        }
    }

    public setLanguage(language: string | undefined): void {
        const editor = this.assertReady();
        const nextLanguage = language ?? "plaintext";
        if (nextLanguage === this.currentLanguage) return;

        this.currentLanguage = nextLanguage;
        const model = editor.getModel();
        if (model) monaco.editor.setModelLanguage(model, nextLanguage);
    }

    public getEditor(): monaco.editor.IStandaloneCodeEditor {
        return this.assertReady();
    }

    /** The current model's URI when it is file-backed (`file:` scheme). */
    public getFileModelUri(): monaco.Uri | undefined {
        const uri = this.editor?.getModel()?.uri;
        return uri?.scheme === "file" ? uri : undefined;
    }

    /**
     * Replace the current model with a copy at `uri` (or an in-memory one when undefined), keeping
     * text, selection, scroll and folding. Undo history cannot move between models and is reset.
     */
    public replaceModelUri(uri: monaco.Uri | undefined): void {
        const editor = this.assertReady();
        const old = editor.getModel();
        if (!old) return;
        const viewState = editor.saveViewState();
        const next = this.createOwnedModel(old.getValue(), old.getLanguageId(), uri);
        this.setModel(next, "owned");
        if (viewState) editor.restoreViewState(viewState);
    }

    /**
     * Whether `getEditor()` would succeed. For callers on a teardown path, where the host may
     * already be gone and a throw would abort the rest of someone's disposal.
     */
    public get isReady(): boolean {
        return !this.hostDisposed && !!this.editor;
    }

    protected onDispose(): void {
        if (this.hostDisposed) return;
        this.hostDisposed = true;

        for (const subscription of this.ownedSubscriptions) subscription.dispose();
        this.ownedSubscriptions.clear();
        this.modelContentSubscription = undefined;

        const editor = this.editor;
        const ownedModels = Array.from(this.ownedModels);
        this.ownedModels.clear();
        if (editor) {
            editor.setModel(null);
            editor.dispose();
        }
        this.editor = undefined;
        this.scheduleModelDisposal(ownedModels);
    }

    private createOwnedModel(
        value: string,
        language?: string,
        uri?: monaco.Uri,
    ): monaco.editor.ITextModel {
        let modelUri = uri;
        if (modelUri) {
            const existing = monaco.editor.getModel(modelUri);
            if (existing && modelsPendingDisposal.has(existing)) existing.dispose(); // same page remounting its host
            else if (existing) modelUri = undefined; // a live model owns this URI: degrade to in-memory
        }
        const model = monaco.editor.createModel(value, language, modelUri);
        this.ownedModels.add(model);
        return model;
    }

    private listenToModelContent(): void {
        const editor = this.assertReady();
        this.disposeModelContentSubscription();
        const subscription = editor.onDidChangeModelContent(() => {
            if (this.suppressOnChange) return;
            this.props.onChange?.(editor.getValue());
        });
        this.modelContentSubscription = subscription;
        this.ownedSubscriptions.add(subscription);
    }

    private disposeModelContentSubscription(): void {
        this.modelContentSubscription?.dispose();
        if (this.modelContentSubscription) {
            this.ownedSubscriptions.delete(this.modelContentSubscription);
        }
        this.modelContentSubscription = undefined;
    }

    private releaseOwnedModel(model: monaco.editor.ITextModel | null): void {
        if (!model || !this.ownedModels.delete(model)) return;
        this.scheduleModelDisposal([model]);
    }

    private scheduleModelDisposal(models: readonly monaco.editor.ITextModel[]): void {
        // Wait until the editor's setModel(null)/editor teardown boundary has finished before
        // disposing detached text models; this callback no longer touches the view.
        models.forEach((model) => modelsPendingDisposal.add(model));
        setTimeout(() => {
            models.forEach((model) => {
                modelsPendingDisposal.delete(model);
                model.dispose();
            });
        }, 0);
    }

    private assertReady(): monaco.editor.IStandaloneCodeEditor {
        if (this.hostDisposed || !this.editor) {
            throw new Error("MonacoEditorHostView is not mounted.");
        }
        return this.editor;
    }
}
