# Editor views, Monaco and export

How an editor's view is mounted, how Monaco widgets are hosted, what Markdown and Mermaid may load, and how rendered content becomes a PNG. The models are in [models](models.md).

## Rendering Architecture

The board editor follows the same native page path: `BoardEditorView` owns the board's exclusive
branch (the board, or a placeholder under the page toolbar: not found, disabled, not trusted, content error), while
`BoardWebview`, `BoardToolbarView`, `BoardNotFoundView`, `DisabledBoardView` and `UntrustedBoardView` are native views. The board iframe and any secondary board frame therefore
remain native-owned children of the page slot; a board branch mounts no other root.

```
RenderEditor
└── AsyncEditorView
    └── module.View → native VanillaView root
```

All editors flow through the same path. Every `EditorModule` has one required framework-free `View` arm, and `AsyncEditorView` mounts it directly. Native text editors compose `TextEditorPageView`, which maps retained body and contribution roots into `TextChromeView`; no-host editors that need shared page controls compose `PageToolbarView`. `EditorToolbarView` and `EditorStatusBarView` are shared views, not editor-module arms.

**Error protection:** `AsyncEditorView` catches native editor construction, mount, update, and module-load failures and displays `NativeEditorErrorView` with the error message and optional stack.

There are two distinct module-load boundaries on the file-open path. Standalone (no-host)
editors load their `newEditorModel(filePath)` implementation while `buildEditorById` is
constructing the model; user-action callers that own a transient content pipe must guard that
operation and dispose the pipe when construction is abandoned. Text-bearing/content-host editors
are different: their synchronous attach step constructs from the registry's warmed module cache,
while the native editor `View` is loaded and mounted later by `AsyncEditorView`. A registry-cache
miss therefore throws from `createEditorSync` in `editor-factory.ts`, inside `createEditorFromFile`,
so a guard around that call covers it. A later view-module failure is reported by the native error
host and that guard does not cover it; each caller or view owner must handle the boundary it owns.

A board
host introduced by a native view must have explicit geometry in its scoped CSS when the hosted
widget cannot establish its own size.

### Monaco widget hosting

Monaco widgets are owned by two framework-free hosts in `editors/shared/`: `MonacoEditorHostView`
wraps `monaco.editor.create`, and `MonacoDiffEditorHostView` wraps
`monaco.editor.createDiffEditor`. Their `*View.ts` files own the Monaco lifecycle directly.

The hosts are uncontrolled. `initialValue`, or `initialOriginal` and `initialModified`, is read only
when the widget mounts. Later content changes go through `setValue(next)` or
`setDiffValues(original, modified)`. Those methods compare against the current model, no-op when
equal, suppress the host's own change callback while writing, use `setValue` for read-only widgets,
and otherwise replace the changed span with `executeEdits` so external updates preserve undo
history. `setDiffValues` also gives an editable right side the text's line ending, and
`resetDiffValues` replaces both sides with no undo back (another document, or a lock or unlock).
Consumers must not duplicate that policy against the raw Monaco editor.

Compare mode (`editors/compare/CompareEditor.ts`) writes text only through `setDiffValues` and `resetDiffValues`, so a
synced disk change never marks the right page as modified, while a user edit (undo of a synced change
included) does. A title or path change updates only the labels.

`onMount` receives the host view, not the Monaco widget. Consumers needing widget-specific APIs use
`host.getEditor()`. The hosts have no `theme` or `height` prop: Monaco's theme is global and is
defined/applied by `api/setup/configure-monaco.ts`, while sizing belongs to CSS. Each host has its
own root class and child-width rule because Monaco can collapse to zero width as a flex child.

The Text Editor's `MonacoBodyView` supplies its page-local `wordWrap` state as host options,
mapping it to Monaco's `"on"`/`"off"` values and setting `wrappingIndent: "same"`. Word-wrap
changes update the host with `update()` so they do not pass through the content synchronization
path or write an undo stop. The state is mirrored in the host's editor-settings slot; when that
slot is absent, `editor.word-wrap` is read once to seed the newly shown page, and later setting
changes do not affect an existing page. The Text Editor also registers a focused-instance Monaco
Command Palette action (`text.toggleWordWrap`) alongside its toolbar toggle.

Models created through a host are owned by it. In the single-editor host, `setModel(model,
"owned" | "borrowed")` releases an owned model it displaces; borrowed models are never disposed. The
diff host owns the one original / modified pair it creates at mount and has no model swapping. Both
detach the widget before disposing owned models, and defer that disposal to a macrotask so Monaco has
finished releasing its model references.

## Markdown and Mermaid rendering security

Markdown is shown by the kit's `MarkdownViewer`; `MarkdownView` extends it. The kit makes a text safe before anything of it gets
into the page: no scripts, frames, forms or stylesheets, no classes and ids, no style that moves or loads something, and
addresses only in `href` and `src` (`ui-kit/packages/markdown-viewer/docs/links-and-images.md`). It asks `resolveUrl` for each of
these addresses, and takes what it gets for an image without another check.

`createUrlResolver` in `editors/markdown/markdown-links.ts` is that function: it finds relative addresses from the place of the
document, allows only known schemes, and owns the content-origin policy. Only a local document (a local path or
`file:`, `mneme:`, `persephone-guide:`) may load `file:` or network-share images and draw Mermaid diagrams
(`canRenderDiagrams`). In untrusted Markdown only web images load, and a diagram shows as code.
`MarkdownView` derives the origin from `filePath` (no path is untrusted); a caller whose text does
not come from that file passes `origin`. `MarkdownBodyView` passes `"routed"` for a page whose content came
over Tor or a proxy (only `data:` images load), `"untrusted"` for a page of a
private session, and `"local"` for a page with no path.

What Persephone adds to the viewer's blocks is in `markdown-blocks.ts`: Mermaid diagrams (`MermaidDiagramView`), Monaco's colors for
languages that the kit doesn't know, what Copy puts on the clipboard, and the "Open in …" buttons.

Mermaid diagrams render with `securityLevel: "strict"`; error rendering is suppressed and the
temporary body container is removed after each render, including when parsing fails.

The Mermaid page toolbar offers **Look** choices (Classic, Neo, Hand-drawn) and **Layout** choices
(Dagre, ELK). The selected values are saved in the page's editor-state slot and restored per page;
new pages and invalid or absent saved values use Classic and Dagre. A selection rerenders the page
immediately. Markdown code blocks and Log View Mermaid output keep the shared renderer's Classic
look and Dagre layout, independent of Mermaid page settings. The option types, validators, and
defaults live in `editors/mermaid/mermaid-options.ts`.

## IImageExport

Editors that render visual content — the Mermaid preview, SVG preview, Image viewer, and HTML viewer — implement the `IImageExport` capability (`/src/renderer/editors/base/IImageExport.ts`):

```typescript
interface IImageExport {
    exportPng(): Promise<Blob>;          // rendered content as a PNG blob (natural size, 1×)
    suggestedImageName(): string;        // file basename without extension
}
```

For the rasterising editors (Mermaid, SVG, Image), export runs at the **model level and is host-independent** — it does not require a mounted view, so it works for a page that is not the active tab. The pure helpers in `/src/renderer/core/utils/image-raster.ts` do the canvas and Blob work: `rasterToPngBlob(src)` loads any source (an `image/svg+xml` data URL, a blob URL, or an http(s) URL) into an offscreen `<img>`, draws it to a canvas at natural size, and encodes a PNG. Because the browser performs the rasterisation, fonts and text render correctly — output external "SVG → PNG" tooling fails to produce. `editors/shared/image-actions.ts` owns shared copy, save, open-in-view, and edit actions; `ImageActionsToolbarView` presents those actions while each editor keeps its own export and failure policy.

The Image editor's script facade also uses `rasterToPngBlobWithDimensions(src, maxDimension)` for
its read-only inline MCP result. That helper preserves the source aspect ratio, limits the longer
side without changing the natural-size `IImageExport.exportPng()` contract, and reports both applied
and original dimensions alongside the PNG blob. It remains view-independent, so the facade can read
an inactive image page without using viewport geometry.

Each model builds its own source before delegating: Mermaid uses its rendered SVG data URL (rendering on demand via `renderMermaid` when the preview has not been generated), SVG builds the `image/svg+xml` data URL from host content, and the Image viewer rasterises the displayed image URL. The previews stand in the kit's `ImageViewport`, which zooms and moves the picture. Its `onCopy` (Ctrl+C) goes to the same `ImageActions` as the toolbar's Copy.

The Image viewer's annotation state is owned by `ImageAnnotationModel`, while `ImageAnnotationView` and `ImageAnnotationPanelView` render and edit that state. `ImageAnnotationModel` also owns the natural image size, which `ImageEditor.loadAnnotationDimensions()` alone measures. While the size is unknown (the image does not load, or has no raster size) there is no drawing, nothing is written, and stored marks stay on disk. Committed marks use natural-image pixel coordinates and are stored separately from the page descriptor in a versioned `<editor-id>_annotations.txt` cache file, managed by `ImageAnnotationStore`. Restore validates the shape and image dimensions before adopting marks; invalid or size-mismatched data is discarded. The store serializes debounced writes, clears an empty cache, and flushes before editor state is saved. Image editors declare their duplicate-cache ownership through `EditorModel.ownsDuplicateCache()`, so duplication copies both cached image bytes and annotation data under the new editor id.

`ImageEditor.exportPng()` composites the original image and committed marks at native resolution, including white paper where a mark extends beyond an image edge. Copy, Save as PNG, `savePngToFile()`, and `read()` use this composition; `read()` then applies its bounded-size conversion. Save original continues to write source bytes unchanged. Opening a marked image in Drawing hands off a flattened PNG, leaving the original image and its annotations intact. Committed marks set the editor's modified state and prompt on ordinary release; undoing or clearing the last mark removes that state and cache. A release reason lets board-window shutdown preserve annotations without a discard prompt.

The **HTML viewer captures differently**, and is the one implementer whose `exportPng()` is *not* headless. Its content renders in a sandboxed iframe loaded from the isolated `html-preview://` origin, with a preview-specific CSP separate from the strict main-window policy. For a plain local file source, the preview protocol serves the current editor text at the root URL and can serve sibling resources from the source file's containing folder; canonical path checks confine those requests to that folder. Other HTML sources have no local resource root. The CSP permits same-origin preview resources and the supported web, data, and blob sources while blocking `file:` access. Each preview gets its own origin and its storage is cleared when the preview is removed. The document is cross-origin to the renderer, so it cannot be rasterised to a canvas. Instead `exportPng()` captures the **live on-screen iframe** pixel-for-pixel (WYSIWYG — the image matches exactly what is displayed) via the `capturePageRegion` IPC endpoint, which runs `webContents.capturePage(rect)` in the main process with the rect scaled by the window zoom factor. This requires a mounted, visible view and throws otherwise. The view attaches a view port to the model (`HtmlEditor.attachViewPort`), and the model takes the capture rect from its `captureRect()`, the iframe's `getBoundingClientRect()`. Its toolbar exposes Copy and Open in browser actions plus a "…" menu (Save as PNG / Open in Image View / Edit Image). Open in browser is shown for plain local and HTTP(S) sources and opens their source URL (the saved file for local sources), not unsaved editor text. The menu's Open in Image View action feeds the captured blob to `pages.openImageInNewTab`; Edit Image sends a data URL through the image-edit open pipeline (using the shared `blobToDataUrl` helper).

Two shared entry points sit on top of `exportPng()`: `savePngViaDialog(source)` (prompts for a path; backs the editors' toolbar "Save" actions and surfaces failures as a toast) and `writePngToFile(source, filePath)` (writes directly; backs the `savePngToFile(filePath)` script-facade method). The Image viewer additionally offers a "Save original" action that writes the source bytes in their original format without re-encoding.
