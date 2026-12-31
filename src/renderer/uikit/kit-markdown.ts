/** The Markdown viewer of persephone-ui-kit, with its stylesheet and in the language of the application. */
import { markdownTexts } from "@persephone-ui/markdown-viewer";
import { uikitText } from "./shared/uikit-text";
import "./kit-markdown.css";

markdownTexts.backToText = uikitText("backToText");
markdownTexts.copy = uikitText("copy");
markdownTexts.copied = uikitText("copied");
markdownTexts.notCopied = uikitText("notCopied");
markdownTexts.failed = uikitText("failed");

export { knowsLanguage, MarkdownViewer, type BlockButton, type Highlighter, type MarkdownBlock, type MarkdownViewerProps, type ResolveUrl } from "@persephone-ui/markdown-viewer";
