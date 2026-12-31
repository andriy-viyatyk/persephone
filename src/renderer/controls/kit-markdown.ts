/** The Markdown viewer of persephone-ui-kit, with its stylesheet and in the language of the application. */
import { markdownTexts } from "@persephone-ui/markdown-viewer";
import { laterKitTexts } from "./control-text";
import "./kit-markdown.css";

Object.assign(markdownTexts, laterKitTexts().markdown);

export { knowsLanguage, MarkdownViewer, type BlockButton, type Highlighter, type MarkdownBlock, type MarkdownViewerProps, type ResolveUrl } from "@persephone-ui/markdown-viewer";
