/** The Markdown viewer of persephone-ui-kit, with its stylesheet and in the language of the application. */
import { markdownTexts } from "@persephone-ui/markdown-viewer";
import { controlText } from "./control-text";
import "./kit-markdown.css";

markdownTexts.backToText = controlText("backToText");
markdownTexts.copy = controlText("copy");
markdownTexts.copied = controlText("copied");
markdownTexts.notCopied = controlText("notCopied");
markdownTexts.failed = controlText("failed");

export { knowsLanguage, MarkdownViewer, type BlockButton, type Highlighter, type MarkdownBlock, type MarkdownViewerProps, type ResolveUrl } from "@persephone-ui/markdown-viewer";
