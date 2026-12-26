// The one CodeMirror wrapper of the board: the request body, the header JSON view and the response.
import * as CodeMirror from "../../lib/codemirror.js";

const theme = CodeMirror.EditorView.theme({
    "&": { height: "100%", color: "var(--p-text, #d4d4d4)", backgroundColor: "var(--p-bg, #1e1e1e)" },
    ".cm-content": { caretColor: "var(--p-text, #d4d4d4)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--p-text, #d4d4d4)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "var(--p-selection-bg, #264f78)" },
    ".cm-gutters": { color: "var(--p-text-muted, #999)", backgroundColor: "transparent", border: "none" },
});

const LANGUAGES = ["json", "javascript", "html", "xml", "css", "yaml"];

const languageExtension = language => (LANGUAGES.includes(language) ? CodeMirror[language]?.() : undefined) ?? [];

export function createCodeEditor({ label, readOnly = false, className = "", onInput }) {
    const element = document.createElement("div");
    element.className = `cm-surface ${className}`;
    const compartment = new CodeMirror.Compartment();
    const view = new CodeMirror.EditorView({ parent: element });
    let language = "plaintext";
    let applying = false;
    const listener = CodeMirror.EditorView.updateListener.of(update => {
        if (update.docChanged && !applying) onInput?.(update.state.doc.toString());
    });
    const createState = text => CodeMirror.EditorState.create({ doc: text, extensions: [
        CodeMirror.basicSetup, theme, compartment.of(languageExtension(language)),
        ...(label ? [CodeMirror.EditorView.contentAttributes.of({ "aria-label": label })] : []),
        readOnly ? CodeMirror.EditorState.readOnly.of(true) : listener,
    ] });
    return {
        element,
        text: () => view.state.doc.toString(),
        /** Another document: new state, new undo history. */
        load(text, next = language) {
            language = next;
            view.setState(createState(text));
            view.scrollDOM.scrollTop = 0;
        },
        /** The same document changed elsewhere: the smallest change, so caret, selection, scroll and undo stay. */
        sync(text) {
            const next = text.replace(/\r\n?/g, "\n"); // the editor holds LF only
            const current = view.state.doc.toString();
            if (current === next) return;
            let from = 0;
            while (from < current.length && from < next.length && current[from] === next[from]) from++;
            let to = current.length;
            let end = next.length;
            while (to > from && end > from && current[to - 1] === next[end - 1]) {
                to--;
                end--;
            }
            applying = true;
            view.dispatch({
                changes: { from, to, insert: next.slice(from, end) },
                annotations: CodeMirror.Transaction.addToHistory.of(false),
            });
            applying = false;
        },
        setLanguage(next) {
            if (next === language) return;
            language = next;
            view.dispatch({ effects: compartment.reconfigure(languageExtension(next)) });
        },
        destroy: () => view.destroy(),
    };
}
