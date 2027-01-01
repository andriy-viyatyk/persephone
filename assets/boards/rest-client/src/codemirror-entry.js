export { EditorState, Compartment, Transaction } from "@codemirror/state";
export { EditorView, keymap, lineNumbers, highlightActiveLineGutter, runScopeHandlers } from "@codemirror/view";
export { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
export { bracketMatching, foldGutter, foldKeymap, indentUnit, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
export { tags } from "@lezer/highlight";
export { json } from "@codemirror/lang-json";
export { xml } from "@codemirror/lang-xml";
export { html } from "@codemirror/lang-html";
export { javascript } from "@codemirror/lang-javascript";
export { css } from "@codemirror/lang-css";
export { yaml } from "@codemirror/lang-yaml";
export {
    search, searchKeymap, openSearchPanel, closeSearchPanel, findNext, findPrevious, replaceNext, replaceAll,
    SearchQuery, getSearchQuery, setSearchQuery,
} from "@codemirror/search";

import { EditorView, lineNumbers, highlightActiveLineGutter, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentUnit, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { searchKeymap } from "@codemirror/search";

/** Syntax colours from the variables of persephone-ui-kit, so that they follow the theme. They are near those of
 *  Persephone's text editor: blue names, orange texts, green numbers. */
const TEXT_COLOR = "color-mix(in srgb, color-mix(in srgb, var(--pk-warning), var(--pk-danger)) 75%, var(--pk-text))";
export const persephoneHighlightStyle = HighlightStyle.define([
    { tag: [tags.propertyName, tags.attributeName, tags.typeName, tags.className, tags.keyword, tags.tagName], color: "var(--pk-info)" },
    { tag: [tags.string, tags.special(tags.string)], color: TEXT_COLOR },
    { tag: tags.number, color: "var(--pk-success)" },
    { tag: [tags.bool, tags.null, tags.atom], color: "var(--pk-info)" },
    { tag: [tags.comment, tags.meta], color: "var(--pk-text-muted)", fontStyle: "italic" },
    { tag: tags.invalid, color: "var(--pk-danger)" },
]);

export const basicSetup = [
    lineNumbers(),
    highlightActiveLineGutter(),
    history(),
    foldGutter(),
    indentUnit.of("    "),
    bracketMatching(),
    syntaxHighlighting(persephoneHighlightStyle),
    keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap, indentWithTab]),
];
