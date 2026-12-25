# Key files: editors

All other editors: text, grid, Markdown, image, video, log view and more. Design: [editors](../editors.md), [Mneme](../mneme.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Clipboard row time formatter (local-calendar badge and tooltip text for today and older captures) | `/src/renderer/editors/clipboard/clipboard-date.ts` |
| Clipboard panel editor and view | `/src/renderer/editors/clipboard/ClipboardPanelEditorModel.ts` |
| Clipboard secondary view (renders model state; flavour-resolved icons, time/Copy controls, selection/open navigation, disabled state, and listener health) | `/src/renderer/editors/clipboard/ClipboardSecondaryView.ts` |
| Compare mode view (syncs two text documents into the native diff host; a locked right side is read-only) | `/src/renderer/editors/compare/CompareEditor.ts` |
| Environment variables editor and native grid body | `/src/renderer/editors/env-vars/EnvVarsBodyView.ts` |
| `*.env.json` built-in editor (namespace list + profile tabs + a DataGrid name/value editor per profile; target of `persephone.var.show()` / `app.boardVars.show(namespace)`) | `/src/renderer/editors/env-vars/EnvVarsEditor.ts` |
| Environment-variables editor page composition | `/src/renderer/editors/env-vars/EnvVarsEditorView.ts` |
| Grid codecs (JSON, JSONL, and CSV; each parse returns a `GridDocument` that writes itself back) | `/src/renderer/editors/grid/formats/`, `/src/renderer/editors/grid/formats/GridCodec.ts` |
| Grid write from source text: a text as items with gaps (`SourceList`, `writeList`), JSON/JSONL and CSV rows written from their own text, CSV record and field borders | `/src/renderer/editors/grid/formats/source-text.ts`, `/src/renderer/editors/grid/formats/json-source.ts`, `/src/renderer/editors/grid/formats/csv-source.ts`, `/src/renderer/editors/grid/formats/csv-records.ts` |
| Grid CSV delimiter: detection and the one decision for an attached document (`csvDelimiterFor`, `isCsvDelimiter`) | `/src/renderer/editors/grid/formats/csv-delimiter.ts` |
| Grid editor model and column-key utilities | `/src/renderer/editors/grid/GridEditor.ts`, `/src/renderer/editors/grid/GridColumnSettings.ts`, `/src/renderer/editors/grid/utils/grid-utils.ts`, `/src/renderer/editors/grid/utils/grid-format.ts` |
| Native grid page and body (text page shell, toolbar, and UIKit `DataGridView`) | `/src/renderer/editors/grid/GridEditorView.ts`, `/src/renderer/editors/grid/GridBodyView.ts` |
| Grid numbers: the one text-to-number rule, and numbers a double cannot hold, kept as source text | `/src/renderer/editors/grid/utils/exact-numbers.ts` |
| Native HTML preview body (sandboxed iframe loaded from the isolated `html-preview://` origin, host-content and pipe-state binding) | `/src/renderer/editors/html/HtmlBodyView.ts` |
| HTML editor model (live-pipe-derived local resource root and browser source URL; iframe capture/export) | `/src/renderer/editors/html/HtmlEditor.ts` |
| HTML editor page view and resource button (sandboxed preview, toolbar, and source-resource action) | `/src/renderer/editors/html/HtmlEditorView.ts`, `/src/renderer/editors/html/HtmlResourcesButtonView.ts` |
| Image annotation state and persistence (image size, mark geometry, validated versioned cache, remembered tool preferences, and native-size composition) | `/src/renderer/editors/image/ImageAnnotationModel.ts`, `/src/renderer/editors/image/ImageAnnotationStore.ts`, `/src/renderer/editors/image/ImageAnnotationExport.ts` |
| Image editor view and toolbar (native page surface and toolbar actions) | `/src/renderer/editors/image/ImageView.ts`, `/src/renderer/editors/image/ImageToolbarView.ts` |
| Log View entry type catalog (DOM-free type metadata, push validation rules, and derived entry predicates) | `/src/renderer/editors/log-view/log-entry-types.ts` |
| Log View editor and JSONL document (entry collection, rendering invalidation, tolerant parse, text, line positions, not yet written entries, and stable entry ID bookkeeping) | `/src/renderer/editors/log-view/LogViewEditor.ts`, `/src/renderer/editors/log-view/JsonlLogDocument.ts` |
| Native Log View page composition | `/src/renderer/editors/log-view/LogViewEditorView.ts` |
| Hand-written HAST-to-DOM property and namespace conversion | `/src/renderer/editors/markdown/hast-dom.ts` |
| Markdown sanitize schema and content-origin policy (which documents may load local resources or render diagrams) | `/src/renderer/editors/markdown/markdown-sanitize.ts` |
| Markdown block hover toolbar shared by code blocks, Mermaid diagrams, images and tables (Copy with check-mark feedback, Open) | `/src/renderer/editors/markdown/MarkdownBlockActionsView.ts` |
| Native Markdown block renderer (unified/remark pipeline, HAST overrides, and owned interactive nodes) | `/src/renderer/editors/markdown/MarkdownBlockView.ts` |
| Markdown body host/model contract reused by embedded guide rendering; standalone body factory for the About guide | `/src/renderer/editors/markdown/MarkdownBodyModel.ts` |
| Native Markdown page view and body (text page shell, find bar, minimap, scroll projection, and MarkdownBlock lifecycle) | `/src/renderer/editors/markdown/MarkdownEditorView.ts`, `/src/renderer/editors/markdown/MarkdownBodyView.ts` |
| Shared Markdown find-bar state transitions (open/close, text, match count, next/previous wrap-around) | `/src/renderer/editors/markdown/MarkdownSearchState.ts` |
| Markdown `<details>` body wrapper for expanded-block styling | `/src/renderer/editors/markdown/rehypeDetailsBody.ts` |
| Markdown heading anchors: GitHub-style slug ids for any script, `-1`, `-2` for repeats, old ASCII anchors kept (`slugifyHeading`) | `/src/renderer/editors/markdown/rehypeHeadingIds.ts` |
| Markdown table block (Copy as HTML + tab-separated text; Open as a CSV grid with the header row as column names) | `/src/renderer/editors/markdown/TableBlock.ts` |
| MCP Inspector list pagination (reads every page, stops on a repeated cursor) | `/src/renderer/editors/mcp-inspector/mcp-list-pages.ts` |
| MCP Inspector editor coordinator and request session (connection lifecycle, request timing, and generation-based stale-response guards) | `/src/renderer/editors/mcp-inspector/McpInspectorEditorModel.ts`, `/src/renderer/editors/mcp-inspector/McpSession.ts` |
| Native MCP Inspector page and panels (connection, capability panels, result branches, and teardown) | `/src/renderer/editors/mcp-inspector/McpInspectorView.ts`, `/src/renderer/editors/mcp-inspector/*.ts` |
| MCP Inspector tool, resource, and prompt state models | `/src/renderer/editors/mcp-inspector/McpToolsModel.ts`, `/src/renderer/editors/mcp-inspector/McpResourcesModel.ts`, `/src/renderer/editors/mcp-inspector/McpPromptsModel.ts` |
| MCP Inspector tool argument rules (schema type reading, form text to sent value) | `/src/renderer/editors/mcp-inspector/argument-schema.ts` |
| MCP Inspector stdio argument splitting (double-quoted arguments) | `/src/renderer/editors/mcp-inspector/stdio-args.ts` |
| Mermaid page look/layout option types, validation and classic/dagre defaults | `/src/renderer/editors/mermaid/mermaid-options.ts` |
| Native Mermaid page view and preview body (text page shell and image viewport) | `/src/renderer/editors/mermaid/MermaidEditorView.ts`, `/src/renderer/editors/mermaid/MermaidBodyView.ts` |
| Mneme config & monitoring editor (roots, include/ignore, reindex + progress, model, log) | `/src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts` |
| Mneme root/search editor (+ Explorer-like tree sidebar; Pattern B per-folder singleton) | `/src/renderer/editors/mneme-root/MnemeRootEditorModel.ts` |
| Native Mneme editor views (root search and configuration/progress branches) | `/src/renderer/editors/mneme-root/MnemeRootEditorView.ts`, `/src/renderer/editors/mneme-config/` |
| Live transcript controller and Monaco toolbar contribution: page-scoped capture sessions, append-only edits, source menu | `/src/renderer/editors/monaco/contributions/transcript/TranscriptController.ts`, `/src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts` |
| Text-page Translate toolbar contribution and dialog | `/src/renderer/editors/monaco/contributions/translate/TranslateTextToolbarContributionView.ts`, `/src/renderer/editors/monaco/contributions/translate/TranslateTextDialogView.ts` |
| Monaco editor body (native `VanillaView`, host lifecycle, project binding and per-page diagnostics) | `/src/renderer/editors/monaco/MonacoBodyView.ts` |
| Monaco editor | `/src/renderer/editors/monaco/MonacoEditor.ts` |
| Monaco editor view, word-wrap and project-diagnostics toolbar contributions | `/src/renderer/editors/monaco/MonacoEditorView.ts` |
| Native SVG page view and preview body (text page shell, host-content binding, and `ImageViewportView`) | `/src/renderer/editors/svg/SvgEditorView.ts`, `/src/renderer/editors/svg/SvgBodyView.ts` |
| Video/audio editor (pipe-backed media playback and editor state) | `/src/renderer/editors/video/VideoEditor.ts` |
| Video stream session lifecycle (request ids, range-resource registration, source recovery, and IPC) | `/src/renderer/editors/video/VideoStreamSession.ts` |
| Video/audio player editor view | `/src/renderer/editors/video/VideoView.ts` |
| Video playback view (native media controls; hls.js for HLS; stable media nodes) | `/src/renderer/editors/video/VPlayer.ts` |
| Image editor model: image from a source pipe or blob URL, disk cache for restart, annotation, PNG export | `/src/renderer/editors/image/ImageEditor.ts` |
| Mermaid editor model: debounced rendering, light mode and look options, PNG export, to Excalidraw | `/src/renderer/editors/mermaid/MermaidEditor.ts` |
