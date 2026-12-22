import { t } from "../../../shared/i18n/t";
import * as monaco from "monaco-editor";

import type {
    MonacoEditor,
    MonacoQueueEvent,
    MonacoQueueRequest,
} from "./MonacoEditor";
import type {
    TextFileEditorModelState,
    TextFileModel,
} from "../content-host/TextFileModel";
import {
    MonacoEditorHostView,
    type MonacoEditorHostProps,
} from "../shared/MonacoEditorHostView";
import { api } from "../../../ipc/renderer/api";
import { isPageAutoFocusBlocked } from "../../api/dialogs/dialogs-state";
import { convertHtmlToMarkdown, readClipboardHtml } from "./paste-rich-text";
import { bindProjectPage, projectModelUri, type ProjectPageBinding } from "../shared/monaco-project-intellisense";
import { attachDiagnostics } from "../shared/monaco-project-diagnostics";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Panel/Panel.css";

interface HostSlice {
    content: string;
    language: string | undefined;
    encrypted: boolean | undefined;
    unlocked: boolean;
    filePath: string | undefined;
}

function selectHostSlice(state: TextFileEditorModelState): HostSlice {
    return {
        content: state.content,
        language: state.language,
        encrypted: state.encrypted,
        unlocked: state.password !== undefined,
        filePath: state.filePath,
    };
}

/** Locked, unlocked or plain: a change of kind replaces the whole model. */
function sliceKind(slice: HostSlice): string {
    return slice.unlocked ? "unlocked" : slice.encrypted ? "locked" : "plain";
}

function projectSliceKey(slice: HostSlice): string {
    return `${slice.language ?? ""}|${slice.filePath ?? ""}`;
}

/** Languages that hold prose, where Cyrillic and other non-Latin text is normal rather than a homoglyph trick. */
const PROSE_LANGUAGES = new Set(["plaintext", "markdown"]);

/**
 * Code-reading aids that get in the way of prose, so prose pages turn them off:
 * - Unicode highlighting frames characters that look like ASCII (Cyrillic "а", "с", "у", ...) and invisible ones
 *   such as non-breaking spaces, which boxes ordinary words in non-English text.
 * - Occurrence highlighting marks every copy of the word under the caret.
 * Every value is always set, so switching a page from prose to code turns them back on.
 */
function codeAidOptions(language: string | undefined): monaco.editor.IEditorOptions {
    const code = !PROSE_LANGUAGES.has(language ?? "plaintext");
    return {
        unicodeHighlight: { ambiguousCharacters: code, invisibleCharacters: code },
        occurrencesHighlight: code ? "singleFile" : "off",
    };
}

export class MonacoBodyView extends VanillaView<{ model: MonacoEditor }> {
    private model: MonacoEditor;
    private host: TextFileModel | null = null;
    private hostView: MonacoEditorHostView | undefined;
    private editor: monaco.editor.IStandaloneCodeEditor | undefined;
    private decorations: monaco.editor.IEditorDecorationsCollection | undefined;
    private hostCleanups: Array<() => void> = [];
    private revealCleanup: (() => void) | undefined;
    private translationAvailable = false;
    private translationAvailabilityKey: monaco.editor.IContextKey<boolean> | undefined;
    private onTranslateSelection: (() => void) | undefined;

    private projectBinding: ProjectPageBinding | undefined;
    private projectBindingUnsub: (() => void) | undefined;
    private projectKey = "";
    private shownKind = "";
    private projectActive = false;
    private readonly projectActiveListeners = new Set<(active: boolean) => void>();
    private diagnostics: { dispose(): void } | undefined;

    private hostSubscription: (() => void) | undefined;
    private modelSubscription: (() => void) | undefined;
    private queueSubscription: (() => void) | undefined;
    private requestSubscription: (() => void) | undefined;

    public constructor(props: { model: MonacoEditor }) {
        super(props, createPanelElement({
            name: "monaco-body",
            direction: "column",
            flex: true,
            position: "relative",
            overflow: "hidden",
        }));
        this.model = props.model;
    }

    protected onMount(): void {
        this.model = this.props.model;
        this.mountHostIfPresent();
        this.subscribeToCurrentModel();
        this.subscribeToCurrentHost();
        this.subscribeToCurrentQueue();
    }

    protected onUpdate(props: { model: MonacoEditor }): void {
        const nextHost = props.model.contentHost as TextFileModel | null;
        const modelChanged = props.model !== this.model;
        const hostChanged = nextHost !== this.host;

        if (modelChanged || hostChanged) {
            if (modelChanged) {
                this.releaseQueueSubscriptions();
                this.modelSubscription?.();
                this.modelSubscription = undefined;
            }
            this.releaseCurrentHost();
            this.model = props.model;
            this.mountHostIfPresent();
            if (modelChanged) this.subscribeToCurrentModel();
            this.subscribeToCurrentHost();
            if (modelChanged || !this.queueSubscription) this.subscribeToCurrentQueue();
            return;
        }

        if (this.host) this.syncHost(selectHostSlice(this.host.state.get()));
    }

    protected onDispose(): void {
        this.cancelRevealFollowUp();
        this.releaseQueueSubscriptions();
        this.modelSubscription?.();
        this.modelSubscription = undefined;
        this.releaseCurrentHost();
        this.decorations?.clear();
        this.decorations = undefined;
        this.editor = undefined;
        this.hostView = undefined;
        this.host = null;
    }

    public getEditor(): monaco.editor.IStandaloneCodeEditor | undefined {
        return this.editor;
    }

    public getProjectActive(): boolean {
        return this.projectActive;
    }

    public onProjectActiveChange(listener: (active: boolean) => void): () => void {
        this.projectActiveListeners.add(listener);
        return () => { this.projectActiveListeners.delete(listener); };
    }

    public setTranslationHandler(onTranslateSelection: () => void): void {
        this.onTranslateSelection = onTranslateSelection;
    }

    public setTranslationAvailability(available: boolean): void {
        this.translationAvailable = available;
        this.translationAvailabilityKey?.set(available);
    }

    private mountHostIfPresent(): void {
        const host = this.model.contentHost as TextFileModel | null;
        this.host = host;
        if (!host) return;

        const slice = selectHostSlice(host.state.get());
        const view = this.child(new MonacoEditorHostView({
            ...this.hostViewProps(slice),
        }));
        this.hostView = view;
        this.shownKind = sliceKind(slice);
        this.root.append(view.root);
        view.mount();

        this.projectKey = projectSliceKey(slice);
        const binding = bindProjectPage(
            view,
            { filePath: slice.filePath, language: slice.language },
            this.handleModelReplaced,
        );
        this.projectBinding = binding;
        this.projectBindingUnsub = binding.subscribe((active) => this.setProjectActive(active));
        this.setProjectActive(binding.active);
        this.refreshDiagnostics();
    }

    private setProjectActive(active: boolean): void {
        if (this.projectActive !== active) {
            this.projectActive = active;
            this.projectActiveListeners.forEach((listener) => listener(active));
        }
        this.refreshDiagnostics();
    }

    private readonly handleModelReplaced = (): void => {
        this.decorations?.clear();
        this.decorations = undefined;
        this.refreshDiagnostics();
    };

    /** Owns the per-page TypeScript error highlighter: on only while enabled and the page is project-active. */
    private refreshDiagnostics(): void {
        this.diagnostics?.dispose();
        this.diagnostics = undefined;
        if (this.isDisposed || !this.projectActive || !this.model.state.get().diagnostics) return;
        const editorModel = this.hostView?.isReady ? this.hostView.getEditor().getModel() : null;
        if (editorModel) this.diagnostics = attachDiagnostics(editorModel);
    }

    private subscribeToCurrentHost(): void {
        const host = this.host;
        const hostView = this.hostView;
        if (!host || !hostView) return;

        const model = this.model;
        const unsubscribe = host.state.subscribe(
            (slice: HostSlice) => {
                if (this.model !== model || this.host !== host || this.hostView !== hostView) return;
                this.syncHost(slice);
            },
            selectHostSlice,
        );
        const release = this.ownSubscription(() => {
            unsubscribe();
            if (this.hostSubscription === release) this.hostSubscription = undefined;
        });
        this.hostSubscription = release;
        this.syncHost(selectHostSlice(host.state.get()));
    }

    private subscribeToCurrentModel(): void {
        const model = this.model;
        const unsubscribe = model.state.subscribe<boolean>(
            () => {
                if (this.isDisposed) return;
                const host = this.host;
                const hostView = this.hostView;
                if (this.model !== model || !host || !hostView?.isReady) return;
                hostView.update(this.hostViewProps(selectHostSlice(host.state.get())));
            },
            (state) => state.wordWrap,
        );
        const unsubscribeDiagnostics = model.state.subscribe<boolean>(
            () => {
                if (this.isDisposed || this.model !== model) return;
                this.refreshDiagnostics();
            },
            (state) => state.diagnostics,
        );
        const release = this.ownSubscription(() => {
            unsubscribe();
            unsubscribeDiagnostics();
            if (this.modelSubscription === release) this.modelSubscription = undefined;
        });
        this.modelSubscription = release;
    }

    private syncHost(slice: HostSlice): void {
        const view = this.hostView;
        if (!view?.isReady) return;
        view.update(this.hostViewProps(slice));
        const kind = sliceKind(slice);
        if (kind === this.shownKind) view.setValue(slice.content);
        else view.resetValue(slice.content);
        this.shownKind = kind;
        const projectKey = projectSliceKey(slice);
        if (projectKey !== this.projectKey) {
            this.projectKey = projectKey;
            this.projectBinding?.update({ filePath: slice.filePath, language: slice.language });
        }
    }

    private hostViewProps(slice: HostSlice): MonacoEditorHostProps {
        return {
            initialValue: slice.content,
            language: slice.language,
            modelUri: projectModelUri(slice.filePath, slice.language),
            onMount: this.onHostMount,
            onChange: this.handleChange,
            options: {
                automaticLayout: true,
                readOnly: !!slice.encrypted,
                // OS file drops are handled app-wide (open as tab / import into trees);
                // don't let Monaco insert a dropped file into the editor text.
                dropIntoEditor: { enabled: false },
                wordWrap: this.model.wordWrap ? "on" : "off",
                wrappingIndent: "same",
                ...codeAidOptions(slice.language),
            },
        };
    }

    private subscribeToCurrentQueue(): void {
        if (!this.hostView?.isReady) return;

        const queue = this.model.queue;
        const unsubscribe = queue.subscribe(this.handleQueueEvent);
        const release = this.ownSubscription(() => {
            unsubscribe();
            if (this.queueSubscription === release) this.queueSubscription = undefined;
        });
        this.queueSubscription = release;

        const unregister = queue.register(this.handleQueueRequest);
        this.requestSubscription = unregister;
        this.own(() => {
            unregister();
            if (this.requestSubscription === unregister) this.requestSubscription = undefined;
        });
    }

    private releaseQueueSubscriptions(): void {
        this.queueSubscription?.();
        this.queueSubscription = undefined;
        this.requestSubscription?.();
        this.requestSubscription = undefined;
    }

    private releaseCurrentHost(): void {
        this.diagnostics?.dispose();
        this.diagnostics = undefined;
        this.projectBindingUnsub?.();
        this.projectBindingUnsub = undefined;
        this.projectBinding?.dispose();
        this.projectBinding = undefined;
        this.projectKey = "";
        if (this.projectActive) {
            this.projectActive = false;
            this.projectActiveListeners.forEach((listener) => listener(false));
        }
        this.hostSubscription?.();
        this.hostSubscription = undefined;
        this.releaseHostCleanups();
        this.decorations?.clear();
        this.decorations = undefined;

        const hostView = this.hostView;
        this.hostView = undefined;
        this.editor = undefined;
        this.host = null;
        if (hostView) this.releaseChild(hostView);
    }

    private releaseHostCleanups(): void {
        const cleanups = this.hostCleanups;
        this.hostCleanups = [];
        cleanups.forEach((cleanup) => cleanup());
    }

    private readonly onHostMount = (hostView: MonacoEditorHostView): void => {
        this.hostView = hostView;
        const ed = hostView.getEditor();
        this.editor = ed;
        this.hostCleanups = [
            this.registerHostCleanup(setupWheelZoom(ed)),
            this.registerHostCleanup(setupSelectionListener(ed, this.model)),
            this.registerHostCleanup(setupRichPaste(ed, this.host)),
            this.registerHostCleanup(setupWordWrapAction(ed, this.model)),
            this.registerHostCleanup(setupTranslateSelectionAction(ed, this.translationAvailable, () => this.onTranslateSelection?.(), (key) => { this.translationAvailabilityKey = key; })),
        ];
        // Mount-autofocus lets the user type right after opening/switching to
        // this page — but sidebar-driven navigation (Explorer click) must not
        // pull focus out of the sidebar.
        if (!isPageAutoFocusBlocked()) ed.focus();
    };

    private registerHostCleanup(cleanup: () => void): () => void {
        let active = true;
        const release = (): void => {
            if (!active) return;
            active = false;
            cleanup();
        };
        this.own(release);
        return release;
    }

    private readonly handleChange = (value: string): void => {
        if (!this.hostView?.isReady) return;
        this.host?.changeContent(value, true);
    };

    private readonly handleQueueEvent = (event: MonacoQueueEvent): void => {
        const editor = this.editor;
        if (!editor || !this.hostView?.isReady) return;
        switch (event.type) {
            case "revealLine":
                this.cancelRevealFollowUp();
                editor.revealLineInCenter(event.line);
                editor.setPosition({ lineNumber: event.line, column: 1 });
                editor.focus();
                this.scheduleRevealFollowUp(editor, event.line);
                break;
            case "highlightText":
                this.applyFindMatchDecorations(event.text);
                break;
            case "focus":
                editor.focus();
                break;
            case "openFind":
                editor.trigger("api", "actions.find", undefined);
                break;
            case "openReplace":
                editor.trigger("api", "editor.action.startFindReplaceAction", undefined);
                break;
        }
    };

    private scheduleRevealFollowUp(editor: monaco.editor.IStandaloneCodeEditor, line: number): void {
        const startedAt = performance.now();
        const subscriptions: { layout?: monaco.IDisposable; cursor?: monaco.IDisposable; timeout?: ReturnType<typeof setTimeout> } = {};
        let frameId = 0;
        let completed = false;
        const domNode = editor.getDomNode();
        const cancel = (): void => {
            if (completed) return;
            completed = true;
            subscriptions.layout?.dispose();
            subscriptions.cursor?.dispose();
            if (frameId) cancelAnimationFrame(frameId);
            if (subscriptions.timeout) clearTimeout(subscriptions.timeout);
            domNode?.removeEventListener("wheel", cancel);
            domNode?.removeEventListener("touchstart", cancel);
            this.revealCleanup = undefined;
        };
        const reveal = (): void => {
            if (completed) return;
            if (performance.now() - startedAt > 500 || this.editor !== editor || !this.hostView?.isReady) {
                cancel();
                return;
            }
            completed = true;
            subscriptions.layout?.dispose();
            subscriptions.cursor?.dispose();
            if (frameId) cancelAnimationFrame(frameId);
            if (subscriptions.timeout) clearTimeout(subscriptions.timeout);
            domNode?.removeEventListener("wheel", cancel);
            domNode?.removeEventListener("touchstart", cancel);
            editor.revealLineNearTop(line);
            const stickyHeight = domNode?.querySelector<HTMLElement>(".sticky-widget")?.getBoundingClientRect().height ?? 0;
            editor.setScrollTop(Math.max(0, editor.getTopForLineNumber(line) - stickyHeight));
            this.revealCleanup = undefined;
        };
        this.revealCleanup = cancel;
        subscriptions.layout = editor.onDidLayoutChange(reveal);
        frameId = requestAnimationFrame(() => {
            frameId = 0;
            if (!completed) reveal();
        });
        subscriptions.timeout = setTimeout(cancel, 500);
        domNode?.addEventListener("wheel", cancel, { once: true, passive: true });
        domNode?.addEventListener("touchstart", cancel, { once: true, passive: true });
        subscriptions.cursor = editor.onDidChangeCursorPosition((event) => {
            if (event.source !== "api") cancel();
        });
    }

    private cancelRevealFollowUp(): void {
        this.revealCleanup?.();
        this.revealCleanup = undefined;
    }

    private readonly handleQueueRequest = (request: MonacoQueueRequest): unknown => {
        const editor = this.editor;
        if (!editor || !this.hostView?.isReady) throw new Error("Monaco not mounted");
        switch (request.type) {
            case "getSelectedText": {
                const selection = editor.getSelection();
                if (!selection || selection.isEmpty()) return "";
                return editor.getModel()?.getValueInRange(selection) ?? "";
            }
            case "getCursorPosition": {
                const position = editor.getPosition();
                return position
                    ? { lineNumber: position.lineNumber, column: position.column }
                    : { lineNumber: 1, column: 1 };
            }
            case "insertText": {
                const selection = editor.getSelection();
                if (!selection) return undefined;
                editor.executeEdits("script", [{
                    range: new monaco.Range(
                        selection.startLineNumber,
                        selection.startColumn,
                        selection.startLineNumber,
                        selection.startColumn,
                    ),
                    text: request.text,
                    forceMoveMarkers: true,
                }]);
                return undefined;
            }
            case "replaceSelection": {
                const selection = editor.getSelection();
                if (!selection) return undefined;
                editor.executeEdits("script", [
                    { range: selection, text: request.text, forceMoveMarkers: true },
                ]);
                return undefined;
            }
        }
    };

    private applyFindMatchDecorations(text: string | undefined): void {
        const editor = this.editor;
        const model = editor?.getModel();
        if (!editor || !model) return;
        if (!text?.trim()) {
            this.decorations?.clear();
            return;
        }

        const matches = model.findMatches(text, false, false, false, null, false);
        const decorations: monaco.editor.IModelDeltaDecoration[] = matches.map((match) => ({
            range: match.range,
            options: { className: "findMatch" },
        }));
        if (this.decorations) this.decorations.set(decorations);
        else this.decorations = editor.createDecorationsCollection(decorations);
    }
}

function setupWheelZoom(ed: monaco.editor.IStandaloneCodeEditor): () => void {
    const dom = ed.getDomNode();
    if (!dom) return () => undefined;
    const handler = (event: WheelEvent) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        api.zoom(event.deltaY < 0 ? 0.5 : -0.5);
    };
    dom.addEventListener("wheel", handler, { passive: false, capture: true });
    return () => dom.removeEventListener("wheel", handler, { capture: true });
}

function setupSelectionListener(
    ed: monaco.editor.IStandaloneCodeEditor,
    model: MonacoEditor,
): () => void {
    const subscription = ed.onDidChangeCursorSelection(() => {
        const selection = ed.getSelection();
        const hasSelection = selection ? !selection.isEmpty() : false;
        if (model.state.get().hasSelection !== hasSelection) {
            model.state.update((state) => {
                state.hasSelection = hasSelection;
            });
        }
    });
    return () => subscription.dispose();
}

function setupRichPaste(
    ed: monaco.editor.IStandaloneCodeEditor,
    host: TextFileModel | null,
): () => void {
    if (!host) return () => undefined;
    const action = ed.addAction({
        id: "paste-as-rich",
        label: t("editors.pasteAsMarkdownHtml"),
        keybindings: [
            monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyV,
        ],
        run: async () => {
            const language = host.state.get().language;
            if (language !== "markdown" && language !== "html") return;
            const html = await readClipboardHtml();
            if (!html) return;
            const text = language === "html" ? html : await convertHtmlToMarkdown(html);
            const selection = ed.getSelection();
            if (selection) {
                ed.executeEdits("paste", [
                    { range: selection, text, forceMoveMarkers: true },
                ]);
            }
        },
    });
    return () => action.dispose();
}

function setupWordWrapAction(
    ed: monaco.editor.IStandaloneCodeEditor,
    model: MonacoEditor,
): () => void {
    const action = ed.addAction({
        id: "text.toggleWordWrap",
        label: t("editors.toggleWordWrap"),
        run: () => {
            model.toggleWordWrap();
        },
    });
    return () => action.dispose();
}

function setupTranslateSelectionAction(
    ed: monaco.editor.IStandaloneCodeEditor,
    available: boolean,
    run: () => void,
    onKey: (key: monaco.editor.IContextKey<boolean> | undefined) => void,
): () => void {
    const availability = ed.createContextKey("textTranslationProviderAvailable", available);
    onKey(availability);
    const action = ed.addAction({
        id: "text.translateSelection",
        label: t("translation.selectionAction"),
        precondition: "editorHasSelection && (editorLangId == plaintext || editorLangId == markdown) && textTranslationProviderAvailable",
        contextMenuGroupId: "2_translation",
        contextMenuOrder: 1,
        run,
    });
    return () => { action.dispose(); availability.reset(); onKey(undefined); };
}
